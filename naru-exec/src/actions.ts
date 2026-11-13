// 허용된 동작 목록과 입력 검증. HTTP 서버와 CLI가 같은 핸들러를 쓴다.
import { syncRepos } from './sync-repos.ts';
import type { Config, SyncResult } from './types.ts';

export const ACTION_NAMES = ['sync_repos'] as const;
export type ActionName = (typeof ACTION_NAMES)[number];

export function isActionName(name: string): name is ActionName {
  return (ACTION_NAMES as readonly string[]).includes(name);
}

/** 요청이 잘못됨 (HTTP 400) */
export class InputError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'InputError';
    this.code = code;
    this.details = details;
  }
}

/** 이미 실행 중 (HTTP 409) */
export class BusyError extends Error {
  constructor() {
    super('다른 동작이 실행 중');
    this.name = 'BusyError';
  }
}

export interface ActionContext {
  config: Config;
  gitEnv: NodeJS.ProcessEnv;
}

const MAX_REPO_ARGS = 20;

/** sync_repos 입력: { repos?: string[] }. 그 밖의 키(브랜치, 경로 등)는 거부 */
export function parseSyncInput(input: unknown, config: Config): string[] {
  const body = input ?? {};
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new InputError('invalid_input', '입력은 JSON 객체여야 함');
  }
  const extra = Object.keys(body).filter((k) => k !== 'repos');
  if (extra.length > 0) {
    throw new InputError('invalid_input', `허용되지 않는 입력: ${extra.slice(0, 5).join(', ')}`, { allowed: ['repos'] });
  }
  const registered = [...config.repos.keys()];
  const repos = (body as { repos?: unknown }).repos;

  if (repos === undefined || (Array.isArray(repos) && repos.length === 0)) {
    return registered.filter((name) => config.repos.get(name)?.default);
  }
  if (!Array.isArray(repos) || repos.length > MAX_REPO_ARGS || !repos.every((r) => typeof r === 'string' && r.length <= 64)) {
    throw new InputError('invalid_input', `repos는 레포 이름 문자열 배열 (${MAX_REPO_ARGS}개 이하)`);
  }
  const unknown = repos.filter((r) => !config.repos.has(r));
  if (unknown.length > 0) {
    throw new InputError('unknown_repo', '등록되지 않은 레포 이름', {
      unknown: unknown.slice(0, 5).map((r) => r.slice(0, 64)),
      registered,
    });
  }
  return [...new Set(repos as string[])];
}

let running = false;

export async function runAction(name: ActionName, input: unknown, ctx: ActionContext): Promise<SyncResult> {
  if (running) throw new BusyError();
  running = true;
  try {
    switch (name) {
      case 'sync_repos': {
        const repos = parseSyncInput(input, ctx.config);
        return await syncRepos(ctx.config, repos, { gitEnv: ctx.gitEnv });
      }
    }
  } finally {
    running = false;
  }
}
