// n8n 을 브라우저 없이 준비하기 (naru.ts install, 동료 설치 — docs/setup.md "동료 설치")
//
// n8n 2.47.3 소스로 확인한 것 (11/27):
// - POST /rest/owner/setup   로그인 없이 열림, 몸통 { email, firstName, lastName, password } → 소유자 + 로그인 쿠키(n8n-auth)
// - POST /rest/login         { emailOrLdapLoginId, password } → 쿠키
// - 쿠키에는 browser-id 해시가 들어가므로 요청마다 같은 browser-id 머리말을 보낸다 (server.js: req.headers['browser-id'])
// - GET  /rest/projects/personal                → 내 개인 프로젝트
// - GET/POST /rest/projects/:id/data-tables     { name, columns: [{ name, type: 'string' }] }
// - n8n import:credentials --input=<파일>: data 가 객체(평문)면 n8n 이 암호화해서 넣는다. id 가 같으면 덮어씀
// 비밀값(비밀번호·토큰)은 출력하지 않는다. 컨테이너 안 임시 파일은 600 으로 만들고 바로 지운다.

import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { type Runner } from './doctor.ts';
import { UsageError } from './service.ts';

export const N8N_URL = 'http://127.0.0.1:5678';
const BROWSER_ID = 'naru-install';
const N8N = 'naru-n8n';

// ---------- 순수 함수 (시험 대상) ----------

/** n8n 비밀번호 규칙 (8~64자, 숫자·대문자 하나 이상) — 서버보다 먼저 알려 주려고 */
export function passwordProblem(p: string): string | undefined {
  if (p.length < 8 || p.length > 64) return '8~64자';
  if (!/\d/.test(p)) return '숫자가 하나 이상 있어야 함';
  if (!/[A-Z]/.test(p)) return '대문자가 하나 이상 있어야 함';
  return undefined;
}

export function emailProblem(e: string): string | undefined {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? undefined : '이메일 형식이 아님';
}

/** Set-Cookie 들에서 n8n-auth 만 */
export function authCookie(setCookies: string[]): string | undefined {
  for (const c of setCookies) {
    const m = c.match(/^\s*(n8n-auth=[^;]+)/);
    if (m) return m[1];
  }
  return undefined;
}

export interface CredentialInput { id: string; name: string; type: string; data: Record<string, string> }

/** import:credentials 에 넣을 JSON (data 는 평문 객체 → n8n 이 암호화) */
export function credentialFile(list: CredentialInput[]): string {
  for (const c of list) {
    if (!/^[A-Za-z0-9]{16}$/.test(c.id)) throw new Error(`자격 증명 id 형식(16자 영문·숫자): ${c.name}`);
    for (const [k, v] of Object.entries(c.data)) if (typeof v !== 'string' || !v) throw new Error(`자격 증명 ${c.name}.${k} 값이 비어 있음`);
  }
  return JSON.stringify(list.map((c) => ({ id: c.id, name: c.name, type: c.type, data: c.data })));
}

/** 이 저장소가 쓰는 자격 증명 (워크플로가 이름·종류로 다시 연결하므로 이름을 그대로). id 는 고정 → 다시 넣으면 덮어씀 */
export const CREDENTIAL_IDS = {
  'naru-exec-bearer': 'naruExecBearer01',
  'naru-mcp-bearer': 'naruMcpBearer001',
  'naru-slack-bot': 'naruSlackBot0001',
  'naru-relay-bot': 'naruRelayBot0001', // profile.ts toRelayNotifySlack 이 노드에 넣는 id 와 같다
  'Google Calendar account': 'naruGoogleCal001',
} as const;

export function bearer(name: 'naru-exec-bearer' | 'naru-mcp-bearer' | 'naru-relay-bot', token: string): CredentialInput {
  return { id: CREDENTIAL_IDS[name], name, type: 'httpBearerAuth', data: { token } };
}

export function slackBot(token: string): CredentialInput {
  return { id: CREDENTIAL_IDS['naru-slack-bot'], name: 'naru-slack-bot', type: 'slackApi', data: { accessToken: token } };
}

/** 구글은 클라이언트 ID·비밀번호만 넣고, 사람이 n8n 화면에서 Sign in with Google 을 한 번 누른다 */
export function googleCalendar(clientId: string, clientSecret: string): CredentialInput {
  return { id: CREDENTIAL_IDS['Google Calendar account'], name: 'Google Calendar account', type: 'googleCalendarOAuth2Api', data: { clientId, clientSecret } };
}

export function clientIdProblem(v: string): string | undefined {
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(v) ? undefined : '…-….apps.googleusercontent.com 형식이 아님';
}

// ---------- REST ----------

export interface Session { cookie: string }

async function call(method: string, pathname: string, body?: unknown, session?: Session): Promise<{ status: number; json: unknown; setCookies: string[] }> {
  const headers: Record<string, string> = { 'browser-id': BROWSER_ID };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (session) headers.Cookie = session.cookie;
  let res: Response;
  try {
    res = await fetch(`${N8N_URL}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
  } catch (e) {
    throw new UsageError(`n8n(${N8N_URL})에 닿지 않음: ${(e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message}`);
  }
  let json: unknown;
  try { json = await res.json(); } catch { json = undefined; }
  return { status: res.status, json, setCookies: res.headers.getSetCookie?.() ?? [] };
}

const errText = (j: unknown) => String((j as { message?: string } | undefined)?.message ?? '').slice(0, 200);

/** 소유자가 아직 없는지 (/rest/settings 의 showSetupOnFirstLoad) */
export async function ownerMissing(): Promise<boolean | undefined> {
  const r = await call('GET', '/rest/settings');
  const v = (r.json as { data?: { userManagement?: { showSetupOnFirstLoad?: boolean } } } | undefined)?.data?.userManagement?.showSetupOnFirstLoad;
  return typeof v === 'boolean' ? v : undefined;
}

export async function setupOwner(o: { email: string; firstName: string; lastName: string; password: string }): Promise<Session> {
  const r = await call('POST', '/rest/owner/setup', o);
  if (r.status !== 200) throw new UsageError(`n8n 소유자 만들기 실패 (HTTP ${r.status}) ${errText(r.json)}`);
  const cookie = authCookie(r.setCookies);
  if (!cookie) throw new UsageError('n8n 소유자는 만들었지만 로그인 쿠키가 없음 — 다시 실행하면 로그인으로 이어감');
  return { cookie };
}

export async function login(email: string, password: string): Promise<Session> {
  const r = await call('POST', '/rest/login', { emailOrLdapLoginId: email, password });
  if (r.status !== 200) throw new UsageError(`n8n 로그인 실패 (HTTP ${r.status}) — 이메일·비밀번호 확인 ${errText(r.json)}`);
  const cookie = authCookie(r.setCookies);
  if (!cookie) throw new UsageError('n8n 로그인 응답에 쿠키가 없음');
  return { cookie };
}

/** 데이터 테이블이 없으면 만든다. 만들었으면 true */
export async function ensureDataTable(s: Session, name: string, columns: string[]): Promise<boolean> {
  const p = await call('GET', '/rest/projects/personal', undefined, s);
  const projectId = (p.json as { data?: { id?: string } } | undefined)?.data?.id;
  if (p.status !== 200 || !projectId) throw new UsageError(`n8n 개인 프로젝트를 못 찾음 (HTTP ${p.status})`);
  const list = await call('GET', `/rest/projects/${projectId}/data-tables`, undefined, s);
  const d = (list.json as { data?: unknown } | undefined)?.data;
  const rows = (Array.isArray(d) ? d : (d as { data?: unknown[] } | undefined)?.data ?? []) as { name?: string }[];
  if (rows.some((t) => t.name === name)) return false;
  const r = await call('POST', `/rest/projects/${projectId}/data-tables`, { name, columns: columns.map((c) => ({ name: c, type: 'string' })) }, s);
  if (r.status !== 200 && r.status !== 201) {
    if (/already exists|exists/i.test(errText(r.json))) return false;
    throw new UsageError(`데이터 테이블 ${name} 만들기 실패 (HTTP ${r.status}) ${errText(r.json)}`);
  }
  return true;
}

// ---------- 자격 증명 (CLI) ----------

/** 표준 입력으로 컨테이너 안 파일을 만든다 (값이 명령줄·화면에 안 나오게) */
function pipeInto(container: string, file: string, text: string): Promise<number> {
  return new Promise((resolve) => {
    const p = spawn('docker', ['exec', '-i', container, 'sh', '-c', `umask 077 && cat > ${file}`], { stdio: ['pipe', 'ignore', 'ignore'] });
    p.on('exit', (code) => resolve(code ?? 1));
    p.on('error', () => resolve(127));
    p.stdin.end(text);
  });
}

export type Piper = (container: string, file: string, text: string) => Promise<number>;

export async function importCredentials(run: Runner, list: CredentialInput[], pipe: Piper = pipeInto): Promise<void> {
  const file = `/tmp/naru-cred-${randomBytes(6).toString('hex')}.json`;
  const text = credentialFile(list);
  try {
    if ((await pipe(N8N, file, text)) !== 0) throw new UsageError('n8n 컨테이너에 임시 파일을 못 만듦 (docker exec)');
    const r = await run('docker', ['exec', N8N, 'n8n', 'import:credentials', `--input=${file}`], { timeoutMs: 180_000 });
    if (r.code !== 0) throw new UsageError(`n8n import:credentials 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 200) ?? ''}`);
  } finally {
    await run('docker', ['exec', N8N, 'rm', '-f', file]);
  }
}
