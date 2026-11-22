// 환경 변수 읽기 (값은 naru-exec/.env에서 온다. 이 파일에서 값을 출력하지 않는다)
import os from 'node:os';
import path from 'node:path';

/** naru-exec 폴더. 상대 경로 설정은 이 폴더 기준으로 푼다. */
export const PACKAGE_DIR = path.resolve(import.meta.dirname, '..');

export const DEFAULT_PORT = 8790;

/** 설정 경로 풀기: ~/ 는 홈, 상대 경로는 naru-exec 폴더 기준 (PC별 목록 ~/.naru/repos.json 을 그대로 적을 수 있게) */
export function resolveConfigPath(value: string, home = os.homedir()): string {
  if (value === '~' || value.startsWith('~/')) return path.join(home, value.slice(1));
  return path.resolve(PACKAGE_DIR, value);
}

export function configPathFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.NARU_EXEC_REPOS_CONFIG;
  if (!value) throw new Error('NARU_EXEC_REPOS_CONFIG가 없음 (예: ../config/repos.demo.json)');
  return resolveConfigPath(value);
}

export function portFromEnv(env: NodeJS.ProcessEnv = process.env): number {
  const value = env.NARU_EXEC_PORT;
  if (value === undefined || value === '') return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('NARU_EXEC_PORT는 1024~65535 사이 정수');
  }
  return port;
}

/** notify_conflict 설정 파일 경로. 없으면 undefined (notify_conflict만 503, sync_repos는 그대로 동작) */
export function notifyConfigPathFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const value = env.NARU_EXEC_NOTIFY_CONFIG;
  if (!value) return undefined;
  return resolveConfigPath(value);
}
