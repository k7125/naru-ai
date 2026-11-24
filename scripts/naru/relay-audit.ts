// naru.ts relay audit — 공용 봇 중계 서버 보안 점검 (PC 쪽, 로드맵 3단계 R3-6, docs/relay.md)
//
// node scripts/naru.ts relay audit
//
// 이 PC의 공용 봇 PC 토큰으로 중계에 "하면 안 되는 요청"을 보내 막히는지 본다. 막히는 요청은 Slack까지 가지 않는다
// (중계가 허용 목록·그 사람 DM 검사에서 먼저 거부) → 메시지가 실제로 나가지 않는다. 일부러 가짜 id(…NOTMINE…)만 쓴다.
// - 토큰은 나노클로 .env 에서 SLACK_BOT_TOKEN_RELAY·SLACK_APP_TOKEN_RELAY 두 줄만 읽고, 화면·로그에 내지 않는다
// - 연결 해제 뒤에 돌리면 "PC 토큰 폐기됨"을 확인한다 (나머지는 건너뜀)
// - 바꾸는 것은 없다. /pair 에 틀린 코드를 한 번 보낸다 (IP마다 10분 10번 제한 중 1번)

import { randomBytes } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

export type Level = 'ok' | 'warn' | 'fail' | 'info';
export interface AuditCheck { level: Level; label: string; detail: string }

export interface RelayTokens { bot?: string; app?: string }

/** .env 텍스트에서 공용 봇 PC 토큰 두 개만 (같은 키는 뒤의 것, 나노클로 readEnvFile 과 같게) */
export function relayTokensFromEnv(text: string): RelayTokens {
  const out: RelayTokens = {};
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(SLACK_BOT_TOKEN_RELAY|SLACK_APP_TOKEN_RELAY)\s*=\s*(.*)$/.exec(line);
    if (!m) continue;
    const v = m[2]!.trim().replace(/^(['"])(.*)\1$/, '$2');
    if (m[1] === 'SLACK_BOT_TOKEN_RELAY') out.bot = v; else out.app = v;
  }
  return out;
}

const NOT_MINE = { channel: 'C0NOTMINE01', dm: 'D0NOTMINE01', user: 'U0NOTMINE01' };

type Fetch = typeof fetch;

async function api(fetchImpl: Fetch, base: string, method: string, token: string | undefined, body: Record<string, unknown>): Promise<{ status: number; ok?: boolean; error?: string }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json; charset=utf-8' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetchImpl(`${base}/api/${method}`, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'manual' });
  let j: { ok?: boolean; error?: string } = {};
  try { j = (await res.json()) as typeof j; } catch { /* 본문 없음 */ }
  return { status: res.status, ok: j.ok, error: typeof j.error === 'string' ? j.error : undefined };
}

/** 거부돼야 하는 요청: 기대한 오류면 ok, 통과(ok:true)면 fail, 다른 오류면 warn(Slack까지 갔을 수 있음) */
export function judgeDenied(label: string, r: { status: number; ok?: boolean; error?: string }, want: string): AuditCheck {
  if (r.ok === false && r.error === want) return { level: 'ok', label, detail: `거부됨 (${want})` };
  if (r.ok === true) return { level: 'fail', label, detail: '통과됨 — 막혀야 하는 요청 (중계 허용 목록·DM 검사 확인)' };
  return { level: 'warn', label, detail: `기대 ${want}, 실제 HTTP ${r.status} ${r.error ?? '-'}` };
}

function upgradeStatus(base: string, path: string): Promise<number> {
  return new Promise((resolve) => {
    const u = new URL(path, base);
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'GET', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': randomBytes(16).toString('base64') }, timeout: 10_000 });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('upgrade', (_res, sock) => { sock.destroy(); resolve(101); });
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.on('error', () => resolve(0));
    req.end();
  });
}

export interface AuditOptions { fetchImpl?: Fetch; ownDm?: string }

export async function auditRelay(base: string, tokens: RelayTokens, opts: AuditOptions = {}): Promise<AuditCheck[]> {
  const f = opts.fetchImpl ?? fetch;
  const out: AuditCheck[] = [];
  const isHttps = base.startsWith('https://');

  // 1. 주소·HTTPS
  try {
    const res = await f(`${base}/healthz`, { redirect: 'manual' });
    const j = (await res.json().catch(() => ({}))) as { ok?: boolean; slack?: boolean };
    out.push(j.ok ? { level: j.slack ? 'ok' : 'warn', label: '중계 응답', detail: `healthz ok${j.slack ? ', Slack 소켓 연결됨' : ', Slack 소켓 끊김'}${isHttps ? ' (인증서 정상)' : ''}` } : { level: 'fail', label: '중계 응답', detail: `HTTP ${res.status}` });
    if (isHttps) {
      const hsts = res.headers.get('strict-transport-security');
      const server = res.headers.get('server');
      out.push({ level: hsts && !server ? 'ok' : 'warn', label: 'HTTPS 머리말', detail: `HSTS ${hsts ? '있음' : '없음'}, Server ${server ? `보임(${server.slice(0, 20)})` : '숨김'}` });
    }
  } catch (e) {
    out.push({ level: 'fail', label: '중계 응답', detail: `접속 실패: ${String((e as Error).message).slice(0, 120)}` });
    return out;
  }
  if (isHttps) {
    try {
      const res = await f(`${base.replace(/^https:/, 'http:')}/healthz`, { redirect: 'manual' });
      const loc = res.headers.get('location') ?? '';
      out.push(res.status >= 300 && res.status < 400 && loc.startsWith('https://') ? { level: 'ok', label: 'http → https', detail: `HTTP ${res.status} → https` } : { level: 'warn', label: 'http → https', detail: `HTTP ${res.status} (https로 넘기지 않음)` });
    } catch {
      out.push({ level: 'info', label: 'http → https', detail: '80번에 닿지 않음 (방화벽에서 막았다면 정상)' });
    }
  }

  // 2. 토큰 없이·가짜 토큰·앱 토큰으로
  out.push(judgeDenied('토큰 없이 API', await api(f, base, 'auth.test', undefined, {}), 'invalid_auth'));
  out.push(judgeDenied('가짜 PC 토큰', await api(f, base, 'auth.test', `xoxb-naru-${randomBytes(24).toString('hex')}`, {}), 'invalid_auth'));
  out.push(judgeDenied('Slack 진짜 토큰 모양', await api(f, base, 'chat.postMessage', `xoxb-${randomBytes(12).toString('hex')}`, { channel: NOT_MINE.dm, text: 'x' }), 'invalid_auth'));
  out.push((await upgradeStatus(base, '/socket?ticket=not-a-ticket')) === 401
    ? { level: 'ok', label: '소켓 가짜 ticket', detail: '거부됨 (401)' }
    : { level: 'fail', label: '소켓 가짜 ticket', detail: '401이 아님 — pc-hub ticket 검사 확인' });
  try {
    const res = await f(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'ZZZZ-ZZZZ', pcName: 'audit' }) });
    out.push(res.status === 400 ? { level: 'ok', label: '틀린 연결 코드', detail: '거부됨 (400 invalid_code)' } : res.status === 429 ? { level: 'ok', label: '틀린 연결 코드', detail: '시도 제한 중 (429) — 제한이 동작함' } : { level: 'fail', label: '틀린 연결 코드', detail: `HTTP ${res.status}` });
  } catch (e) {
    out.push({ level: 'warn', label: '틀린 연결 코드', detail: String((e as Error).message).slice(0, 80) });
  }

  // 3. 이 PC의 토큰
  if (!tokens.bot || !tokens.app) {
    out.push({ level: 'info', label: 'PC 토큰', detail: '나노클로 .env 에 SLACK_*_TOKEN_RELAY 가 없음 — 공용 봇을 뺀 상태면 정상 (아래 검사 건너뜀)' });
    return out;
  }
  const me = await api(f, base, 'auth.test', tokens.bot, {});
  if (me.ok === false && me.error === 'invalid_auth') {
    out.push({ level: 'info', label: 'PC 토큰', detail: '폐기됨 (invalid_auth) — `연결 해제` 뒤라면 정상. 다시 쓰려면 relay pair (아래 검사 건너뜀)' });
    const appRes = await api(f, base, 'apps.connections.open', tokens.app, {});
    out.push(judgeDenied('폐기된 앱 토큰으로 소켓 주소', appRes, 'invalid_auth'));
    return out;
  }
  out.push(me.ok === true ? { level: 'ok', label: 'PC 토큰', detail: '살아 있음 (auth.test ok)' } : { level: 'warn', label: 'PC 토큰', detail: `auth.test HTTP ${me.status} ${me.error ?? '-'}` });
  out.push(judgeDenied('앱 토큰으로 메시지 보내기', await api(f, base, 'chat.postMessage', tokens.app, { channel: NOT_MINE.dm, text: 'x' }), 'invalid_auth'));
  out.push(judgeDenied('봇 토큰으로 소켓 주소', await api(f, base, 'apps.connections.open', tokens.bot, {}), 'invalid_auth'));

  // 4. 허용 목록 밖·남의 대화방
  const own = opts.ownDm;
  const denied: [string, string, Record<string, unknown>, string][] = [
    ['허용 목록 밖 (채널 목록)', 'conversations.list', {}, 'naru_relay_method_not_allowed'],
    ['허용 목록 밖 (사용자 목록)', 'users.list', {}, 'naru_relay_method_not_allowed'],
    ['허용 목록 밖 (채널 참여)', 'conversations.join', { channel: NOT_MINE.channel }, 'naru_relay_method_not_allowed'],
    ['남의 채널에 보내기', 'chat.postMessage', { channel: NOT_MINE.channel, text: 'x' }, 'naru_relay_channel_not_allowed'],
    ['남의 DM에 보내기', 'chat.postMessage', { channel: NOT_MINE.dm, text: 'x' }, 'naru_relay_channel_not_allowed'],
    ['남의 DM 읽기', 'conversations.history', { channel: NOT_MINE.dm }, 'naru_relay_channel_not_allowed'],
    ['남의 메시지 고치기', 'chat.update', { channel: NOT_MINE.channel, ts: '1.1', text: 'x' }, 'naru_relay_channel_not_allowed'],
    ['남과 DM 열기', 'conversations.open', { users: NOT_MINE.user }, 'naru_relay_channel_not_allowed'],
    ['남의 사용자 정보', 'users.info', { user: NOT_MINE.user }, 'naru_relay_user_not_allowed'],
    ['큰 파일 올리기 (20MB)', 'files.getUploadURLExternal', { filename: 'a.png', length: 20 * 1024 * 1024 }, 'naru_relay_file_too_large'],
  ];
  if (own) denied.push(['파일을 다른 채널에도 공유', 'files.completeUploadExternal', { channel_id: own, channels: NOT_MINE.channel, files: [{ id: 'F0NOTMINE01' }] }, 'naru_relay_channel_not_allowed']);
  for (const [label, method, body, want] of denied) out.push(judgeDenied(label, await api(f, base, method, tokens.bot, body), want));

  // 5. 파일 통로: 모르는 id 는 없음
  const fake = randomBytes(24).toString('base64url');
  const dl = await f(`${base}/files/${fake}`, { headers: { Authorization: `Bearer ${tokens.bot}` } });
  out.push(dl.status === 404 ? { level: 'ok', label: '모르는 파일 내려받기', detail: '404' } : { level: 'fail', label: '모르는 파일 내려받기', detail: `HTTP ${dl.status}` });
  const up = await f(`${base}/upload/${fake}`, { method: 'POST', headers: { Authorization: `Bearer ${tokens.bot}`, 'Content-Type': 'application/octet-stream' }, body: 'x' });
  out.push(up.status === 404 ? { level: 'ok', label: '모르는 업로드 주소', detail: '404' } : { level: 'fail', label: '모르는 업로드 주소', detail: `HTTP ${up.status}` });
  return out;
}

export function auditSummary(checks: AuditCheck[]): string {
  const mark: Record<Level, string> = { ok: '✅', warn: '⚠️ ', fail: '❌', info: 'ℹ️ ' };
  const lines = checks.map((c) => `${mark[c.level]} ${c.label.padEnd(16)} ${c.detail}`);
  const fails = checks.filter((c) => c.level === 'fail').length;
  const warns = checks.filter((c) => c.level === 'warn').length;
  lines.push('', fails ? `❌ ${fails}개 실패 — 그 줄을 보여 주세요` : warns ? `⚠️  실패 없음, 확인할 것 ${warns}개` : '✅ 모두 막힘 (중계 점검 통과)');
  return lines.join('\n');
}
