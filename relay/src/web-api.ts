// PC → 중계 /api/<메서드>: 허용 목록과 "그 사람 DM만" 검사 → 진짜 Bot Token으로 바꿔 Slack에 보낸다.
import type { FileProxy } from './files.ts';
import { MAX_UPLOAD_BYTES } from './files.ts';
import type { Logger } from './log.ts';
import type { PcHub } from './pc-hub.ts';
import type { SlackApi } from './slack-api.ts';
import type { Store, UserRecord } from './store.ts';
import { bearer } from './tokens.ts';

export const METHOD_RE = /^[a-z]+(\.[a-zA-Z]+){1,3}$/;

/** 대화방을 가리키는 입력 이름. 값은 그 사람 DM 이어야 한다 */
const CHANNEL_KEY: Record<string, string> = {
  'chat.postMessage': 'channel',
  'chat.update': 'channel',
  'chat.delete': 'channel',
  'conversations.info': 'channel',
  'conversations.history': 'channel',
  'conversations.replies': 'channel',
  'reactions.add': 'channel',
  'reactions.remove': 'channel',
  'assistant.threads.setStatus': 'channel_id',
  'assistant.threads.setTitle': 'channel_id',
  'assistant.threads.setSuggestedPrompts': 'channel_id',
  'files.completeUploadExternal': 'channel_id',
};

/** 대화방 검사 없이 허용 (아래에서 따로 검사하는 것 포함) */
const OTHER_ALLOWED = new Set(['auth.test', 'conversations.open', 'users.info', 'files.getUploadURLExternal']);

export const ALLOWED_METHODS = new Set([...Object.keys(CHANNEL_KEY), ...OTHER_ALLOWED]);

export type Params = Record<string, unknown>;

function str(v: unknown): string | undefined {
  return typeof v === 'string' ? v : typeof v === 'number' ? String(v) : undefined;
}

/** 통과면 null, 아니면 Slack 모양 오류 코드 */
export function checkPolicy(method: string, params: Params, user: UserRecord, botUserId: string | undefined): string | null {
  if (!ALLOWED_METHODS.has(method)) return 'naru_relay_method_not_allowed';
  const key = CHANNEL_KEY[method];
  if (key) {
    const ch = str(params[key]);
    const okChannel = ch === user.dmChannelId || (method === 'chat.postMessage' && ch === user.userId);
    if (!okChannel) return 'naru_relay_channel_not_allowed';
    // 여러 대화방에 공유하는 입력은 받지 않는다
    if (method === 'files.completeUploadExternal' && params.channels !== undefined && str(params.channels) !== user.dmChannelId) {
      return 'naru_relay_channel_not_allowed';
    }
    return null;
  }
  if (method === 'conversations.open') {
    const users = str(params.users);
    const channel = str(params.channel);
    if (users === user.userId && channel === undefined) return null;
    if (channel === user.dmChannelId && users === undefined) return null;
    return 'naru_relay_channel_not_allowed';
  }
  if (method === 'users.info') {
    const u = str(params.user);
    if (u === user.userId || (botUserId !== undefined && u === botUserId)) return null;
    return 'naru_relay_user_not_allowed';
  }
  if (method === 'files.getUploadURLExternal') {
    const len = Number(str(params.length));
    if (!Number.isInteger(len) || len < 1 || len > MAX_UPLOAD_BYTES) return 'naru_relay_file_too_large';
    return null;
  }
  return null; // auth.test
}

export interface ApiDeps {
  store: Store;
  api: SlackApi;
  files: FileProxy;
  hub: PcHub;
  publicUrl: string;
  botUserId: () => string | undefined;
  log: Logger;
}

export interface ApiResponse {
  status: number;
  headers: Record<string, string>;
  body: string | Buffer;
}

function slackError(error: string): ApiResponse {
  return { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify({ ok: false, error }) };
}

function json(data: unknown): ApiResponse {
  return { status: 200, headers: { 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(data) };
}

type Format = 'form' | 'json';

function parseBody(body: Buffer, contentType: string): { format: Format; params: Params } | undefined {
  const ct = contentType.toLowerCase();
  const text = body.toString('utf8');
  if (ct.startsWith('application/json')) {
    if (!text.trim()) return { format: 'json', params: {} };
    try {
      const v = JSON.parse(text) as unknown;
      if (v === null || typeof v !== 'object' || Array.isArray(v)) return undefined;
      return { format: 'json', params: v as Params };
    } catch {
      return undefined;
    }
  }
  if (ct.startsWith('application/x-www-form-urlencoded') || ct === '') {
    return { format: 'form', params: Object.fromEntries(new URLSearchParams(text)) };
  }
  return undefined;
}

function encode(format: Format, params: Params): { body: Buffer; contentType: string } {
  if (format === 'json') return { body: Buffer.from(JSON.stringify(params)), contentType: 'application/json; charset=utf-8' };
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    sp.append(k, typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));
  }
  return { body: Buffer.from(sp.toString()), contentType: 'application/x-www-form-urlencoded' };
}

export async function handleApiCall(method: string, body: Buffer, contentType: string, authHeader: string | undefined, deps: ApiDeps): Promise<ApiResponse> {
  if (!METHOD_RE.test(method)) return slackError('unknown_method');
  const parsed = parseBody(body, contentType);
  if (!parsed) return slackError('invalid_form_data');
  const { format, params } = parsed;
  const token = bearer(authHeader) ?? str(params.token);
  delete params.token;

  // Socket Mode 주소: PC 앱 토큰으로만
  if (method === 'apps.connections.open') {
    const user = deps.store.byAppToken(token);
    if (!user) {
      deps.log({ kind: 'api', method, ok: false, error: 'invalid_auth' });
      return slackError('invalid_auth');
    }
    const ticket = deps.hub.issueTicket(user.userId);
    const wsBase = deps.publicUrl.replace(/^http/, 'ws');
    deps.log({ kind: 'api', user: user.userId, method, ok: true });
    return json({ ok: true, url: `${wsBase}/socket?ticket=${ticket}` });
  }

  const user = deps.store.byBotToken(token);
  if (!user) {
    deps.log({ kind: 'api', method, ok: false, error: 'invalid_auth' });
    return slackError('invalid_auth');
  }
  const denied = checkPolicy(method, params, user, deps.botUserId());
  if (denied) {
    deps.log({ kind: 'api', user: user.userId, method, ok: false, error: denied });
    return slackError(denied);
  }
  delete params.team_id; // 워크스페이스는 진짜 토큰이 정한다

  const out = encode(format, params);
  let res;
  try {
    res = await deps.api.forward(method, out.body, out.contentType);
  } catch {
    deps.log({ kind: 'api', user: user.userId, method, ok: false, error: 'upstream_failed' });
    return { status: 502, headers: { 'Content-Type': 'text/plain' }, body: 'upstream failed' };
  }
  const headers: Record<string, string> = { 'Content-Type': res.contentType };
  if (res.retryAfter) headers['Retry-After'] = res.retryAfter;

  let data: Record<string, unknown> | undefined;
  try {
    data = JSON.parse(res.body.toString('utf8')) as Record<string, unknown>;
  } catch {
    data = undefined;
  }
  if (!data) {
    deps.log({ kind: 'api', user: user.userId, method, status: res.status, ok: false, error: 'non_json' });
    return { status: res.status, headers, body: res.body };
  }
  if (method === 'files.getUploadURLExternal' && data.ok === true && typeof data.upload_url === 'string') {
    data.upload_url = deps.files.addUpload(data.upload_url, user.userId, Number(str(params.length)));
  }
  const rewritten = deps.files.rewriteDownloads(data, user.userId);
  deps.log({ kind: 'api', user: user.userId, method, status: res.status, ok: data.ok === true, ...(data.ok === true ? {} : { error: str(data.error) }) });
  return { status: res.status, headers: { ...headers, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(rewritten) };
}
