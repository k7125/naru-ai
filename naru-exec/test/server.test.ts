import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import type http from 'node:http';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { createServer, listen } from '../src/http.ts';
import { makeFixture, type Fixture } from './helpers.ts';

const TOKEN = 'test-token-0123456789abcdef0123456789abcdef';
let fx: Fixture;
let server: http.Server;
let baseUrl: string;
const logs: Record<string, unknown>[] = [];

async function call(
  pathname: string,
  init: { method?: string; token?: string | null; auth?: string; type?: string; body?: string } = {},
) {
  const headers: Record<string, string> = {};
  if (init.auth !== undefined) headers.authorization = init.auth;
  else if (init.token !== null) headers.authorization = `Bearer ${init.token ?? TOKEN}`;
  if (init.type !== '') headers['content-type'] = init.type ?? 'application/json';
  const res = await fetch(baseUrl + pathname, {
    method: init.method ?? 'POST',
    headers,
    ...(init.body !== undefined ? { body: init.body } : {}),
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
}

describe('HTTP 서버', () => {
  before(async () => {
    fx = makeFixture();
    const config = await fx.load();
    server = createServer({ token: TOKEN, config, gitEnv: fx.gitEnv, log: (e) => logs.push(e) });
    const addr = await listen(server, 0);
    assert.equal(addr.address, '127.0.0.1');
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });
  after(async () => {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    fx.cleanup();
  });

  it('토큰 없음 → 401', async () => {
    const r = await call('/actions/sync_repos', { token: null, body: '{}' });
    assert.equal(r.status, 401);
    assert.equal(r.body.error.code, 'unauthorized');
  });

  it('틀린 토큰, 다른 방식 → 401', async () => {
    assert.equal((await call('/actions/sync_repos', { token: 'wrong', body: '{}' })).status, 401);
    assert.equal((await call('/actions/sync_repos', { token: `${TOKEN}x`, body: '{}' })).status, 401);
    assert.equal((await call('/actions/sync_repos', { auth: `Basic ${TOKEN}`, body: '{}' })).status, 401);
    assert.equal((await call('/actions/sync_repos', { auth: `Bearer  ${TOKEN}`, body: '{}' })).status, 401);
  });

  it('인증 없이는 알 수 없는 경로도 401 (경로 존재를 드러내지 않음)', async () => {
    assert.equal((await call('/actions/rm_rf', { token: null })).status, 401);
  });

  it('알 수 없는 동작·경로 → 404', async () => {
    assert.equal((await call('/actions/rm_rf', { body: '{}' })).body.error.code, 'unknown_action');
    assert.equal((await call('/actions/open_ide', { body: '{}' })).status, 404);
    assert.equal((await call('/actions/sync_repos/../x', { body: '{}' })).status, 404);
    assert.equal((await call('/', { body: '{}' })).status, 404);
  });

  it('POST가 아니면 405', async () => {
    const r = await call('/actions/sync_repos', { method: 'GET', type: '' });
    assert.equal(r.status, 405);
  });

  it('Content-Type이 JSON이 아니면 415, 깨진 JSON이면 400, 너무 크면 413', async () => {
    assert.equal((await call('/actions/sync_repos', { type: 'text/plain', body: '{}' })).status, 415);
    assert.equal((await call('/actions/sync_repos', { body: '{"repos":' })).body.error.code, 'invalid_json');
    const big = JSON.stringify({ repos: ['x'.repeat(5000)] });
    assert.equal((await call('/actions/sync_repos', { body: big })).status, 413);
  });

  it('등록 안 된 레포 → 400, 등록된 이름 목록을 함께 준다', async () => {
    const r = await call('/actions/sync_repos', { body: JSON.stringify({ repos: ['demo', 'secret-repo'] }) });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'unknown_repo');
    assert.deepEqual(r.body.error.unknown, ['secret-repo']);
    assert.deepEqual(r.body.error.registered, ['demo']);
  });

  it('브랜치·경로 같은 다른 입력은 400', async () => {
    const r = await call('/actions/sync_repos', { body: JSON.stringify({ repos: ['demo'], branch: 'main' }) });
    assert.equal(r.status, 400);
    assert.equal(r.body.error.code, 'invalid_input');
    assert.equal((await call('/actions/sync_repos', { body: JSON.stringify({ repos: 'demo' }) })).status, 400);
    assert.equal((await call('/actions/sync_repos', { body: '[]' })).status, 400);
  });

  it('정상 요청 → 200, 본문이 비면 default 레포', async () => {
    fx.pushCommits('dev', 1, 'fix: 정산');
    const r = await call('/actions/sync_repos', { body: '' });
    assert.equal(r.status, 200);
    assert.equal(r.body.action, 'sync_repos');
    const dev = r.body.repos[0].branches.find((b: { branch: string }) => b.branch === 'dev');
    assert.equal(dev.status, 'updated');
    assert.deepEqual(dev.recentCommits, ['fix: 정산 1']);
  });

  it('동시에 두 번 부르면 하나는 409 busy', async () => {
    const [a, b] = await Promise.all([
      call('/actions/sync_repos', { body: '{}' }),
      call('/actions/sync_repos', { body: '{}' }),
    ]);
    assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  });

  it('로그에 토큰과 헤더가 남지 않는다', () => {
    assert.ok(logs.length > 0);
    const text = JSON.stringify(logs);
    assert.ok(!text.includes(TOKEN));
    assert.ok(!text.toLowerCase().includes('authorization'));
  });
});

describe('CLI', () => {
  const exec = promisify(execFile);
  const cli = path.resolve(import.meta.dirname, '../src/cli.ts');
  let cfx: Fixture;
  let configFile: string;

  before(() => {
    cfx = makeFixture();
    configFile = cfx.writeConfig({
      root: cfx.root,
      repos: { demo: { dir: 'demo', updateLocal: ['main', 'stg', 'dev'], default: true } },
    });
  });
  after(() => cfx.cleanup());

  const env = () => ({ PATH: process.env.PATH ?? '', HOME: path.join(cfx.base, 'home') });

  it('sync_repos: HTTP와 같은 결과 형식', async () => {
    cfx.pushCommits('stg', 2);
    const { stdout } = await exec(process.execPath, [cli, 'sync_repos', '--config', configFile], { env: env() });
    const result = JSON.parse(stdout);
    assert.equal(result.action, 'sync_repos');
    assert.equal(result.repos[0].branches.find((b: { branch: string }) => b.branch === 'stg').newCommits, 2);
  });

  it('등록 안 된 레포는 종료 코드 2', async () => {
    await assert.rejects(exec(process.execPath, [cli, 'sync_repos', '--repos', 'nope', '--config', configFile], { env: env() }), (e: any) => {
      assert.equal(e.code, 2);
      assert.match(e.stderr, /unknown_repo/);
      return true;
    });
  });

  it('알 수 없는 동작은 종료 코드 2', async () => {
    await assert.rejects(exec(process.execPath, [cli, 'open_ide', '--config', configFile], { env: env() }), (e: any) => e.code === 2);
  });
});
