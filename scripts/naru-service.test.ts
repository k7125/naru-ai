// node --test scripts/naru-service.test.ts
import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import {
  LABEL, buildPathEnv, buildPlist, nodeFromPlist, nodeVersionOk, parseLaunchctlPrint, parsePort, probe, programArgs, xmlEscape,
} from './naru/service.ts';

const spec = {
  label: LABEL,
  node: '/Users/me/.nvm/versions/node/v22.23.5/bin/node',
  repoRoot: '/Users/me/naru-ai',
  pathEnv: '/Users/me/.nvm/versions/node/v22.23.5/bin:/usr/bin:/bin',
  logDir: '/Users/me/Library/Logs/naru-ai',
};

test('programArgs: npm start 와 같은 명령 (.env 는 naru-exec 전용)', () => {
  assert.deepEqual(programArgs(spec), [
    spec.node,
    '--env-file=/Users/me/naru-ai/naru-exec/.env',
    '/Users/me/naru-ai/naru-exec/src/server.ts',
  ]);
});

test('buildPlist: 라벨·인자·재시작·로그, 비밀값 자리 없음', () => {
  const xml = buildPlist(spec);
  assert.match(xml, /<key>Label<\/key>\s*<string>com\.naru-ai\.naru-exec<\/string>/);
  assert.match(xml, /<key>KeepAlive<\/key>\s*<true\/>/);
  assert.match(xml, /<key>RunAtLoad<\/key>\s*<true\/>/);
  assert.match(xml, /<key>ThrottleInterval<\/key>\s*<integer>30<\/integer>/);
  assert.match(xml, /naru-exec\.log<\/string>/);
  assert.match(xml, /naru-exec\.err\.log<\/string>/);
  assert.match(xml, /<key>NVM_BIN<\/key>\s*<string>\/Users\/me\/\.nvm\/versions\/node\/v22\.23\.5\/bin<\/string>/);
  assert.doesNotMatch(xml, /TOKEN/);
  assert.equal(nodeFromPlist(xml), spec.node);
});

test('buildPlist: nvm 이 아니면 NVM_BIN 없음', () => {
  const xml = buildPlist({ ...spec, node: '/opt/homebrew/bin/node' });
  assert.doesNotMatch(xml, /NVM_BIN/);
});

test('xmlEscape: 경로에 특수 문자가 있어도 plist 가 깨지지 않음', () => {
  assert.equal(xmlEscape(`a&b<c>"d'`), 'a&amp;b&lt;c&gt;&quot;d&apos;');
  const xml = buildPlist({ ...spec, repoRoot: '/Users/me/R&D <x>' });
  assert.match(xml, /R&amp;D &lt;x&gt;\/naru-exec\/src\/server\.ts/);
  assert.equal(nodeFromPlist(buildPlist({ ...spec, node: '/a&b/node' })), '/a&b/node');
});

test('buildPathEnv: node 폴더 먼저, 중복·상대·없는 경로 제외, 기본 경로 끝에', () => {
  const have = new Set(['/n/bin', '/opt/homebrew/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin', '/x']);
  const p = buildPathEnv('/n/bin/node', '/x:relative:/n/bin:/nope:/usr/bin:', (d) => have.has(d));
  assert.equal(p, '/n/bin:/x:/usr/bin:/opt/homebrew/bin:/bin:/usr/sbin:/sbin');
});

test('parseLaunchctlPrint: state·pid·종료 코드', () => {
  const out = `gui/501/com.naru-ai.naru-exec = {
\tactive count = 1
\tpath = /Users/me/Library/LaunchAgents/com.naru-ai.naru-exec.plist
\ttype = LaunchAgent
\tstate = running

\tprogram = /Users/me/.nvm/versions/node/v22.23.5/bin/node
\truns = 2
\tpid = 4242
\tlast exit code = 1
}`;
  assert.deepEqual(parseLaunchctlPrint(out), { loaded: true, state: 'running', pid: 4242, lastExit: '1', runs: 2 });
  assert.deepEqual(parseLaunchctlPrint('gui/501/x = {\n\tstate = not running\n\tlast exit code = (never exited)\n}'), {
    loaded: true, state: 'not running', pid: undefined, lastExit: '(never exited)', runs: undefined,
  });
});

test('nodeVersionOk: 22.18 이상', () => {
  assert.equal(nodeVersionOk('v22.18.0'), true);
  assert.equal(nodeVersionOk('v22.23.5'), true);
  assert.equal(nodeVersionOk('v24.1.0'), true);
  assert.equal(nodeVersionOk('v22.17.9'), false);
  assert.equal(nodeVersionOk('v20.19.0'), false);
  assert.equal(nodeVersionOk('garbage'), false);
});

test('parsePort', () => {
  assert.equal(parsePort('8790'), 8790);
  assert.throws(() => parsePort(undefined));
  assert.throws(() => parsePort('0'));
  assert.throws(() => parsePort('70000'));
  assert.throws(() => parsePort('12a'));
});

test('probe: 401 이면 auth_required, 다른 코드면 unexpected, 닫힌 포트면 down (토큰 헤더 없음)', async () => {
  let sawAuth: string | undefined = 'unset';
  const srv = http.createServer((req, res) => {
    sawAuth = req.headers.authorization;
    res.statusCode = req.url === '/actions/sync_repos' && req.method === 'POST' ? 401 : 500;
    res.end();
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  assert.deepEqual(await probe(port), { kind: 'auth_required' });
  assert.equal(sawAuth, undefined);
  srv.removeAllListeners('request');
  srv.on('request', (_q, res) => { res.statusCode = 200; res.end(); });
  assert.deepEqual(await probe(port), { kind: 'unexpected', status: 200 });
  await new Promise<void>((r) => srv.close(() => r()));
  const down = await probe(port);
  assert.equal(down.kind, 'down');
});
