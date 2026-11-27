// naru.ts relay — 공용 봇 중계 서버에 이 PC 연결 (로드맵 3단계 R3-2, docs/relay.md)
//
// node scripts/naru.ts relay pair <연결 코드> [--url https://<중계>] [--name <PC 이름>]
//   공용 봇 DM에 `연결`을 보내 받은 코드로 등록 → PC 토큰을 ~/.naru/relay.env(600)에만 쓴다 (출력하지 않음)
//   → 사람이 ~/nanoclaw/.env 끝에 붙이고 지운 뒤 나노클로 재시작 (관리 명령은 나노클로 .env를 열지 않는다)
// node scripts/naru.ts relay status
//   중계 /healthz, slack.ts 패치, relay.env 남아 있는지, 공용 봇 DM 대화방(instance slack-relay)이 나루에 strict·known으로 연결됐는지.
//   연결이 안 됐으면 기본 DM 연결과 같은 설정으로 만드는 ncl 명령을 보여 준다 (접근 설정은 사람이 직접)
// node scripts/naru.ts relay notify [personal|shared] [--dry-run] [--yes] [--no-snapshot]
//   나루가 먼저 보내는 알림(브리핑·충돌 알림·10분 전·오류)을 받을 봇을 고른다 (R3-5, notify-via.ts)
// node scripts/naru.ts relay test-pc <코드> [--name …]   시험용 PC (나루 없이 정해진 문구로만 대답, R3-4, relay-test-pc.ts)
// node scripts/naru.ts relay audit      공용 봇 중계 보안 점검 (막혀야 하는 요청을 보내 봄, R3-6, relay-audit.ts)
// node scripts/naru.ts relay unpair
//   해제 순서를 보여 준다 (공용 봇 DM에 `연결 해제` → 나노클로 .env의 *_RELAY 줄 지우기 → 재시작)

import { existsSync } from 'node:fs';
import { readFile, rename, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadBriefingConfig } from '../briefing.ts';
import { type Check, type Runner, defaultRun, parseNcl, summarize } from './doctor.ts';
import { KEYS, type Profile, readProfileSync, validateProfile } from './profile.ts';
import { UsageError } from './service.ts';

export const RELAY_INSTANCE = 'slack-relay';
export const PATCH_FILE = 'scripts/naru/nanoclaw-patches/slack-instance-api-url.patch';
/** 패치가 들어갔는지 보는 줄 (slack.ts) */
export const PATCH_MARKER = 'apiUrl: `SLACK_API_URL${suffix}`';

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
export const relayEnvFile = () => path.join(os.homedir(), '.naru', 'relay.env');
const profileFile = () => path.join(os.homedir(), '.naru', 'profile.json');
/** naru-exec 가 충돌 알림마다 읽는 파일 (naru-exec/src/notify.ts defaultRouteFile 과 같은 곳) */
export const notifyRouteFile = () => path.join(os.homedir(), '.naru', 'notify-route.json');

/** 공용 봇으로 알림을 보낼 때 naru-exec 에 줄 내용. senderId 는 공용 봇 워크스페이스의 내 ID */
export function notifyRouteFor(p: Profile): { via: 'shared'; instance: string; platformId: string; senderId?: string } {
  if (!p.relayDmPlatformId) throw new UsageError('profile 에 relayDmPlatformId 가 없습니다 — relay pair 먼저');
  const senderId = p.relayUserId ?? p.slackOwnerId;
  return { via: 'shared', instance: RELAY_INSTANCE, platformId: p.relayDmPlatformId, ...(senderId ? { senderId } : {}) };
}

/** 알림 받을 봇 설정이 profile·경로 파일·destination 과 맞는지 */
export function judgeNotifyVia(p: Profile, routeText: string | undefined): Check {
  const label = '알림 받을 봇';
  const fix = (v: string) => `node scripts/naru.ts relay notify ${v}`;
  if (p.notifyVia !== 'shared') {
    if (routeText !== undefined) return { level: 'warn', label, detail: `개인봇(personal)인데 ${notifyRouteFile()} 가 남아 있어 충돌 알림이 공용 봇으로 감`, hint: fix('personal') };
    return { level: 'ok', label, detail: '개인봇 (personal, 기본)' };
  }
  let route: { platformId?: string; instance?: string } | undefined;
  try { route = routeText === undefined ? undefined : JSON.parse(routeText); } catch { route = undefined; }
  if (!route) return { level: 'fail', label, detail: `공용 봇(shared)인데 ${notifyRouteFile()} 가 없거나 깨짐 — 충돌 알림이 개인봇으로 감`, hint: fix('shared') };
  if (route.platformId !== p.relayDmPlatformId || route.instance !== RELAY_INSTANCE) return { level: 'fail', label, detail: `충돌 알림 대상(${route.platformId ?? '-'})이 공용 봇 DM(${p.relayDmPlatformId ?? '-'})과 다름`, hint: fix('shared') };
  if (!p.relayDestination) return { level: 'fail', label, detail: '공용 봇(shared)인데 relayDestination 이 없음 — 브리핑이 개인봇으로 감', hint: fix('shared') };
  return { level: 'ok', label, detail: `공용 봇 (shared): 브리핑 ${p.relayDestination}, 충돌 알림 ${route.platformId}, n8n 알림 중계` };
}

// ---------- 순수 함수 (시험 대상) ----------

/** PC 이름: --name, 없으면 호스트 이름을 중계 형식([A-Za-z0-9._-], 40자)으로 */
export function pcNameFrom(name: string | undefined, hostname: string): string {
  const raw = name ?? hostname.replace(/\.local$/i, '');
  const s = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(s)) throw new UsageError('PC 이름을 정할 수 없습니다 — --name <영문·숫자·.-_>');
  return s;
}

export interface PairResponse {
  ok: boolean;
  userId: string;
  dmChannelId: string;
  teamId?: string;
  apiUrl: string;
  botToken: string;
  appToken: string;
}

/** 중계 응답을 믿기 전에 모양을 본다 (토큰을 그대로 .env 형식으로 쓰므로) */
export function validatePairResponse(raw: unknown, relayUrl: string): PairResponse {
  const r = (raw ?? {}) as Record<string, unknown>;
  const bad = (what: string) => new UsageError(`중계 응답이 이상합니다 (${what}) — 중계 주소를 확인하세요`);
  if (r.ok !== true) throw bad('ok 아님');
  if (typeof r.userId !== 'string' || !/^[UW][A-Z0-9]{5,20}$/.test(r.userId)) throw bad('userId');
  if (typeof r.dmChannelId !== 'string' || !/^D[A-Z0-9]{5,20}$/.test(r.dmChannelId)) throw bad('dmChannelId');
  if (typeof r.botToken !== 'string' || !/^xoxb-naru-[A-Za-z0-9-]{20,80}$/.test(r.botToken)) throw bad('botToken');
  if (typeof r.appToken !== 'string' || !/^xapp-naru-[A-Za-z0-9-]{20,80}$/.test(r.appToken)) throw bad('appToken');
  if (typeof r.apiUrl !== 'string' || r.apiUrl !== `${relayUrl}/api/`) throw bad('apiUrl 이 중계 주소와 다름');
  return { ok: true, userId: r.userId, dmChannelId: r.dmChannelId, teamId: typeof r.teamId === 'string' ? r.teamId : undefined, apiUrl: r.apiUrl, botToken: r.botToken, appToken: r.appToken };
}

/** ~/nanoclaw/.env 에 붙일 줄. 나노클로 .env 는 같은 키가 여러 번이면 뒤의 것을 쓴다 → 다시 연결해도 덧붙이면 됨 */
export function relayEnvText(r: PairResponse, pcName: string, now: Date): string {
  return [
    `# 나루 공용 봇 (${now.toISOString()} relay pair, PC ${pcName}). ~/nanoclaw/.env 끝에 붙인 뒤 이 파일은 지운다`,
    'SLACK_INSTANCES=relay',
    `SLACK_API_URL_RELAY=${r.apiUrl}`,
    `SLACK_BOT_TOKEN_RELAY=${r.botToken}`,
    `SLACK_APP_TOKEN_RELAY=${r.appToken}`,
    '',
  ].join('\n');
}

export function normalizeRelayUrl(v: string): string {
  let u: URL;
  try { u = new URL(v); } catch { throw new UsageError(`중계 주소 형식이 아님: ${v}`); }
  const local = u.protocol === 'http:' && u.hostname === '127.0.0.1'; // 시험용만
  if (u.protocol !== 'https:' && !local) throw new UsageError('중계 주소는 https:// 여야 합니다');
  if (u.pathname !== '/' || u.search || u.hash || u.username) throw new UsageError('중계 주소는 https://호스트 까지만 (경로 없이)');
  return u.origin;
}

export interface NclMgRow { id: string; channel_type?: string; platform_id?: string; instance?: string; unknown_sender_policy?: string; denied_at?: string | null }
export interface NclWiringRow {
  id?: string; messaging_group_id?: string; agent_group_id?: string;
  engage_mode?: string | null; engage_pattern?: string | null; sender_scope?: string | null;
  ignored_message_policy?: string | null; session_mode?: string | null; threads?: number | boolean | null;
}

/** 공용 봇 DM 대화방: instance slack-relay, 그 DM */
export function findRelayMg(mgs: NclMgRow[], dmPlatformId: string | undefined): NclMgRow | undefined {
  const relay = mgs.filter((m) => m.instance === RELAY_INSTANCE && !m.denied_at);
  return (dmPlatformId ? relay.find((m) => m.platform_id === dmPlatformId) : undefined) ?? (relay.length === 1 ? relay[0] : undefined);
}

/** 기본 인스턴스(PC별 앱) DM 중 나루에 연결된 것의 연결 설정 — 공용 봇 DM도 같게 만든다 */
export function baseDmWiring(mgs: NclMgRow[], wirings: NclWiringRow[], groupId: string): NclWiringRow | undefined {
  const base = mgs.filter((m) => (m.instance ?? m.channel_type) === 'slack' && /^slack:D/.test(m.platform_id ?? '') && !m.denied_at);
  return wirings.find((w) => w.agent_group_id === groupId && base.some((m) => m.id === w.messaging_group_id));
}

/** 공용 봇 DM을 나루에 연결하는 명령 (기본 DM 연결과 같은 설정, sender_scope 는 항상 known) */
export function wiringCommand(ncl: string, mgId: string, groupId: string, base: NclWiringRow | undefined): string {
  const args = ['wirings', 'create', '--messaging-group-id', mgId, '--agent-group-id', groupId, '--sender-scope', 'known'];
  if (base?.engage_mode) args.push('--engage-mode', base.engage_mode);
  if (base?.engage_pattern) args.push('--engage-pattern', `'${base.engage_pattern.replace(/'/g, `'\\''`)}'`);
  if (base?.ignored_message_policy) args.push('--ignored-message-policy', base.ignored_message_policy);
  if (base?.session_mode) args.push('--session-mode', base.session_mode);
  if (base?.threads !== undefined && base.threads !== null) args.push('--threads', base.threads === true || base.threads === 1 ? 'true' : 'false');
  return `${ncl} ${args.join(' ')}`;
}

export function judgePatch(slackTs: string | undefined): Check {
  const label = '공용 봇 패치';
  if (slackTs === undefined) return { level: 'fail', label, detail: 'src/channels/slack.ts 없음' };
  if (slackTs.includes(PATCH_MARKER)) return { level: 'ok', label, detail: 'slack.ts 인스턴스별 API 주소 있음' };
  return { level: 'fail', label, detail: 'slack.ts 에 인스턴스별 API 주소 패치가 없음 (나노클로 업데이트·/add-slack 재적용으로 덮였을 수 있음)', hint: `cd ~/nanoclaw && git apply ~/naru-ai/${PATCH_FILE} && pnpm run build (docs/relay.md R3-2)` };
}

export function judgeRelayMg(mg: NclMgRow | undefined, wirings: NclWiringRow[], groupId: string, ncl: string, base: NclWiringRow | undefined): Check[] {
  if (!mg) {
    return [{ level: 'warn', label: '공용 봇 DM', detail: '대화방 없음 (instance slack-relay)', hint: '나노클로 재시작 뒤 공용 봇 DM에 아무 말이나 한 번 보내면 생긴다' }];
  }
  const out: Check[] = [];
  out.push(mg.unknown_sender_policy === 'strict'
    ? { level: 'ok', label: '공용 봇 DM', detail: `${mg.platform_id} (${mg.id}), strict` }
    : { level: 'fail', label: '공용 봇 DM', detail: `${mg.platform_id} (${mg.id}), unknown_sender_policy ${mg.unknown_sender_policy}`, hint: `${ncl} messaging-groups update --id ${mg.id} --unknown-sender-policy strict` });
  const w = wirings.find((x) => x.messaging_group_id === mg.id && x.agent_group_id === groupId);
  if (!w) out.push({ level: 'fail', label: '공용 봇 연결', detail: '나루 그룹에 연결 안 됨', hint: wiringCommand(ncl, mg.id, groupId, base) });
  else if (w.sender_scope !== 'known') out.push({ level: 'fail', label: '공용 봇 연결', detail: `sender_scope ${w.sender_scope}`, hint: `${ncl} wirings update --id ${w.id} --sender-scope known` });
  else out.push({ level: 'ok', label: '공용 봇 연결', detail: `나루 그룹, known${w.session_mode ? `, ${w.session_mode}` : ''}` });
  const others = wirings.filter((x) => x.messaging_group_id === mg.id && x.agent_group_id !== groupId);
  if (others.length) out.push({ level: 'warn', label: '공용 봇 연결', detail: `다른 그룹에도 연결됨 ${others.length}개`, hint: `${ncl} wirings list` });
  return out;
}

// ---------- 실행 ----------

async function saveProfileKeys(keys: Partial<Profile>) {
  const p = { ...readProfileSync(), ...validateProfile(keys) };
  const file = profileFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(p, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

async function getStatus(url: string, timeoutMs = 5000): Promise<{ status: number; body?: unknown; error?: string }> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    let body: unknown;
    try { body = await res.json(); } catch { body = undefined; }
    return { status: res.status, body };
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name;
    return { status: 0, error: cause };
  }
}

function tlsHint(code: string | undefined, prof: Profile): string | undefined {
  if (!code || !/CERT|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) return undefined;
  return prof.caCert && !process.env.NODE_EXTRA_CA_CERTS
    ? `회사 HTTPS 검사 인증서 문제 — NODE_EXTRA_CA_CERTS=${prof.caCert} node scripts/naru.ts relay …`
    : '인증서 오류 — 회사망이면 회사 인증서(NODE_EXTRA_CA_CERTS)를 확인';
}

export async function relayChecks(repoRoot: string, run: Runner = defaultRun): Promise<Check[]> {
  const prof = readProfileSync();
  const checks: Check[] = [];
  if (!prof.relayUrl) return [{ level: 'info', label: '공용 봇', detail: '사용 안 함 (profile relayUrl 없음)' }];
  const cfg = await loadBriefingConfig(repoRoot);
  const nanoclawDir = expandHome(cfg.nanoclawDir);
  const ncl = path.join(nanoclawDir, 'bin/ncl');

  const hz = await getStatus(`${prof.relayUrl}/healthz`);
  const slackOk = (hz.body as { slack?: boolean } | undefined)?.slack;
  checks.push(hz.status === 200
    ? { level: slackOk ? 'ok' : 'warn', label: '중계 서버', detail: `${prof.relayUrl} 응답, Slack 소켓 ${slackOk ? '연결됨' : '끊김'}` }
    : { level: 'fail', label: '중계 서버', detail: `${prof.relayUrl} ${hz.status ? `HTTP ${hz.status}` : `연결 안 됨 (${hz.error})`}`, hint: tlsHint(hz.error, prof) ?? 'VM·Caddy·naru-relay 서비스 확인 (docs/relay.md 배포)' });

  let slackTs: string | undefined;
  try { slackTs = await readFile(path.join(nanoclawDir, 'src/channels/slack.ts'), 'utf8'); } catch { slackTs = undefined; }
  checks.push(judgePatch(slackTs));

  if (existsSync(relayEnvFile())) {
    checks.push({ level: 'warn', label: '공용 봇 토큰', detail: `${relayEnvFile()} 가 남아 있음`, hint: `{ echo; cat ${relayEnvFile()}; } >> ${path.join(nanoclawDir, '.env')} && rm ${relayEnvFile()} → 나노클로 재시작` });
  }

  if (existsSync(ncl)) {
    const mgs = (parseNcl((await run(ncl, ['messaging-groups', 'list', '--json'])).stdout)?.data ?? []) as NclMgRow[];
    const wirings = (parseNcl((await run(ncl, ['wirings', 'list', '--json'])).stdout)?.data ?? []) as NclWiringRow[];
    const mg = findRelayMg(Array.isArray(mgs) ? mgs : [], prof.relayDmPlatformId);
    const w = Array.isArray(wirings) ? wirings : [];
    checks.push(...judgeRelayMg(mg, w, cfg.agentGroupId, ncl, baseDmWiring(Array.isArray(mgs) ? mgs : [], w, cfg.agentGroupId)));
  } else {
    checks.push({ level: 'fail', label: '공용 봇 DM', detail: `${ncl} 없음` });
  }
  let route: string | undefined;
  try { route = await readFile(notifyRouteFile(), 'utf8'); } catch { route = undefined; }
  checks.push(judgeNotifyVia(prof, route));
  return checks;
}

export const isPairCode = (code: string) => /^[A-Za-z0-9]{4}-?[A-Za-z0-9]{4}$/.test(code);

/** 중계 /pair 에 코드를 내고 PC 토큰을 받는다 (토큰은 돌려주기만 함 — 쓰는 곳이 파일·n8n 에 넣는다) */
export async function requestPair(relayUrl: string, code: string, pcName: string, prof: Profile): Promise<PairResponse> {
  let res: Response;
  try {
    res = await fetch(`${relayUrl}/pair`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, pcName }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause?.code ?? (e as Error).name;
    throw new UsageError(`중계 서버에 닿지 않음 (${c}) — ${tlsHint(c, prof) ?? `${relayUrl}/healthz 확인`}`);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (res.status === 400 && body.error === 'invalid_code') throw new UsageError('코드가 틀렸거나 지났습니다 (10분, 한 번만). 공용 봇 DM에 `연결`을 다시 보내 새 코드를 받으세요');
  if (res.status === 429) throw new UsageError('틀린 시도가 많아 잠시 막혔습니다 (10분 뒤 다시)');
  if (res.status !== 200) throw new UsageError(`중계가 거절함: HTTP ${res.status} ${String(body.error ?? '')}`);
  return validatePairResponse(body, relayUrl);
}

async function pair(repoRoot: string, args: string[]) {
  let code: string | undefined;
  let url: string | undefined;
  let name: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--url') url = args[++i];
    else if (a === '--name') name = args[++i];
    else if (!a.startsWith('--') && !code) code = a;
    else throw new UsageError(`알 수 없는 인자: ${a}`);
  }
  if (!code || !isPairCode(code)) throw new UsageError('사용법: node scripts/naru.ts relay pair <연결 코드 XXXX-XXXX> [--url https://<중계>] [--name <PC 이름>]');
  const prof = readProfileSync();
  const relayUrl = normalizeRelayUrl(url ?? prof.relayUrl ?? '');
  const pcName = pcNameFrom(name, os.hostname());
  const r = await requestPair(relayUrl, code, pcName, prof);

  const file = relayEnvFile();
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(file, relayEnvText(r, pcName, new Date()), { mode: 0o600 });
  await saveProfileKeys({ relayUrl, relayDmPlatformId: `slack:${r.dmChannelId}`, relayUserId: r.userId });

  const cfg = await loadBriefingConfig(repoRoot);
  const nanoclawDir = expandHome(cfg.nanoclawDir);
  console.log([
    `✅ 연결됨: Slack 사용자 ${r.userId}, 공용 봇 DM ${r.dmChannelId}, PC ${pcName}`,
    `   PC 토큰은 ${file} (권한 600)에만 썼습니다 (화면에 출력하지 않음)`,
    `   profile: relayUrl = ${relayUrl}, relayDmPlatformId = slack:${r.dmChannelId}`,
    '',
    '다음 (docs/relay.md R3-3):',
    `  1. 나노클로 .env 에 붙이고 지우기:  { echo; cat ${file}; } >> ${path.join(nanoclawDir, '.env')} && rm ${file}`,
    '  2. 나노클로 재시작:  launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk \'/com\\.nanoclaw/{print $3; exit}\')',
    '  3. 공용 봇 DM에 아무 말이나 한 번 → 대화방이 생김 (아직 대답 없음이 정상)',
    '  4. node scripts/naru.ts relay status  → 나오는 명령으로 strict·나루 연결',
  ].join('\n'));
}

export async function relayMain(repoRoot: string, args: string[], run: Runner = defaultRun) {
  const [sub, ...rest] = args;
  if (sub === 'pair') return pair(repoRoot, rest);
  if (sub === 'status') {
    const s = summarize(await relayChecks(repoRoot, run));
    console.log(s.text);
    if (s.failed) process.exitCode = 1;
    return;
  }
  if (sub === 'test-pc') {
    const { testPcMain } = await import('./relay-test-pc.ts');
    let url = readProfileSync().relayUrl;
    let name = 'test-pc';
    let code: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i]!;
      if (a === '--url') url = rest[++i];
      else if (a === '--name') name = rest[++i] ?? '';
      else if (!a.startsWith('--') && !code) code = a;
      else throw new UsageError(`알 수 없는 인자: ${a}`);
    }
    if (!code) throw new UsageError('사용법: node scripts/naru.ts relay test-pc <연결 코드> [--url https://…] [--name test-pc]');
    if (!url) throw new UsageError('중계 주소가 없습니다 — --url https://… 또는 profile relayUrl');
    return testPcMain(normalizeRelayUrl(url), code, name);
  }
  if (sub === 'audit') {
    const { auditRelay, auditSummary, relayTokensFromEnv } = await import('./relay-audit.ts');
    const prof = readProfileSync();
    if (!prof.relayUrl) throw new UsageError('profile 에 relayUrl 이 없습니다 — node scripts/naru.ts profile set relayUrl https://…');
    const cfg = await loadBriefingConfig(repoRoot);
    let envText = '';
    try { envText = await readFile(path.join(expandHome(cfg.nanoclawDir), '.env'), 'utf8'); } catch { envText = ''; }
    const tokens = relayTokensFromEnv(envText);
    envText = '';
    console.log(`공용 봇 중계 점검: ${prof.relayUrl} (막혀야 하는 요청만 보냄, 토큰은 출력하지 않음)\n`);
    const checks = await auditRelay(prof.relayUrl, tokens, { ownDm: prof.relayDmPlatformId?.replace(/^slack:/, '') });
    console.log(auditSummary(checks));
    if (checks.some((c) => c.level === 'fail')) process.exitCode = 1;
    return;
  }
  if (sub === 'notify') {
    const { notifyMain } = await import('./notify-via.ts');
    return notifyMain(repoRoot, rest, run);
  }
  if (sub === 'unpair') {
    const cfg = await loadBriefingConfig(repoRoot);
    const env = path.join(expandHome(cfg.nanoclawDir), '.env');
    console.log([
      '공용 봇 연결 해제 순서 (관리 명령은 나노클로 .env를 열지 않으므로 직접):',
      '  0. 알림 받을 봇이 공용 봇이면 먼저 되돌리기:  node scripts/naru.ts relay notify personal',
      '  1. 공용 봇 DM에 `연결 해제` → 중계가 이 PC 토큰을 폐기',
      `  2. ${env} 에서 SLACK_INSTANCES=relay 와 *_RELAY 줄 지우기 (에디터로)`,
      '  3. 나노클로 재시작 → PC별 앱(기본 Slack)만 남음',
      '  4. node scripts/naru.ts profile unset relayUrl && node scripts/naru.ts profile unset relayDmPlatformId',
    ].join('\n'));
    return;
  }
  throw new UsageError('사용법: node scripts/naru.ts relay pair <코드> [--url https://…] [--name <PC>] | relay status | relay unpair');
}

// profile 키 설명이 relay 키를 알고 있는지 (시험에서 확인)
export const RELAY_PROFILE_KEYS = ['relayUrl', 'relayDmPlatformId'] as const satisfies readonly (keyof typeof KEYS)[];
