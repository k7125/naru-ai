// 레포 목록 설정 읽기·검증. 레포 목록은 이 설정 파일에서만 온다.
import { readFile, realpath, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runGit } from './git.ts';
import type { Config, RepoConfig, Timeouts } from './types.ts';

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`설정 오류:\n- ${problems.join('\n- ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

export const REPO_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const MAX_REPOS = 50;
const MAX_BRANCHES = 10;

const DEFAULT_TIMEOUTS = { fetchSec: 60, localSec: 15, totalSec: 300 };
const TIMEOUT_LIMITS: Record<string, [number, number]> = {
  fetchSec: [1, 600],
  localSec: [1, 120],
  totalSec: [1, 3600],
};

/** 브랜치 이름: 영문·숫자·._/- 만, '-'로 시작 금지, '..', '//', '@{' 금지, '/'·'.'·'.lock'으로 끝나지 않음 */
export function isValidBranchName(b: string): boolean {
  return (
    /^[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/.test(b) &&
    !b.includes('..') &&
    !b.includes('//') &&
    !b.includes('/.') &&
    !b.endsWith('/') &&
    !b.endsWith('.') &&
    !b.endsWith('.lock')
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function expandHome(p: string, home: string): string {
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

/** child가 parent 안(같은 경로 제외)에 있는지 */
export function isInside(parent: string, child: string): boolean {
  const rel = path.relative(parent, child);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

export interface LoadConfigOptions {
  /** git 작업 사본 확인에 쓸 환경 변수 */
  gitEnv: NodeJS.ProcessEnv;
  home?: string;
}

export async function loadConfig(file: string, opts: LoadConfigOptions): Promise<Config> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(file, 'utf8'));
  } catch (e) {
    throw new ConfigError([`설정 파일을 읽을 수 없음 (${path.basename(file)}): ${(e as Error).message}`]);
  }
  const problems: string[] = [];
  if (!isPlainObject(raw)) throw new ConfigError(['설정 최상위는 객체여야 함']);

  for (const key of Object.keys(raw)) {
    if (!['root', 'timeouts', 'repos'].includes(key)) problems.push(`알 수 없는 키: ${key}`);
  }

  // root
  let root = '';
  if (typeof raw.root !== 'string' || raw.root.trim() === '') {
    problems.push('root는 비어 있지 않은 문자열이어야 함');
  } else {
    const expanded = expandHome(raw.root, opts.home ?? os.homedir());
    if (!path.isAbsolute(expanded)) {
      problems.push('root는 절대 경로 또는 ~/로 시작해야 함');
    } else {
      try {
        root = await realpath(expanded);
        if (!(await stat(root)).isDirectory()) problems.push('root가 폴더가 아님');
      } catch {
        problems.push(`root 폴더가 없음: ${raw.root}`);
      }
    }
  }

  // timeouts
  const t: Record<string, number> = { ...DEFAULT_TIMEOUTS };
  if (raw.timeouts !== undefined) {
    if (!isPlainObject(raw.timeouts)) {
      problems.push('timeouts는 객체여야 함');
    } else {
      for (const [k, v] of Object.entries(raw.timeouts)) {
        const limit = TIMEOUT_LIMITS[k];
        if (!limit) {
          problems.push(`timeouts의 알 수 없는 키: ${k}`);
        } else if (typeof v !== 'number' || !Number.isInteger(v) || v < limit[0] || v > limit[1]) {
          problems.push(`timeouts.${k}는 ${limit[0]}~${limit[1]} 사이 정수여야 함`);
        } else {
          t[k] = v;
        }
      }
    }
  }
  const timeouts: Timeouts = {
    fetchMs: (t.fetchSec ?? DEFAULT_TIMEOUTS.fetchSec) * 1000,
    localMs: (t.localSec ?? DEFAULT_TIMEOUTS.localSec) * 1000,
    totalMs: (t.totalSec ?? DEFAULT_TIMEOUTS.totalSec) * 1000,
  };

  // repos
  const repos = new Map<string, RepoConfig>();
  if (!isPlainObject(raw.repos)) {
    problems.push('repos는 객체여야 함');
  } else {
    const entries = Object.entries(raw.repos);
    if (entries.length === 0) problems.push('repos가 비어 있음');
    if (entries.length > MAX_REPOS) problems.push(`repos는 ${MAX_REPOS}개까지`);
    for (const [name, value] of entries) {
      const p = `repos.${name}`;
      if (!REPO_NAME_RE.test(name)) {
        problems.push(`${p}: 레포 이름은 소문자·숫자·._- 만 (64자 이하)`);
        continue;
      }
      if (!isPlainObject(value)) {
        problems.push(`${p}: 객체여야 함`);
        continue;
      }
      for (const key of Object.keys(value)) {
        if (!['dir', 'updateLocal', 'default', 'commitSubjects', 'localFiles'].includes(key)) problems.push(`${p}: 알 수 없는 키 ${key}`);
      }
      const { dir, updateLocal } = value;
      const isDefault = value.default ?? false;
      if (typeof isDefault !== 'boolean') problems.push(`${p}.default는 true/false`);
      const commitSubjects = value.commitSubjects ?? true;
      if (typeof commitSubjects !== 'boolean') problems.push(`${p}.commitSubjects는 true/false`);
      const localFiles = value.localFiles ?? 'strict';
      if (localFiles !== 'strict' && localFiles !== 'ignore-untracked') problems.push(`${p}.localFiles는 "strict" 또는 "ignore-untracked"`);
      if (!Array.isArray(updateLocal) || updateLocal.length === 0 || updateLocal.length > MAX_BRANCHES) {
        problems.push(`${p}.updateLocal은 브랜치 이름 1~${MAX_BRANCHES}개 배열`);
        continue;
      }
      const branches: string[] = [];
      for (const b of updateLocal) {
        if (typeof b !== 'string' || !isValidBranchName(b)) {
          problems.push(`${p}.updateLocal: 허용되지 않는 브랜치 이름 ${JSON.stringify(b)}`);
        } else if (branches.includes(b)) {
          problems.push(`${p}.updateLocal: 중복 ${b}`);
        } else {
          branches.push(b);
        }
      }
      if (typeof dir !== 'string' || dir.trim() === '') {
        problems.push(`${p}.dir은 비어 있지 않은 문자열`);
        continue;
      }
      if (path.isAbsolute(dir) || dir.startsWith('~')) {
        problems.push(`${p}.dir은 root 기준 상대 경로여야 함`);
        continue;
      }
      if (!root) continue;
      const resolved = path.resolve(root, dir);
      if (!isInside(root, resolved)) {
        problems.push(`${p}.dir이 root 밖을 가리킴`);
        continue;
      }
      let realDir: string;
      try {
        realDir = await realpath(resolved);
      } catch {
        problems.push(`${p}.dir 폴더가 없음: ${dir}`);
        continue;
      }
      if (!isInside(root, realDir)) {
        problems.push(`${p}.dir의 실제 경로가 root 밖임 (심볼릭 링크)`);
        continue;
      }
      const gitProblem = await checkWorkingCopy(realDir, opts.gitEnv);
      if (gitProblem) {
        problems.push(`${p}: ${gitProblem}`);
        continue;
      }
      for (const other of repos.values()) {
        if (other.realDir === realDir) problems.push(`${p}: ${other.name}와 같은 폴더`);
      }
      repos.set(name, { name, dir, realDir, updateLocal: branches, default: isDefault === true, commitSubjects: commitSubjects !== false, localFiles: localFiles === 'ignore-untracked' ? 'ignore-untracked' : 'strict' });
    }
  }

  if (problems.length > 0) throw new ConfigError(problems);
  return { root, timeouts, repos };
}

/** git 작업 사본(최상위, bare 아님, origin 있음)인지 확인. 문제가 있으면 설명을 돌려준다. */
async function checkWorkingCopy(realDir: string, gitEnv: NodeJS.ProcessEnv): Promise<string | null> {
  const opts = { cwd: realDir, env: gitEnv, timeoutMs: 10_000 };
  const top = await runGit(['rev-parse', '--is-bare-repository', '--show-toplevel'], opts);
  if (!top.ok) return 'git 작업 사본이 아님';
  const [bare, toplevel] = top.stdout.trim().split('\n');
  if (bare !== 'false' || !toplevel) return 'bare 레포는 쓸 수 없음';
  let realTop: string;
  try {
    realTop = await realpath(toplevel);
  } catch {
    return 'git 최상위 폴더를 확인할 수 없음';
  }
  if (realTop !== realDir) return 'dir이 git 작업 사본의 최상위 폴더가 아님';
  // URL은 출력하지 않고 종료 코드만 본다
  const origin = await runGit(['config', '--get', 'remote.origin.url'], opts);
  if (!origin.ok) return '원격 origin이 없음';
  return null;
}

/** 실행 직전 다시 확인: 경로가 여전히 root 안의 같은 폴더인지 (시작 후 심볼릭 링크 교체 대비) */
export async function stillInside(config: Config, repo: RepoConfig): Promise<boolean> {
  try {
    const real = await realpath(path.resolve(config.root, repo.dir));
    return real === repo.realDir && isInside(config.root, real);
  } catch {
    return false;
  }
}
