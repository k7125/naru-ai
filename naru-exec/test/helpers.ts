// 테스트용 임시 레포: 네트워크 없이 로컬 bare 레포를 원격으로 쓴다.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.ts';
import { buildGitEnv } from '../src/git.ts';
import type { Config } from '../src/types.ts';

export interface Fixture {
  base: string;
  /** naru-exec 설정의 root */
  root: string;
  /** 원격 역할의 bare 레포 */
  bare: string;
  /** 동기화 대상 clone (root/demo) */
  work: string;
  /** 다른 사람 역할: 원격에 커밋을 push하는 clone */
  pusher: string;
  gitEnv: NodeJS.ProcessEnv;
  git: (cwd: string, ...args: string[]) => string;
  /** pusher에서 branch에 커밋 n개를 만들어 push */
  pushCommits: (branch: string, n: number, prefix?: string) => void;
  /** 동기화 대상 clone의 branch에 로컬 커밋 하나 (체크아웃은 잠깐 바꿨다 되돌림) */
  localCommit: (branch: string, subject: string) => void;
  writeConfig: (body: unknown) => string;
  load: (body?: unknown) => Promise<Config>;
  cleanup: () => void;
}

let seq = 0;

export function makeFixture(): Fixture {
  const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'naru-exec-test-')));
  const home = path.join(base, 'home');
  mkdirSync(home);
  // 전역·시스템 git 설정을 읽지 않게 격리
  const gitEnv = buildGitEnv(process.env, { HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' });

  const git = (cwd: string, ...args: string[]): string =>
    execFileSync(
      'git',
      ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
      { cwd, env: gitEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    ).trim();

  const bare = path.join(base, 'remote', 'demo.git');
  mkdirSync(bare, { recursive: true });
  git(bare, 'init', '--bare', '-q', '-b', 'main');

  const pusher = path.join(base, 'pusher');
  git(base, 'clone', '-q', bare, pusher);
  git(pusher, 'checkout', '-q', '-b', 'main');
  writeFileSync(path.join(pusher, 'README.md'), '# demo\n');
  git(pusher, 'add', '.');
  git(pusher, 'commit', '-q', '-m', 'init');
  git(pusher, 'push', '-q', 'origin', 'main');
  for (const b of ['stg', 'dev']) git(pusher, 'push', '-q', 'origin', `main:${b}`);
  git(pusher, 'fetch', '-q', 'origin');

  const root = path.join(base, 'root');
  mkdirSync(root);
  const work = path.join(root, 'demo');
  git(base, 'clone', '-q', bare, work);
  for (const b of ['stg', 'dev']) git(work, 'branch', '-q', '--track', b, `origin/${b}`);

  const pushCommits = (branch: string, n: number, prefix = `${branch} change`) => {
    git(pusher, 'fetch', '-q', 'origin');
    git(pusher, 'checkout', '-q', '-B', branch, `origin/${branch}`);
    for (let i = 1; i <= n; i++) {
      seq++;
      writeFileSync(path.join(pusher, `${branch}.txt`), `${seq}\n`);
      git(pusher, 'add', '.');
      git(pusher, 'commit', '-q', '-m', `${prefix} ${i}`);
    }
    git(pusher, 'push', '-q', 'origin', branch);
  };

  const localCommit = (branch: string, subject: string) => {
    const current = git(work, 'symbolic-ref', '--short', 'HEAD');
    if (current !== branch) git(work, 'checkout', '-q', branch);
    writeFileSync(path.join(work, `local-${branch}.txt`), `${subject}\n`);
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', subject);
    if (current !== branch) git(work, 'checkout', '-q', current);
  };

  const defaultConfig = {
    root,
    timeouts: { fetchSec: 10, localSec: 10, totalSec: 60 },
    repos: { demo: { dir: 'demo', updateLocal: ['main', 'stg', 'dev'], default: true } },
  };

  const writeConfig = (body: unknown) => {
    const file = path.join(base, `config-${++seq}.json`);
    writeFileSync(file, JSON.stringify(body));
    return file;
  };

  return {
    base,
    root,
    bare,
    work,
    pusher,
    gitEnv,
    git,
    pushCommits,
    localCommit,
    writeConfig,
    load: (body = defaultConfig) => loadConfig(writeConfig(body), { gitEnv, home }),
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}
