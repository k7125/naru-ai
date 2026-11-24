// 중계 서버 설정: 환경 변수(relay/.env)에서만 읽는다. 값은 출력하지 않는다.

export const HOST = '127.0.0.1'; // Caddy가 앞에서 받는다. 설정으로 바꿀 수 없다
export const DEFAULT_PORT = 8791;
export const DEFAULT_SLACK_API_URL = 'https://slack.com/api/';

export interface RelayConfig {
  /** 공용 앱 Bot Token (xoxb-) — 이 서버에만 있다 */
  botToken: string;
  /** 공용 앱 App-Level Token (xapp-, connections:write) */
  appToken: string;
  /** 받을 워크스페이스. 비우면 auth.test 결과를 쓴다 */
  teamId?: string;
  /** PC가 들어오는 주소 (예: https://34-1-2-3.sslip.io), 끝 / 없음 */
  publicUrl: string;
  port: number;
  /** users.json 이 있는 폴더 */
  dataDir: string;
  /** 진짜 Slack Web API 주소 (시험 때만 바꿈), 끝 / 있음 */
  slackApiUrl: string;
  /** 설치 안내에 덧붙일 주소 (선택) */
  installUrl?: string;
}

export class ConfigError extends Error {}

function isLocalHttp(u: URL): boolean {
  return u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
}

function parseUrl(name: string, value: string | undefined): URL {
  if (!value) throw new ConfigError(`${name}이 없음`);
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    throw new ConfigError(`${name}이 주소 형식이 아님`);
  }
  if (u.protocol !== 'https:' && !isLocalHttp(u)) throw new ConfigError(`${name}은 https:// 여야 함 (시험용 http://127.0.0.1 만 예외)`);
  if (u.username || u.password || u.search || u.hash) throw new ConfigError(`${name}에 사용자·쿼리·# 를 넣지 않음`);
  return u;
}

export function loadConfig(env: NodeJS.ProcessEnv): RelayConfig {
  const botToken = env.SLACK_BOT_TOKEN ?? '';
  const appToken = env.SLACK_APP_TOKEN ?? '';
  if (!/^xoxb-[A-Za-z0-9-]+$/.test(botToken)) throw new ConfigError('SLACK_BOT_TOKEN이 없거나 xoxb- 형식이 아님');
  if (!/^xapp-[A-Za-z0-9-]+$/.test(appToken)) throw new ConfigError('SLACK_APP_TOKEN이 없거나 xapp- 형식이 아님');
  const teamId = env.SLACK_TEAM_ID?.trim() || undefined;
  if (teamId && !/^T[A-Z0-9]{5,20}$/.test(teamId)) throw new ConfigError('SLACK_TEAM_ID 형식이 아님 (T…)');

  const pub = parseUrl('RELAY_PUBLIC_URL', env.RELAY_PUBLIC_URL);
  if (pub.pathname !== '/') throw new ConfigError('RELAY_PUBLIC_URL에는 경로를 넣지 않음 (https://호스트 까지만)');
  const publicUrl = pub.origin;

  const port = env.RELAY_PORT ? Number(env.RELAY_PORT) : DEFAULT_PORT;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new ConfigError('RELAY_PORT는 1024~65535');

  const dataDir = env.RELAY_DATA_DIR?.trim();
  if (!dataDir || !dataDir.startsWith('/')) throw new ConfigError('RELAY_DATA_DIR은 절대 경로');

  const api = parseUrl('SLACK_API_URL', env.SLACK_API_URL || DEFAULT_SLACK_API_URL);
  const slackApiUrl = api.href.endsWith('/') ? api.href : `${api.href}/`;

  let installUrl: string | undefined;
  if (env.RELAY_INSTALL_URL) installUrl = parseUrl('RELAY_INSTALL_URL', env.RELAY_INSTALL_URL).href;

  return { botToken, appToken, teamId, publicUrl, port, dataDir, slackApiUrl, installUrl };
}
