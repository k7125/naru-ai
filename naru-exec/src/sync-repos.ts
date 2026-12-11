// sync_repos: 등록된 레포를 fetch하고, updateLocal 브랜치만 fast-forward로 갱신한다.
// checkout, reset, rebase, force는 쓰지 않는다. 브랜치를 새로 만들지 않는다.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { stillInside } from './config.ts';
import {
  classifyLocalError,
  classifyRemoteError,
  cleanSubject,
  errorMessage,
  runGit,
  type GitResult,
} from './git.ts';
import type { BranchResult, Config, RepoConfig, RepoResult, SyncResult } from './types.ts';

const RECENT_LIMIT = 3;

/** 진행 중인 git 작업 표시 파일 → 작업 이름 */
const IN_PROGRESS_MARKERS: [string, string][] = [
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase'],
  ['MERGE_HEAD', 'merge'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect'],
];

export interface SyncOptions {
  gitEnv: NodeJS.ProcessEnv;
  now?: () => number;
}

class Runner {
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv;
  readonly config: Config;
  readonly deadline: number;
  readonly now: () => number;

  constructor(cwd: string, config: Config, env: NodeJS.ProcessEnv, deadline: number, now: () => number) {
    this.cwd = cwd;
    this.config = config;
    this.env = env;
    this.deadline = deadline;
    this.now = now;
  }

  private timeout(perCommandMs: number): number {
    return Math.min(perCommandMs, this.deadline - this.now());
  }

  remote(args: string[]): Promise<GitResult> {
    return runGit(args, { cwd: this.cwd, env: this.env, timeoutMs: this.timeout(this.config.timeouts.fetchMs) });
  }

  local(args: string[]): Promise<GitResult> {
    return runGit(args, { cwd: this.cwd, env: this.env, timeoutMs: this.timeout(this.config.timeouts.localMs) });
  }
}

/** 실패한 로컬 git 명령을 나타내는 예외 (브랜치 단위로 잡는다) */
class LocalGitError extends Error {
  readonly result: GitResult;
  constructor(result: GitResult) {
    super(errorMessage(result));
    this.result = result;
  }
}

async function must(p: Promise<GitResult>): Promise<string> {
  const r = await p;
  if (!r.ok) throw new LocalGitError(r);
  return r.stdout;
}

/** ref가 가리키는 커밋. 없으면 null */
async function resolveRef(git: Runner, ref: string): Promise<string | null> {
  const r = await git.local(['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (r.ok) return r.stdout.trim();
  if (r.timedOut) throw new LocalGitError(r);
  return null;
}

export async function syncRepos(config: Config, names: string[], opts: SyncOptions): Promise<SyncResult> {
  const now = opts.now ?? Date.now;
  const started = now();
  const deadline = started + config.timeouts.totalMs;
  const repos: RepoResult[] = [];

  for (const name of names) {
    const repo = config.repos.get(name);
    if (!repo) throw new Error(`등록되지 않은 레포: ${name}`); // 입력 검증에서 이미 걸러진다
    if (now() >= deadline) {
      repos.push({ name, status: 'failed', reason: 'timeout', message: '전체 제한 시간을 넘겨 실행하지 않음', branches: [] });
      continue;
    }
    repos.push(await syncOne(config, repo, new Runner(repo.realDir, config, opts.gitEnv, deadline, now)));
  }

  return {
    action: 'sync_repos',
    startedAt: new Date(started).toISOString(),
    finishedAt: new Date(now()).toISOString(),
    repos,
  };
}

async function syncOne(config: Config, repo: RepoConfig, git: Runner): Promise<RepoResult> {
  const base = { name: repo.name };

  if (!(await stillInside(config, repo))) {
    return { ...base, status: 'failed', reason: 'path_changed', message: '레포 경로가 바뀌어 실행하지 않음', branches: [] };
  }

  // 1. fetch는 레포마다 한 번
  const fetched = await git.remote(['fetch', '--prune', '--no-recurse-submodules', '--no-write-fetch-head', '--quiet', 'origin']);
  if (!fetched.ok) {
    return { ...base, status: 'failed', reason: classifyRemoteError(fetched), message: errorMessage(fetched), branches: [] };
  }

  try {
    const gitDir = (await must(git.local(['rev-parse', '--absolute-git-dir']))).trim();
    const operation = IN_PROGRESS_MARKERS.find(([file]) => existsSync(path.join(gitDir, file)))?.[1];

    const head = await git.local(['symbolic-ref', '--quiet', '--short', 'HEAD']);
    if (!head.ok && head.timedOut) throw new LocalGitError(head);
    const current = head.ok ? head.stdout.trim() : null; // null: detached HEAD

    let dirty: boolean | undefined; // 필요할 때만 계산
    const branches: BranchResult[] = [];
    for (const branch of repo.updateLocal) {
      branches.push(
        await syncBranch(git, branch, {
          operation,
          isCurrent: branch === current,
          isDirty: async () => (dirty ??= await isDirty(git, repo.localFiles === 'ignore-untracked')),
          commitSubjects: repo.commitSubjects !== false,
        }),
      );
    }
    return { ...base, status: 'ok', ...(operation ? { operationInProgress: operation } : {}), branches };
  } catch (e) {
    if (e instanceof LocalGitError) {
      return { ...base, status: 'failed', reason: classifyLocalError(e.result), message: e.message, branches: [] };
    }
    throw e;
  }
}

/** 작업 중인 변경: tracked 변경, ignore되지 않은 untracked 파일 (ignoreUntracked면 tracked 변경만) */
async function isDirty(git: Runner, ignoreUntracked = false): Promise<boolean> {
  const out = await must(git.local(['status', '--porcelain=v1', ignoreUntracked ? '--untracked-files=no' : '--untracked-files=normal']));
  return out.trim().length > 0;
}

/** merge --ff-only 가 git에 없는 로컬 파일을 덮어쓰게 돼서 거부했는지 (이때 git은 아무것도 바꾸지 않는다) */
export function isUntrackedOverwrite(stderr: string): boolean {
  return /untracked working tree files would be (overwritten|removed)/i.test(stderr);
}

/** 파일 이름은 결과에 넣지 않는다 (업무 레포 파일 이름이 Slack·AI로 나가지 않게) */
const UNTRACKED_OVERWRITE_MESSAGE = '로컬에만 있는 파일이 받아올 커밋의 파일과 이름이 같아 갱신하지 않음';

interface BranchContext {
  operation: string | undefined;
  isCurrent: boolean;
  isDirty: () => Promise<boolean>;
  /** false면 커밋 제목을 읽지도 넣지도 않는다 */
  commitSubjects: boolean;
}

async function syncBranch(git: Runner, branch: string, ctx: BranchContext): Promise<BranchResult> {
  const localRef = `refs/heads/${branch}`;
  const remoteRef = `refs/remotes/origin/${branch}`;
  try {
    const remoteSha = await resolveRef(git, remoteRef);
    if (!remoteSha) return { branch, status: 'skipped', reason: 'missing_remote_branch' };
    const localSha = await resolveRef(git, localRef);
    if (!localSha) return { branch, status: 'skipped', reason: 'missing_local_branch' };
    if (localSha === remoteSha) return { branch, status: 'up_to_date' };

    const counts = (await must(git.local(['rev-list', '--left-right', '--count', `${localSha}...${remoteSha}`]))).trim();
    const [ahead = 0, behind = 0] = counts.split(/\s+/).map(Number);
    const info = ahead > 0 ? { localAhead: ahead } : {};
    if (behind === 0) return { branch, status: 'up_to_date', ...info };

    const subjects = ctx.commitSubjects
      ? { recentCommits: (await must(git.local(['log', '--format=%s', `-n${RECENT_LIMIT}`, `${localSha}..${remoteSha}`]))).split('\n').filter((s) => s.trim() !== '').map(cleanSubject) }
      : {};
    const pending = { newCommits: behind, ...info, ...subjects };

    // 2~3. 갱신하지 않는 경우
    if (ctx.operation) {
      return { branch, status: 'skipped', reason: 'operation_in_progress', ...pending, message: `${ctx.operation} 진행 중` };
    }
    if (ahead > 0) return { branch, status: 'skipped', reason: 'diverged', ...pending };
    if (ctx.isCurrent && (await ctx.isDirty())) return { branch, status: 'skipped', reason: 'dirty', ...pending };

    // fast-forward만. 체크아웃된 브랜치는 merge --ff-only, 아니면 로컬 fetch로 ref만 옮긴다.
    const r = ctx.isCurrent
      ? await git.local(['merge', '--ff-only', '--no-stat', '--quiet', remoteRef])
      : await git.local(['fetch', '--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', '--quiet', '.', `${remoteRef}:${localRef}`]);
    if (!r.ok && ctx.isCurrent && !r.timedOut && isUntrackedOverwrite(r.stderr)) {
      return { branch, status: 'skipped', reason: 'dirty', message: UNTRACKED_OVERWRITE_MESSAGE, ...pending };
    }
    if (!r.ok) return { branch, status: 'failed', reason: classifyLocalError(r), message: errorMessage(r), ...pending };

    const after = await resolveRef(git, localRef);
    if (after !== remoteSha) {
      return { branch, status: 'failed', reason: 'git_error', message: '갱신 후 브랜치 위치가 원격과 다름', ...pending };
    }
    return { branch, status: 'updated', ...pending };
  } catch (e) {
    if (e instanceof LocalGitError) {
      return { branch, status: 'failed', reason: classifyLocalError(e.result), message: e.message };
    }
    throw e;
  }
}
