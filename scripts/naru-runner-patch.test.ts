import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NOTICE_MARKER, NOTICE_PATCH_FILE, STALL_MARKER, STALL_PATCH_FILE, applyNoticePatch, judgeNoticePatch } from './naru/runner-patch.ts';
import type { Runner } from './naru/doctor.ts';

test('judgeNoticePatch: 있음 ok, 없음 warn + 적용 명령, 파일 없음 warn', () => {
  assert.equal(judgeNoticePatch(`import { ${NOTICE_MARKER} } from './naru-failure-notice.js';`).level, 'ok');
  const miss = judgeNoticePatch('const notice = event.error ?? GENERIC_FAILURE_NOTICE;');
  assert.equal(miss.level, 'warn');
  assert.match(miss.hint ?? '', /git apply .*korean-failure-notice\.patch/);
  assert.match(miss.hint ?? '', /upgrade-state\.ts set/);
  assert.equal(judgeNoticePatch(undefined).level, 'warn');
});

async function fakeNanoclaw(content: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nc-'));
  await mkdir(path.join(dir, 'container/agent-runner/src'), { recursive: true });
  await writeFile(path.join(dir, 'container/agent-runner/src/poll-loop.ts'), content);
  return dir;
}

test('applyNoticePatch: 이미 있으면 git 안 부름', async () => {
  const dir = await fakeNanoclaw(`x ${NOTICE_MARKER}`);
  const calls: string[][] = [];
  const run: Runner = async (_c, a) => { calls.push(a); return { code: 0, stdout: '', stderr: '' }; };
  assert.equal(await applyNoticePatch(run, dir, '/repo'), 'already');
  assert.equal(calls.length, 0);
});

test('applyNoticePatch: check → apply → add → naru: 커밋(훅 우회 없음)', async () => {
  const dir = await fakeNanoclaw('old');
  const calls: string[][] = [];
  const run: Runner = async (_c, a) => { calls.push(a); return { code: 0, stdout: '', stderr: '' }; };
  assert.equal(await applyNoticePatch(run, dir, '/repo'), 'applied');
  assert.deepEqual(calls[0], ['-C', dir, 'apply', '--check', path.join('/repo', NOTICE_PATCH_FILE)]);
  assert.equal(calls[1][2], 'apply');
  assert.ok(calls[3].includes('commit'));
  assert.ok(!calls[3].includes('--no-verify'));
  assert.match(calls[3].at(-1) ?? '', /^naru: /);
});

test('applyNoticePatch: 안 맞으면 failed, 바꾸지 않음', async () => {
  const dir = await fakeNanoclaw('old');
  const calls: string[][] = [];
  const run: Runner = async (_c, a) => { calls.push(a); return a.includes('--check') ? { code: 1, stdout: '', stderr: 'error: patch failed: poll-loop.ts:646' } : { code: 0, stdout: '', stderr: '' }; };
  const r = await applyNoticePatch(run, dir, '/repo');
  assert.deepEqual(r, { failed: 'error: patch failed: poll-loop.ts:646' });
  assert.equal(calls.length, 1);
});

test('judgeNoticePatch: 덧패치(응답 멈춤) 없으면 warn + 덧패치 명령, 있으면 ok', () => {
  const poll = `x ${NOTICE_MARKER}`;
  const old = judgeNoticePatch(poll, "case 'network':");
  assert.equal(old.level, 'warn');
  assert.match(old.hint ?? '', /korean-failure-notice-stall\.patch/);
  const ok = judgeNoticePatch(poll, `${STALL_MARKER}:`);
  assert.equal(ok.level, 'ok');
  assert.match(ok.detail, /응답 멈춤/);
  assert.equal(judgeNoticePatch(poll).level, 'ok'); // 덧패치 파일을 안 보면 첫 패치만
});

test('applyNoticePatch: 첫 패치는 있고 덧패치만 없으면 덧패치만 적용·커밋', async () => {
  const dir = await fakeNanoclaw(`x ${NOTICE_MARKER}`);
  await writeFile(path.join(dir, 'container/agent-runner/src/naru-failure-notice.ts'), "case 'network':");
  const calls: string[][] = [];
  const run: Runner = async (_c, a) => { calls.push(a); return { code: 0, stdout: '', stderr: '' }; };
  assert.equal(await applyNoticePatch(run, dir, '/repo'), 'applied');
  assert.deepEqual(calls[0], ['-C', dir, 'apply', '--check', path.join('/repo', STALL_PATCH_FILE)]);
  assert.match(calls[3]?.at(-1) ?? '', /^naru: .*korean-failure-notice-stall/);
  assert.equal(calls.length, 4);
});

test('applyNoticePatch: 둘 다 있으면 already', async () => {
  const dir = await fakeNanoclaw(`x ${NOTICE_MARKER}`);
  await writeFile(path.join(dir, 'container/agent-runner/src/naru-failure-notice.ts'), `${STALL_MARKER}:`);
  const calls: string[][] = [];
  const run: Runner = async (_c, a) => { calls.push(a); return { code: 0, stdout: '', stderr: '' }; };
  assert.equal(await applyNoticePatch(run, dir, '/repo'), 'already');
  assert.equal(calls.length, 0);
});

test('덧패치 파일: 실제 git apply 로 첫 패치 위에 얹힘 (나노클로가 있을 때만)', { skip: !process.env.NARU_NANOCLAW_SRC }, async () => {
  // NARU_NANOCLAW_SRC=<첫 패치를 커밋한 나노클로 clone> 일 때 git apply --check
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['-C', process.env.NARU_NANOCLAW_SRC!, 'apply', '--check', path.resolve(STALL_PATCH_FILE)]);
});
