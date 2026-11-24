// 허용된 동작 목록과 입력 검증. HTTP 서버와 CLI가 같은 핸들러를 쓴다.
import { BusyError, InputError, NotConfiguredError } from './errors.ts';
import { notifyConflict, type NotifyConfig, type NotifyResult } from './notify.ts';
import { syncRepos } from './sync-repos.ts';
import type { Config, SyncResult } from './types.ts';

export { BusyError, InputError, NotConfiguredError } from './errors.ts';

export const ACTION_NAMES = ['sync_repos', 'notify_conflict'] as const;
export type ActionName = (typeof ACTION_NAMES)[number];
export type ActionResult = SyncResult | NotifyResult;

export function isActionName(name: string): name is ActionName {
  return (ACTION_NAMES as readonly string[]).includes(name);
}

export interface ActionContext {
  config: Config;
  gitEnv: NodeJS.ProcessEnv;
  /** notify_conflict 설정 (NARU_EXEC_NOTIFY_CONFIG). 없으면 notify_conflict는 503 */
  notify?: NotifyConfig;
  /** ncl에 넘길 환경 변수 (허용 목록만) */
  nclEnv?: NodeJS.ProcessEnv;
  /** 알림 받을 봇 파일 (~/.naru/notify-route.json, R3-5). 없으면 늘 PC별 앱(personal) */
  routeFile?: string;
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

// 동작마다 한 번에 하나씩. 동기화(최대 5분)가 도는 중에도 충돌 알림은 나가야 하므로 잠금을 나눈다.
const running = new Set<ActionName>();

export async function runAction(name: ActionName, input: unknown, ctx: ActionContext): Promise<ActionResult> {
  if (running.has(name)) throw new BusyError();
  running.add(name);
  try {
    switch (name) {
      case 'sync_repos': {
        const repos = parseSyncInput(input, ctx.config);
        return await syncRepos(ctx.config, repos, { gitEnv: ctx.gitEnv });
      }
      case 'notify_conflict': {
        if (!ctx.notify) throw new NotConfiguredError('notify_conflict 설정이 없음 (NARU_EXEC_NOTIFY_CONFIG)');
        return await notifyConflict(ctx.notify, input, ctx.nclEnv ?? {}, ctx.routeFile);
      }
    }
  } finally {
    running.delete(name);
  }
}
