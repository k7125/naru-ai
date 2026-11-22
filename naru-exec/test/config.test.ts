import assert from 'node:assert/strict';
import { mkdirSync, symlinkSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { ConfigError, isValidBranchName } from '../src/config.ts';
import { makeFixture, type Fixture } from './helpers.ts';

let fx: Fixture;

function repoConfig(dir: string, extra: Record<string, unknown> = {}) {
  return { root: fx.root, repos: { demo: { dir, updateLocal: ['main'], ...extra } } };
}

async function rejects(body: unknown, pattern: RegExp) {
  await assert.rejects(fx.load(body), (e: unknown) => {
    assert.ok(e instanceof ConfigError);
    assert.match(e.message, pattern);
    return true;
  });
}

describe('설정 검증', () => {
  beforeEach(() => {
    fx = makeFixture();
  });
  afterEach(() => fx.cleanup());

  it('올바른 설정을 읽는다 (default 생략 시 false, 기본 제한 시간)', async () => {
    const config = await fx.load(repoConfig('demo'));
    assert.equal(config.repos.get('demo')?.realDir, fx.work);
    assert.equal(config.repos.get('demo')?.default, false);
    assert.equal(config.timeouts.fetchMs, 60_000);
  });

  it('root는 ~/를 홈 폴더로 푼다', async () => {
    mkdirSync(path.join(fx.base, 'home', 'repos'));
    symlinkSync(fx.work, path.join(fx.base, 'home', 'repos', 'demo-link'));
    // 심볼릭 링크가 root 밖(fx.work)을 가리키므로 거부되어야 한다
    await rejects({ root: '~/repos', repos: { demo: { dir: 'demo-link', updateLocal: ['main'] } } }, /root 밖/);
  });

  it('../ 로 root 밖을 가리키면 거부', async () => {
    await rejects(repoConfig('../remote/demo.git'), /root 밖/);
  });

  it('root 안의 심볼릭 링크가 밖을 가리키면 거부', async () => {
    symlinkSync(fx.pusher, path.join(fx.root, 'escape'));
    await rejects(repoConfig('escape'), /실제 경로가 root 밖/);
  });

  it('절대 경로 dir은 거부', async () => {
    await rejects(repoConfig(fx.work), /상대 경로/);
  });

  it('git 작업 사본이 아니면 거부', async () => {
    mkdirSync(path.join(fx.root, 'plain'));
    await rejects(repoConfig('plain'), /git 작업 사본이 아님/);
  });

  it('작업 사본의 하위 폴더는 거부', async () => {
    mkdirSync(path.join(fx.work, 'sub'));
    await rejects(repoConfig('demo/sub'), /최상위 폴더가 아님/);
  });

  it('알 수 없는 키, 잘못된 브랜치 이름, 잘못된 레포 이름은 거부', async () => {
    await rejects({ ...repoConfig('demo'), extra: 1 }, /알 수 없는 키: extra/);
    await rejects(repoConfig('demo', { branch: 'main' }), /알 수 없는 키 branch/);
    await rejects({ root: fx.root, repos: { demo: { dir: 'demo', updateLocal: ['--force'] } } }, /허용되지 않는 브랜치/);
    await rejects({ root: fx.root, repos: { 'Bad Name': { dir: 'demo', updateLocal: ['main'] } } }, /레포 이름/);
    await rejects({ root: fx.root, repos: { demo: { dir: 'demo', updateLocal: ['main'], commitSubjects: 'no' } } }, /commitSubjects는 true\/false/);
  });

  it('브랜치 이름 규칙', () => {
    for (const ok of ['main', 'stg', 'dev', 'release/1.2', 'feature/a-b_c']) assert.ok(isValidBranchName(ok), ok);
    for (const bad of ['-x', 'a..b', 'a//b', 'a/', 'a.lock', '.hidden', 'a b', 'a;rm', 'a/.b', 'HEAD@{1}']) {
      assert.ok(!isValidBranchName(bad), bad);
    }
  });
});
