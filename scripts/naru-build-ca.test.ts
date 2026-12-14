// 이미지 빌드에 회사 인증서 (12/14). node --test scripts/naru-build-ca.test.ts
// 진짜 나노클로에 패치가 얹히는지는 NARU_NANOCLAW_SRC=<나노클로 clone> 일 때만
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  BUILD_CA_DIR, BUILD_CA_MARKER, BUILD_CA_PATCH_FILE, applyBuildCaPatch, judgeBuildCa, splitPem, stageBuildCa, stagedCount,
} from './naru/build-ca.ts';
import type { Runner } from './naru/doctor.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const cert = (body: string) => `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----`;

test('splitPem: 인증서만 하나씩, CRLF 정리, 개인 키는 버림', () => {
  const text = `${cert('QUJD')}\r\n${cert('REVG\nR0hJ')}\n-----BEGIN PRIVATE KEY-----\nc2VjcmV0\n-----END PRIVATE KEY-----\n`;
  const out = splitPem(text);
  assert.equal(out.length, 2);
  assert.equal(out[0], `${cert('QUJD')}\n`);
  assert.equal(out[1], `${cert('REVG\nR0hJ')}\n`);
  assert.ok(out.every((c) => !c.includes('PRIVATE')));
  assert.deepEqual(splitPem('nothing'), []);
});

test('stageBuildCa: corp-ca-NN.crt 로 나눠 넣고, 예전 것은 지우고, 다른 파일은 그대로', async () => {
  const nc = await mkdtemp(path.join(os.tmpdir(), 'naru-nc-'));
  const dir = path.join(nc, BUILD_CA_DIR);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, '.gitignore'), '*\n!.gitignore\n');
  await writeFile(path.join(dir, 'corp-ca-07.crt'), 'old');
  const pem = path.join(nc, 'corp-ca.pem');
  await writeFile(pem, `${cert('QUJD')}\n${cert('REVG')}\n${cert('R0hJ')}\n`);
  assert.equal(await stageBuildCa(nc, pem), 3);
  assert.deepEqual((await readdir(dir)).sort(), ['.gitignore', 'corp-ca-01.crt', 'corp-ca-02.crt', 'corp-ca-03.crt']);
  assert.equal(await readFile(path.join(dir, 'corp-ca-02.crt'), 'utf8'), `${cert('REVG')}\n`);
  assert.equal((await stat(path.join(dir, 'corp-ca-01.crt'))).mode & 0o777, 0o644);
  assert.equal(await stagedCount(nc), 3);
  await writeFile(pem, 'no certs');
  await assert.rejects(stageBuildCa(nc, pem), /인증서/);
});

test('applyBuildCaPatch: 표시가 있으면 already, 없으면 check → apply → Dockerfile·폴더 add → naru: 커밋', async () => {
  const nc = await mkdtemp(path.join(os.tmpdir(), 'naru-nc-'));
  await mkdir(path.join(nc, 'container'), { recursive: true });
  const calls: string[][] = [];
  const run: Runner = async (_c, a) => { calls.push(a); return { code: 0, stdout: '', stderr: '' }; };
  await writeFile(path.join(nc, 'container/Dockerfile'), `COPY ${BUILD_CA_MARKER}/ x\n`);
  assert.equal(await applyBuildCaPatch(run, nc, '/repo'), 'already');
  assert.equal(calls.length, 0);
  await writeFile(path.join(nc, 'container/Dockerfile'), 'FROM node\n');
  assert.equal(await applyBuildCaPatch(run, nc, '/repo'), 'applied');
  assert.deepEqual(calls[0], ['-C', nc, 'apply', '--check', path.join('/repo', BUILD_CA_PATCH_FILE)]);
  assert.deepEqual(calls[2], ['-C', nc, 'add', '-A', 'container/Dockerfile', BUILD_CA_DIR]);
  assert.match(calls[3]?.at(-1) ?? '', /^naru: .*build-extra-ca/);
  const failing: Runner = async () => ({ code: 1, stdout: '', stderr: 'error: patch failed: container/Dockerfile:73' });
  assert.deepEqual(await applyBuildCaPatch(failing, nc, '/repo'), { failed: 'error: patch failed: container/Dockerfile:73' });
});

test('judgeBuildCa: 회사 인증서 안 쓰는 PC 는 줄 없음, 패치·인증서 없으면 ℹ️ + build-ca, 둘 다 있으면 ✅', () => {
  assert.equal(judgeBuildCa(false, 'x', 0), undefined);
  const none = judgeBuildCa(true, 'FROM node', 0)!;
  assert.equal(none.level, 'info');
  assert.match(none.hint ?? '', /naru\.ts build-ca/);
  assert.equal(judgeBuildCa(true, `COPY ${BUILD_CA_MARKER}/`, 0)!.level, 'info');
  const ok = judgeBuildCa(true, `COPY ${BUILD_CA_MARKER}/`, 26)!;
  assert.equal(ok.level, 'ok');
  assert.match(ok.detail, /26개/);
});

test('패치 파일: 진짜 나노클로에 얹히고, 빈 폴더(.gitignore)만 생기며 인증서는 무시됨 (나노클로가 있을 때만)', { skip: !process.env.NARU_NANOCLAW_SRC }, async () => {
  const work = mkdtempSync(path.join(os.tmpdir(), 'naru-nc-real-'));
  cpSync(path.join(process.env.NARU_NANOCLAW_SRC!, '.git'), path.join(work, '.git'), { recursive: true });
  const git = (...a: string[]) => execFileSync('git', ['-C', work, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('checkout', '-q', '-f', 'HEAD');
  const calls: Runner = async (cmd, a) => {
    try { return { code: 0, stdout: execFileSync(cmd, a, { encoding: 'utf8' }), stderr: '' }; } catch (e) { return { code: 1, stdout: '', stderr: String((e as { stderr?: string }).stderr ?? e) }; }
  };
  assert.equal(await applyBuildCaPatch(calls, work, REPO), 'applied');
  const df = await readFile(path.join(work, 'container/Dockerfile'), 'utf8');
  assert.ok(df.indexOf(BUILD_CA_MARKER) < df.indexOf('bun.sh/install'), '인증서 단계가 bun 받기보다 앞');
  assert.ok(df.indexOf('apt-get install') < df.indexOf('update-ca-certificates'), 'ca-certificates 설치 뒤');
  assert.match(df, /^ARG NODE_EXTRA_CA_CERTS=/m);
  assert.doesNotMatch(df, /^ENV NODE_EXTRA_CA_CERTS/m);
  assert.match(git('log', '-1', '--format=%s'), /build-extra-ca/);
  await writeFile(path.join(work, BUILD_CA_DIR, 'corp-ca-01.crt'), cert('QUJD'));
  assert.equal(git('status', '--porcelain'), '', '넣은 인증서는 git 에 안 잡힘');
  assert.equal(await applyBuildCaPatch(calls, work, REPO), 'already');
});
