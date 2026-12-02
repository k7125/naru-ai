// node --test scripts/naru-corp-ca.test.ts
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Runner } from './naru/doctor.ts';
import { CONTAINER_CA_PATH, PROBE_JS, PROBE_URLS, applyCa, caGaps, countCerts, isInterception, probeNodeTls, renderCaAgent, renderOverride } from './naru/corp-ca.ts';
import { caReexecPem } from './naru.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

console.log = () => {};

test('isInterception·countCerts', () => {
  assert.equal(isInterception('SELF_SIGNED_CERT_IN_CHAIN'), true);
  assert.equal(isInterception('UNABLE_TO_GET_ISSUER_CERT_LOCALLY'), true);
  assert.equal(isInterception('ENOTFOUND'), false);
  assert.equal(isInterception(undefined), false);
  assert.equal(countCerts('-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n-----BEGIN CERTIFICATE-----\n'), 2);
});

test('renderOverride·renderCaAgent: 경로는 따옴표·XML 이스케이프, 읽기 전용 마운트', () => {
  const o = renderOverride('/Users/f/.naru/corp-ca.pem');
  assert.match(o, /"\/Users\/f\/\.naru\/corp-ca\.pem:\/etc\/naru\/corp-ca\.pem:ro"/);
  assert.match(o, new RegExp(`NODE_EXTRA_CA_CERTS: ${CONTAINER_CA_PATH}`));
  const a = renderCaAgent('/Users/a&b/x.pem');
  assert.match(a, /<string>\/Users\/a&amp;b\/x\.pem<\/string>/);
  assert.match(a, /<string>setenv<\/string>/);
  assert.doesNotMatch(o + a, /REJECT_UNAUTHORIZED/);
});

test('probeNodeTls: 셸의 NODE_EXTRA_CA_CERTS 를 빼고 시험, pem 을 주면 그것만', async () => {
  const calls: string[][] = [];
  const run: Runner = async (cmd, args) => { calls.push([cmd, ...args]); return { code: 3, stdout: 'ERR SELF_SIGNED_CERT_IN_CHAIN\n', stderr: '' }; };
  assert.deepEqual(await probeNodeTls(run), { ok: false, code: 'SELF_SIGNED_CERT_IN_CHAIN' });
  await probeNodeTls(run, '/p.pem');
  assert.deepEqual(calls[0]!.slice(0, 3), ['env', '-u', 'NODE_EXTRA_CA_CERTS']);
  assert.equal(calls[1]![3], 'NODE_EXTRA_CA_CERTS=/p.pem');
});

test('probeNodeTls: 시험 주소는 slack.com 기본, 주면 그 주소들 (12/2: api.anthropic.com 은 회사 유선망에서 막힘)', async () => {
  const calls: string[][] = [];
  const run: Runner = async (cmd, args) => { calls.push([cmd, ...args]); return { code: 0, stdout: 'OK\n', stderr: '' }; };
  assert.deepEqual(await probeNodeTls(run), { ok: true });
  assert.deepEqual(calls[0]!.slice(-PROBE_URLS.length), PROBE_URLS);
  assert.ok(!calls[0]!.some((a) => a.includes('anthropic')));
  await probeNodeTls(run, '/p.pem', ['https://relay.example/healthz', 'https://slack.com/api/api.test']);
  assert.deepEqual(calls[1]!.slice(-2), ['https://relay.example/healthz', 'https://slack.com/api/api.test']);
});

test('PROBE_JS: TLS 를 지난 뒤 HTTP 오류(응답 길이 안 맞음)는 통과, 연결 실패는 실패', async () => {
  const http = await import('node:http');
  const { execFile } = await import('node:child_process');
  const srv = http.createServer((_q, r) => { r.writeHead(200, { 'content-length': '50' }); r.end('x'); });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as { port: number }).port;
  const probe = (u: string) => new Promise<string>((r) => execFile(process.execPath, ['-e', PROBE_JS, u], { env: { ...process.env, NODE_OPTIONS: '' } }, (_e, o) => r(String(o).trim())));
  try {
    assert.equal(await probe(`http://127.0.0.1:${port}/`), 'OK');
    const closed = http.createServer(); await new Promise<void>((r) => closed.listen(0, '127.0.0.1', () => r()));
    const cp = (closed.address() as { port: number }).port; await new Promise((r) => closed.close(r));
    assert.match(await probe(`http://127.0.0.1:${cp}/`), /^ERR .*ECONNREFUSED/);
  } finally { srv.close(); }
});

test('caReexecPem: caCert 가 있고 셸에 NODE_EXTRA_CA_CERTS 가 없을 때만 다시 실행 (12/2 doctor 중계 SELF_SIGNED)', () => {
  const yes = () => true;
  assert.equal(caReexecPem(['doctor'], {}, '~/.naru/corp-ca.pem', yes), path.join(os.homedir(), '.naru/corp-ca.pem'));
  assert.equal(caReexecPem(['relay', 'status'], {}, '/etc/ca.pem', yes), '/etc/ca.pem');
  assert.equal(caReexecPem(['doctor'], { NODE_EXTRA_CA_CERTS: '/x.pem' }, '/etc/ca.pem', yes), undefined);
  assert.equal(caReexecPem(['doctor'], { NARU_CA_REEXEC: '1' }, '/etc/ca.pem', yes), undefined);
  assert.equal(caReexecPem(['install'], {}, '/etc/ca.pem', yes), undefined); // install 은 스스로 이어서 함
  assert.equal(caReexecPem(['doctor'], {}, undefined, yes), undefined); // 집 맥
  assert.equal(caReexecPem(['doctor'], {}, '/etc/ca.pem', () => false), undefined); // pem 이 없으면 그대로
});

test('caGaps: 다 맞으면 빈 목록, 나노클로 plist 가 없으면 그 줄은 묻지 않음', () => {
  const pem = '/h/.naru/corp-ca.pem';
  const good = { pemCerts: 3, agentInstalled: true, sessionEnv: pem, nanoclawPlist: '/h/x.plist', nanoclawEnv: pem, overrideOk: true, n8nEnv: CONTAINER_CA_PATH };
  assert.deepEqual(caGaps(good, pem), []);
  assert.deepEqual(caGaps({ ...good, nanoclawPlist: undefined, nanoclawEnv: undefined }, pem), []);
  assert.equal(caGaps({ ...good, nanoclawEnv: undefined, n8nEnv: undefined, agentInstalled: false }, pem).length, 3);
});

test('applyCa: LaunchAgent·세션·나노클로 plist·override 를 채우고 n8n 을 다시 띄움', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-ca-'));
  const repo = await mkdtemp(path.join(os.tmpdir(), 'naru-ca-repo-'));
  await (await import('node:fs/promises')).mkdir(path.join(home, 'Library/LaunchAgents'), { recursive: true });
  const ncPlist = path.join(home, 'Library/LaunchAgents/com.nanoclaw-v2-x.plist');
  await writeFile(ncPlist, '<plist/>');
  const pem = path.join(home, '.naru/corp-ca.pem');
  const calls: string[] = [];
  const run: Runner = async (cmd, args) => {
    calls.push([path.basename(cmd), ...args].join(' '));
    if (cmd === 'launchctl' && args[0] === 'list') return { code: 0, stdout: '1\t0\tcom.nanoclaw-v2-x\n', stderr: '' };
    if (cmd === 'launchctl' && args[0] === 'print') return { code: 113, stdout: '', stderr: '' };
    if (cmd === '/usr/libexec/PlistBuddy' && args[1]!.startsWith('Print')) return { code: 1, stdout: '', stderr: 'Does Not Exist' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const done = await applyCa(run, repo, pem, home, 0);
  assert.ok(done.some((d) => d.includes('LaunchAgent')));
  assert.ok(calls.includes(`launchctl setenv NODE_EXTRA_CA_CERTS ${pem}`));
  assert.ok(calls.some((c) => c.startsWith('PlistBuddy -c Add :EnvironmentVariables:NODE_EXTRA_CA_CERTS string')));
  assert.ok(calls.includes('docker compose up -d'));
  assert.equal(await readFile(path.join(repo, 'docker-compose.override.yml'), 'utf8'), renderOverride(pem));
  assert.match(await readFile(path.join(home, 'Library/LaunchAgents/com.naru-ai.ca-env.plist'), 'utf8'), /NODE_EXTRA_CA_CERTS/);
});
