// 환경 변수 읽기 (값은 naru-exec/.env에서 온다. 이 파일에서 값을 출력하지 않는다)
import path from 'node:path';

/** naru-exec 폴더. 상대 경로 설정은 이 폴더 기준으로 푼다. */
export const PACKAGE_DIR = path.resolve(import.meta.dirname, '..');

export const DEFAULT_PORT = 8790;

export function configPathFromEnv(env: NodeJS.ProcessEnv = process.env): string {
  const value = env.NARU_EXEC_REPOS_CONFIG;
  if (!value) throw new Error('NARU_EXEC_REPOS_CONFIG가 없음 (예: ../config/repos.demo.json)');
  return path.resolve(PACKAGE_DIR, value);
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
