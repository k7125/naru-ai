import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { syncRepos } from '../src/sync-repos.ts';
import type { BranchResult, Config } from '../src/types.ts';
import { makeFixture, type Fixture } from './helpers.ts';

let fx: Fixture;

async function sync(config?: Config) {
  const cfg = config ?? (await fx.load());
  const result = await syncRepos(cfg, ['demo'], { gitEnv: fx.gitEnv });
  const repo = result.repos[0];
  assert.ok(repo);
  return repo;
}

function branchOf(branches: BranchResult[], name: string): BranchResult {
  const b = branches.find((x) => x.branch === name);
  assert.ok(b, `${name} 결과 없음`);
  return b;
}

describe('sync_repos 시나리오', () => {
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it('변경 없음: 모두 up_to_date', async () => {
    const repo = await sync();
    assert.equal(repo.status, 'ok');
    assert.deepEqual(
      repo.branches.map((b) => [b.branch, b.status]),
      [['main', 'up_to_date'], ['stg', 'up_to_date'], ['dev', 'up_to_date']],
    );
  });

  it('새 커밋 갱신: 체크아웃 안 된 브랜치는 ref만 옮기고 HEAD는 그대로', async () => {
    fx.pushCommits('dev', 4, 'feat: 쿠폰');
    const repo = await sync();
    const dev = branchOf(repo.branches, 'dev');
    assert.equal(dev.status, 'updated');
    assert.equal(dev.newCommits, 4);
    assert.deepEqual(dev.recentCommits, ['feat: 쿠폰 4', 'feat: 쿠폰 3', 'feat: 쿠폰 2']);
    assert.equal(fx.git(fx.work, 'rev-parse', 'dev'), fx.git(fx.work, 'rev-parse', 'origin/dev'));
    assert.equal(fx.git(fx.work, 'symbolic-ref', '--short', 'HEAD'), 'main');
    assert.equal(branchOf(repo.branches, 'main').status, 'up_to_date');
  });

  it('체크아웃된 브랜치 갱신: 작업 트리까지 fast-forward', async () => {
    fx.pushCommits('main', 2);
    const repo = await sync();
    const main = branchOf(repo.branches, 'main');
    assert.equal(main.status, 'updated');
    assert.equal(main.newCommits, 2);
    assert.ok(existsSync(path.join(fx.work, 'main.txt')));
    assert.equal(fx.git(fx.work, 'status', '--porcelain'), '');
  });

  it('작업 중 변경: 체크아웃된 브랜치는 건너뛰고, 다른 브랜치는 갱신', async () => {
    fx.pushCommits('main', 1);
    fx.pushCommits('dev', 1);
    writeFileSync(path.join(fx.work, 'README.md'), '# 작업 중\n');
    const before = fx.git(fx.work, 'rev-parse', 'main');
    const repo = await sync();
    const main = branchOf(repo.branches, 'main');
    assert.equal(main.status, 'skipped');
    assert.equal(main.reason, 'dirty');
    assert.equal(main.newCommits, 1);
    assert.equal(fx.git(fx.work, 'rev-parse', 'main'), before);
    assert.equal(branchOf(repo.branches, 'dev').status, 'updated');
  });

  it('작업 중 변경: ignore되지 않은 untracked 파일도 dirty', async () => {
    fx.pushCommits('main', 1);
    writeFileSync(path.join(fx.work, 'scratch.txt'), 'x\n');
    const repo = await sync();
    assert.equal(branchOf(repo.branches, 'main').reason, 'dirty');
  });

  describe('localFiles: ignore-untracked (12/11)', () => {
    const cfg = (localFiles?: string) => ({
      root: fx.root,
      timeouts: { fetchSec: 10, localSec: 10, totalSec: 60 },
      repos: { demo: { dir: 'demo', updateLocal: ['main', 'stg', 'dev'], default: true, ...(localFiles ? { localFiles } : {}) } },
    });

    it('git에 없는 새 파일만 있으면 체크아웃된 브랜치도 갱신, 그 파일은 그대로', async () => {
      fx.pushCommits('main', 2);
      writeFileSync(path.join(fx.work, 'local.env'), 'MY=1\n');
      const main = branchOf((await sync(await fx.load(cfg('ignore-untracked')))).branches, 'main');
      assert.equal(main.status, 'updated');
      assert.equal(main.newCommits, 2);
      assert.equal(fx.git(fx.work, 'rev-parse', 'main'), fx.git(fx.work, 'rev-parse', 'origin/main'));
      assert.equal(readFileSync(path.join(fx.work, 'local.env'), 'utf8'), 'MY=1\n');
    });

    it('tracked 파일을 고친 것은 여전히 dirty', async () => {
      fx.pushCommits('main', 1);
      writeFileSync(path.join(fx.work, 'README.md'), '# 작업 중\n');
      const main = branchOf((await sync(await fx.load(cfg('ignore-untracked')))).branches, 'main');
      assert.equal(main.status, 'skipped');
      assert.equal(main.reason, 'dirty');
    });

    it('로컬 새 파일이 받아올 파일과 이름이 같으면 git이 거부 → dirty, 아무것도 안 바뀜, 파일 이름은 안 나감', async () => {
      fx.pushCommits('main', 1); // main.txt 를 새로 만든다
      writeFileSync(path.join(fx.work, 'main.txt'), 'mine\n');
      const before = fx.git(fx.work, 'rev-parse', 'main');
      const main = branchOf((await sync(await fx.load(cfg('ignore-untracked')))).branches, 'main');
      assert.equal(main.status, 'skipped');
      assert.equal(main.reason, 'dirty');
      assert.equal(main.newCommits, 1);
      assert.doesNotMatch(main.message ?? '', /main\.txt/);
      assert.equal(fx.git(fx.work, 'rev-parse', 'main'), before);
      assert.equal(readFileSync(path.join(fx.work, 'main.txt'), 'utf8'), 'mine\n');
    });

    it('설정이 없거나 strict 면 지금처럼 새 파일도 dirty', async () => {
      fx.pushCommits('main', 1);
      writeFileSync(path.join(fx.work, 'local.env'), 'MY=1\n');
      assert.equal(branchOf((await sync(await fx.load(cfg('strict')))).branches, 'main').reason, 'dirty');
      assert.equal(branchOf((await sync(await fx.load(cfg()))).branches, 'main').reason, 'dirty');
    });

    it('잘못된 값은 설정 오류', async () => {
      await assert.rejects(fx.load(cfg('ignore-all')), /localFiles는/);
    });
  });

  it('갈라짐: 건너뛰고 로컬 커밋 수와 원격 새 커밋 수를 보고', async () => {
    fx.localCommit('dev', 'local: 임시 수정');
    fx.pushCommits('dev', 2);
    const before = fx.git(fx.work, 'rev-parse', 'dev');
    const repo = await sync();
    const dev = branchOf(repo.branches, 'dev');
    assert.equal(dev.status, 'skipped');
    assert.equal(dev.reason, 'diverged');
    assert.equal(dev.newCommits, 2);
    assert.equal(dev.localAhead, 1);
    assert.equal(fx.git(fx.work, 'rev-parse', 'dev'), before);
  });

  it('로컬만 앞섬: up_to_date + localAhead 정보', async () => {
    fx.localCommit('stg', 'local: 아직 push 안 함');
    const repo = await sync();
    const stg = branchOf(repo.branches, 'stg');
    assert.equal(stg.status, 'up_to_date');
    assert.equal(stg.localAhead, 1);
  });

  it('로컬 브랜치 없음: 만들지 않고 보고', async () => {
    fx.git(fx.work, 'branch', '-q', '-D', 'stg');
    fx.pushCommits('stg', 1);
    const repo = await sync();
    const stg = branchOf(repo.branches, 'stg');
    assert.equal(stg.status, 'skipped');
    assert.equal(stg.reason, 'missing_local_branch');
    assert.throws(() => fx.git(fx.work, 'rev-parse', '--verify', '--quiet', 'refs/heads/stg'));
  });

  it('commitSubjects: false 면 커밋 제목 없이 개수·상태만', async () => {
    fx.pushCommits('dev', 4, 'feat: 쿠폰');
    const config = await fx.load({
      root: fx.root,
      repos: { demo: { dir: 'demo', updateLocal: ['main', 'stg', 'dev'], default: true, commitSubjects: false } },
    });
    const dev = branchOf((await sync(config)).branches, 'dev');
    assert.equal(dev.status, 'updated');
    assert.equal(dev.newCommits, 4);
    assert.equal(dev.recentCommits, undefined);
    assert.ok(!('recentCommits' in dev));
  });

  it('원격 브랜치 없음', async () => {
    const config = await fx.load({
      root: fx.root,
      repos: { demo: { dir: 'demo', updateLocal: ['main', 'release'], default: true } },
    });
    const repo = await sync(config);
    const release = branchOf(repo.branches, 'release');
    assert.equal(release.status, 'skipped');
    assert.equal(release.reason, 'missing_remote_branch');
  });

  it('updateLocal에 없는 브랜치는 건드리지 않는다', async () => {
    fx.pushCommits('dev', 2);
    const before = fx.git(fx.work, 'rev-parse', 'dev');
    const config = await fx.load({
      root: fx.root,
      repos: { demo: { dir: 'demo', updateLocal: ['main'], default: true } },
    });
    const repo = await sync(config);
    assert.deepEqual(repo.branches.map((b) => b.branch), ['main']);
    assert.equal(fx.git(fx.work, 'rev-parse', 'dev'), before);
    // fetch는 했으므로 원격 추적 브랜치는 최신
    assert.notEqual(fx.git(fx.work, 'rev-parse', 'origin/dev'), before);
  });

  it('cherry-pick 진행 중: fetch와 보고만, 로컬 갱신은 전부 건너뜀', async () => {
    fx.pushCommits('dev', 1);
    fx.git(fx.work, 'fetch', '-q', 'origin');
    // main에서 dev.txt를 다르게 만들어 cherry-pick 충돌 상태를 만든다
    writeFileSync(path.join(fx.work, 'dev.txt'), 'conflict\n');
    fx.git(fx.work, 'add', '.');
    fx.git(fx.work, 'commit', '-q', '-m', 'local: dev.txt');
    assert.throws(() => fx.git(fx.work, 'cherry-pick', 'origin/dev'));
    fx.pushCommits('stg', 1);
    const stgBefore = fx.git(fx.work, 'rev-parse', 'stg');

    const repo = await sync();
    assert.equal(repo.status, 'ok');
    assert.equal(repo.operationInProgress, 'cherry-pick');
    const stg = branchOf(repo.branches, 'stg');
    assert.equal(stg.status, 'skipped');
    assert.equal(stg.reason, 'operation_in_progress');
    assert.equal(stg.newCommits, 1);
    assert.equal(fx.git(fx.work, 'rev-parse', 'stg'), stgBefore);
    assert.notEqual(fx.git(fx.work, 'rev-parse', 'origin/stg'), stgBefore); // fetch는 됨
  });

  it('커밋 제목의 제어 문자를 지우고 120자로 자른다', async () => {
    fx.pushCommits('dev', 1, `fix:\u001b[31m 빨강 ${'가'.repeat(200)}`);
    const repo = await sync();
    const subject = branchOf(repo.branches, 'dev').recentCommits?.[0] ?? '';
    assert.ok(!subject.includes('\u001b'));
    assert.equal(Array.from(subject).length, 121); // 120자 + …
  });
});

describe('sync_repos 원격 실패 분류', () => {
  let server: http.Server | undefined;

  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise((r) => server?.close(r));
      server = undefined;
    }
    fx.cleanup();
  });

  async function startServer(handler: http.RequestListener): Promise<number> {
    server = http.createServer(handler);
    await new Promise<void>((r) => server?.listen(0, '127.0.0.1', r));
    return (server.address() as AddressInfo).port;
  }

  it('인증 실패: auth_failed, 자격 증명은 결과에 남지 않음', async () => {
    const port = await startServer((_req, res) => {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="demo"' });
      res.end();
    });
    fx.git(fx.work, 'remote', 'set-url', 'origin', `http://naru:secret-value-123@127.0.0.1:${port}/demo.git`);
    const repo = await sync();
    assert.equal(repo.status, 'failed');
    assert.equal(repo.reason, 'auth_failed');
    assert.ok(!JSON.stringify(repo).includes('secret-value-123'));
  });

  it('접속 불가: network_unreachable', async () => {
    const port = await startServer(() => {});
    await new Promise((r) => server?.close(r)); // 포트를 닫는다
    server = undefined;
    fx.git(fx.work, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/demo.git`);
    const repo = await sync();
    assert.equal(repo.status, 'failed');
    assert.equal(repo.reason, 'network_unreachable');
  });

  it('응답 없음: 명령별 제한 시간을 넘기면 timeout', async () => {
    const port = await startServer(() => {}); // 응답하지 않는다
    fx.git(fx.work, 'remote', 'set-url', 'origin', `http://127.0.0.1:${port}/demo.git`);
    const config = await fx.load({
      root: fx.root,
      timeouts: { fetchSec: 1 },
      repos: { demo: { dir: 'demo', updateLocal: ['main'], default: true } },
    });
    const started = Date.now();
    const repo = await sync(config);
    assert.equal(repo.status, 'failed');
    assert.equal(repo.reason, 'timeout');
    assert.ok(Date.now() - started < 5000);
  });

  it('전체 제한 시간을 넘기면 남은 레포는 실행하지 않음', async () => {
    const config = await fx.load();
    let t = 0;
    const result = await syncRepos(config, ['demo'], { gitEnv: fx.gitEnv, now: () => (t += 61_000) });
    assert.equal(result.repos[0]?.reason, 'timeout');
  });
});
