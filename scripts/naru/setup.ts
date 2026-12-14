// naru.ts setup — 새 PC에 나루 설치 (로드맵 2-B S-2, docs/setup.md)
//
// node scripts/naru.ts setup [--yes]        단계를 차례로 확인하고, 처음 막힌 단계에서
//                                            자동 단계면 (yes 확인 뒤) 실행하고 다음으로, 사람 단계면 할 일을 보여 주고 멈춘다
// node scripts/naru.ts setup status          확인만 (아무것도 안 바꿈)
// node scripts/naru.ts setup done <단계>     사람 단계 중 기계로 확인할 수 없는 것을 끝냈다고 기록
//
// 원칙
// - 집 맥(시연 기준)에서는 쓰지 않는다: profile 에 name 이 없으면 멈춘다
// - 비밀값을 출력하지 않는다. .env 에는 자동으로 만든 무작위 값만 넣고, 사람이 넣는 키(Anthropic·Slack 토큰 등)는 마법사·n8n 화면에서 직접 넣는다
// - 멈춰도 다시 실행하면 이미 된 단계는 ✅로 지나간다 (상태는 기계 확인 + ~/.naru/setup-state.json)
// - 나노클로 설치 마법사(bash nanoclaw.sh)는 대신하지 않는다. 앞뒤를 자동으로 하고, 마법사가 만든 값을 읽어 profile 을 채운다

import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { spawn } from 'node:child_process';
import { type Runner, defaultRun, doctor, findNanoclawLabel, findNanoclawService, parseNcl, summarize, waitN8nHealthy } from './doctor.ts';
import { clipboardCmd, clipboardClearCmd, hostOs, hostPlatform, installHint, requireHost } from './platform.ts';
import { preflight } from './preflight.ts';
import { KEYS, RELAY_CREDENTIAL, type Profile, expectedProvider, profileFile, readProfileSync, renderNotifyConfig, renderWorkflow, validateProfile } from './profile.ts';
import { importAndPublish } from './rollback.ts';
import { setEnvLines } from './model.ts';
import { PROBE_URLS, applyCa, caGaps, caState, defaultPemPath, exportSystemPem, isInterception, probeNodeTls } from './corp-ca.ts';
import { DEFAULT_PORT, UsageError, execServiceLoaded, probe } from './service.ts';
import { applyNoticePatch } from './runner-patch.ts';
import { applyBuildCaPatch, stageBuildCa } from './build-ca.ts';
import { type IO, askValue, pause, withSpinner } from './prompt.ts';
import { type CredentialInput, type Session, bearer, clientIdProblem, emailProblem, ensureDataTable, googleCalendar, importCredentials, login, ownerMissing, passwordProblem, setupOwner, slackBot } from './n8n-api.ts';
import { MCP_URL, connectMcp, groupHasMcp } from './onecli.ts';
import { PATCH_MARKER, RELAY_INSTANCE, type NclWiringRow, findRelayMg, isPairCode, normalizeRelayUrl, notifyRouteFile, notifyRouteFor, pcNameFrom, relayEnvText, requestPair } from './relay.ts';

const N8N = 'naru-n8n';
const expandHome = (p: string, home = os.homedir()) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);
export const stateFile = () => path.join(os.homedir(), '.naru', 'setup-state.json');

export const REQUIRED_CREDENTIALS = [
  { name: 'Google Calendar account', type: 'googleCalendarOAuth2Api', how: 'Google Calendar OAuth2 API — 집 맥과 같은 Google Cloud OAuth 클라이언트 ID·비밀번호, Sign in with Google (나루 데모 2가 있는 개인 계정)' },
  { name: 'naru-slack-bot', type: 'slackApi', how: 'Slack API — 이 PC 나루 앱의 Bot User OAuth Token (xoxb-…)' },
  { name: 'naru-exec-bearer', type: 'httpBearerAuth', how: 'Bearer Auth — naru-exec/.env 의 NARU_EXEC_TOKEN 값' },
  { name: 'naru-mcp-bearer', type: 'httpBearerAuth', how: 'Bearer Auth — .env 의 N8N_MCP_TOKEN 값' },
] as const;

export interface CredSpec { name: string; type: string; how: string }

/** 이 PC 가 써야 하는 n8n 자격 증명. 공용 봇만(shared)이면 Slack 앱 토큰 대신 공용 봇 PC 토큰(naru-relay-bot) */
export function requiredCredentials(p: Pick<Profile, 'slackMode'>): CredSpec[] {
  const base = REQUIRED_CREDENTIALS.map((c) => ({ ...c })) as CredSpec[];
  if (p.slackMode !== 'shared') return base;
  return [...base.filter((c) => c.name !== 'naru-slack-bot'), { ...RELAY_CREDENTIAL, how: 'Bearer Auth — 공용 봇 PC 토큰 (relay pair 가 자동으로 넣음)' }];
}

/** install 기본값 (config/install.json) */
export interface InstallConfig { relayUrl: string; sharedBotName: string; nanoclaw: { repo: string; sharedRef: string }; geminiModel: string; googleOAuthProject: string }

export const SEED_MEETINGS_ID = 'ydEu8meWSsz0DgCY'; // n8n/workflows/seed-meetings.json (수동 실행 전용, 시험이 확인)
/** 나노클로 마법사에서 건너뛸 단계 (공용 봇만): Slack 은 slack.com 에 직접 토큰 검사(auth.test)를 해서 중계 토큰이 안 되고, 시험용 터미널 에이전트는 만들지 않는다 */
export const INSPECTED_BUILD_MESSAGE = [
  '지금 네트워크가 회사 HTTPS 검사 망(보통 회사 유선랜)인데, 나노클로 에이전트 이미지 빌드에 회사 인증서를 넣지 못했어요.',
  '  (빌드 중에 bun·pnpm·npm 을 인터넷에서 받는데, 회사 인증서가 없으면 "Couldn\'t build the sandbox" 로 끝나요. 위 ⚠️ 줄 참고)',
  '  → 유선 케이블(또는 USB-C 랜 어댑터)을 빼고 회사 Wi-Fi 에 연결한 뒤, 같은 명령을 다시: node scripts/naru.ts install',
  '  → 회사 인증서는 ~/.naru/corp-ca.pem 에 넣어 뒀어요. 설치가 끝나면 유선으로 돌아가도 돼요 (Gemini 는 유선에서도 됨, Claude 는 Wi-Fi 에서만)',
  '  → Wi-Fi 도 HTTPS 검사 망이면 IT 에 문의해 주세요 (억지로 진행: NARU_ALLOW_INSPECTED_BUILD=1 node scripts/naru.ts install)',
].join('\n');

export const WIZARD_SKIP_SHARED = 'channel,slack-reminder,cli-agent,first-chat';

export const isShared = (p: Pick<Profile, 'slackMode'>) => p.slackMode === 'shared';

// ---------- 순수 함수 (시험 대상) ----------

/** .env 텍스트 → 키 목록과 비었는지 (값은 밖으로 내보내지 않는다) */
export function envKeys(text: string): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (m) out.set(m[1]!, m[2]!.trim().replace(/^['"]|['"]$/g, '') !== '');
  }
  return out;
}

/** 비밀이 아닌 키 하나의 값만 읽는다 (설정 경로 비교용) */
export function envValue(text: string, key: string): string | undefined {
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (m && m[1] === key) return m[2]!.trim().replace(/^['"]|['"]$/g, '');
  }
  return undefined;
}

export const DEMO_REPOS = '../config/repos.demo.json';

/** 빈 키만 채운다. 이미 값이 있으면 그대로 둔다 */
export function fillEnv(text: string, fill: Record<string, string>): { text: string; filled: string[] } {
  const filled: string[] = [];
  const seen = new Set<string>();
  const lines = text.split('\n').map((line) => {
    const m = line.match(/^(\s*)([A-Z0-9_]+)(\s*=\s*)(.*)$/);
    if (!m) return line;
    seen.add(m[2]!);
    if (m[2]! in fill && m[4]!.trim().replace(/^['"]|['"]$/g, '') === '') { filled.push(m[2]!); return `${m[1]}${m[2]}=${fill[m[2]!]}`; }
    return line;
  });
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const [k, v] of Object.entries(fill)) if (!seen.has(k)) { lines.push(`${k}=${v}`); filled.push(k); }
  return { text: lines.join('\n').replace(/\n*$/, '\n'), filled };
}

export function credentialGaps(exported: unknown, required: readonly { name: string; type: string }[] = REQUIRED_CREDENTIALS): { missing: string[]; dup: string[] } {
  const list = (Array.isArray(exported) ? exported : []) as { name?: string; type?: string }[];
  const missing: string[] = [];
  const dup: string[] = [];
  for (const c of required) {
    const n = list.filter((x) => x.name === c.name && x.type === c.type).length;
    if (n === 0) missing.push(c.name);
    if (n > 1) dup.push(c.name); // n8n 은 이름이 하나뿐일 때만 이름으로 다시 연결한다
  }
  return { missing, dup };
}

export function idsFromList(out: string): string[] {
  return out.split('\n').map((l) => l.trim()).filter((l) => /^[A-Za-z0-9]{10,40}$/.test(l));
}

export interface NclGroup { id: string; name?: string; folder?: string }
export interface NclMg { id: string; channel_type?: string; platform_id?: string; instance?: string; is_group?: number | boolean; unknown_sender_policy?: string; denied_at?: string | null }
export interface NclDest { agent_group_id?: string; local_name?: string; target_type?: string; target_id?: string }

/** 나루 DM 후보: 기본 Slack 앱(PC별 앱, instance slack)의 DM(slack:D…), 거절 안 됨, 1:1. 공용 봇(instance slack-relay) DM은 빼고 relay status 가 따로 본다 */
export function dmCandidates(mgs: NclMg[]): NclMg[] {
  return mgs.filter((m) => m.channel_type === 'slack' && (m.instance ?? 'slack') === 'slack' && /^slack:D/.test(m.platform_id ?? '') && !m.denied_at && !m.is_group);
}

/** 나루 그룹 후보: folder naru 가 있으면 그것, 없으면 이름이 나루인 것 (시험용 ping_test 등은 제외) */
export function naruGroupCandidates(rows: NclGroup[]): NclGroup[] {
  const byFolder = rows.filter((g) => g.folder === 'naru');
  if (byFolder.length) return byFolder;
  return rows.filter((g) => (g.name ?? '').trim() === '나루' && g.folder !== 'ping_test');
}

export interface NclWiring { id?: string; messaging_group_id?: string; agent_group_id?: string }

/** 나루 그룹(agentGroupId)에 wiring 으로 연결된 DM 만 */
export function pickNaruDm(mgs: NclMg[], wirings: NclWiring[], groupId: string): NclMg[] {
  return mgs.filter((m) => wirings.some((w) => w.messaging_group_id === m.id && w.agent_group_id === groupId));
}

export function destinationFor(dests: NclDest[], groupId: string, mgId: string): string | undefined {
  return dests.find((d) => d.agent_group_id === groupId && d.target_type === 'channel' && d.target_id === mgId)?.local_name;
}

/** versions.json 의 tag(v…-N-g<hash>) → 커밋 */
export function commitFromTag(tag: string | null | undefined): string | undefined {
  return tag?.match(/-g([0-9a-f]{7,40})$/)?.[1] ?? (tag ? tag : undefined);
}

// ---------- 단계 ----------

export interface Ctx {
  repoRoot: string;
  run: Runner;
  home: string;
  profile: Profile;
  state: Record<string, string>;
  nanoclawDir: string;
  ncl: string;
  install: InstallConfig;
  io?: IO; // naru.ts install: 사람 단계를 이 터미널에서 묻고 이어서 한다 (없으면 할 일만 보여 주고 멈춤)
  n8n?: Session; // n8n 로그인 쿠키 (메모리에만)
  interactive?: Interactive; // 나노클로 마법사처럼 이 터미널을 넘겨줘야 하는 명령
  pipe?: import('./n8n-api.ts').Piper; // 시험용
}

export type Interactive = (cmd: string, args: string[], opts: { cwd: string; env?: Record<string, string> }) => Promise<number>;
const defaultInteractive: Interactive = (cmd, args, opts) => new Promise((resolve) => {
  const p = spawn(cmd, args, { cwd: opts.cwd, stdio: 'inherit', env: { ...process.env, ...opts.env } });
  p.on('exit', (code) => resolve(code ?? 1));
  p.on('error', () => resolve(127));
});

/** Node 는 NODE_EXTRA_CA_CERTS 를 시작할 때만 읽는다 → 회사 인증서를 이번에 만들었으면 install 을 그 값으로 다시 띄워야 바깥(중계) HTTPS 가 된다 */
export class NeedCaRestart extends Error {}

export interface Result { done: boolean; detail?: string }
export interface Step {
  id: string;
  title: string;
  kind: 'auto' | 'manual';
  applies?(c: Ctx): boolean; // 이 PC 에 해당하는 단계인지 (없으면 항상). 아니면 ➖ 로 지나감
  check(c: Ctx): Promise<Result>;
  plan?(c: Ctx): string[]; // auto: 무엇을 할지
  apply?(c: Ctx): Promise<string[]>; // auto: 하고 나서 한 일
  guide?(c: Ctx): string[]; // manual: 사람이 할 일
  ask?(c: Ctx & { io: IO }): Promise<string[]>; // manual: install 이면 이 터미널에서 묻고 대신 한다
  confirmable?: boolean; // 기계로 확인 못 해 setup done <id> 로 끝냄
}

async function saveState(c: Ctx, id: string) {
  c.state[id] = new Date().toISOString();
  await mkdir(path.dirname(stateFile()), { recursive: true, mode: 0o700 });
  await writeFile(stateFile(), `${JSON.stringify(c.state, null, 2)}\n`, { mode: 0o600 });
}

/** .env 에서 한 키의 값 (비밀값이면 돌려주기만 하고 출력·저장하지 않는다) */
async function envSecret(file: string, key: string): Promise<string | undefined> {
  if (!existsSync(file)) return undefined;
  const all = (await readFile(file, 'utf8')).split('\n');
  let v: string | undefined;
  for (const line of all) { const m = line.match(new RegExp(`^\\s*${key}\\s*=(.*)$`)); if (m) v = m[1]!.trim().replace(/^['"]|['"]$/g, ''); } // 같은 키가 여럿이면 뒤의 것 (나노클로 .env 규칙)
  return v || undefined;
}

/** 나노클로 .env 에 INSTALL_CJK_FONTS=true (컨테이너 빌드가 읽는 값, 비밀 아님). 바꿨으면 true */
async function ensureCjkEnv(c: Ctx): Promise<boolean> {
  const f = path.join(c.nanoclawDir, '.env');
  const text = existsSync(f) ? await readFile(f, 'utf8') : '';
  if (envValue(text, 'INSTALL_CJK_FONTS') === 'true') return false;
  const r = setEnvLines(text, { INSTALL_CJK_FONTS: 'true' });
  await writeFile(f, r.text.endsWith('\n') ? r.text : `${r.text}\n`, { mode: 0o600 });
  return true;
}

/** 에이전트 이미지(latest)에 한글 글꼴이 있는지 — 이미지로 잠깐 컨테이너를 띄워 fc-list */
async function agentImageFonts(c: Ctx): Promise<{ image?: string; font?: string }> {
  const { agentImages } = await import('./snapshot.ts');
  const ls = await c.run('docker', ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}|{{.ID}}']);
  const img = agentImages(ls.stdout).find((x) => x.tag === 'latest');
  if (!img) return {};
  const r = await c.run('docker', ['run', '--rm', '--network', 'none', '--entrypoint', 'fc-list', img.ref, ':lang=ko', 'family'], { timeoutMs: 60_000 });
  return { image: img.ref, font: r.code === 0 ? r.stdout.split('\n').map((x) => x.trim()).find(Boolean) : undefined };
}

/** 회사 인증서를 꺼내 오는 곳 (맥 키체인 / WSL Windows 인증서 저장소 / 리눅스 시스템 묶음) — 안내 문구용 */
function certSourceWord(): string {
  const o = hostOs();
  return o === 'macos' ? '키체인' : o === 'wsl' ? 'Windows 인증서 저장소' : '시스템 인증서 묶음';
}

/** 회사 인증서 시험 주소: 나루가 실제로 쓰는 중계 서버(공용 봇) + slack.com */
function caProbeUrls(c: Ctx): string[] {
  const relay = c.profile.relayUrl ?? c.install.relayUrl;
  return [...(relay ? [`${relay.replace(/\/+$/, '')}/healthz`] : []), ...PROBE_URLS];
}

async function restartNanoclaw(c: Ctx): Promise<string> {
  const linux = hostPlatform() === 'linux';
  const label = linux ? await findNanoclawService(c.run, 'linux') : findNanoclawLabel((await c.run('launchctl', ['list'])).stdout);
  if (!label) return `⚠️ 나노클로 서비스(${linux ? 'nanoclaw*.service' : 'com.nanoclaw*'})를 못 찾아 재시작 못 함`;
  const r = linux
    ? await c.run('systemctl', ['--user', 'restart', label], { timeoutMs: 60_000 })
    : await c.run('launchctl', ['kickstart', '-k', `gui/${process.getuid?.() ?? ''}/${label}`], { timeoutMs: 60_000 });
  if (r.code !== 0) return `⚠️ 나노클로 재시작 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()}`;
  for (let i = 0; i < 30 && c.run === defaultRun; i++) { // ncl 이 다시 답할 때까지 (최대 60초)
    await new Promise((r2) => setTimeout(r2, 2000));
    if ((await c.run(c.ncl, ['groups', 'list', '--json'], { timeoutMs: 10_000 })).code === 0) break;
  }
  return `나노클로 재시작 (${label})`;
}

/** 새 PC 의 아침 브리핑 시작 템플릿 (profile briefingTemplate, 없으면 basic — full 은 집 맥 시연용 루틴) */
export function briefingTemplateOf(c: Pick<Ctx, 'profile'>): string {
  return c.profile.briefingTemplate ?? 'basic';
}

function myBriefingFile(c: Ctx): string {
  return path.join(c.nanoclawDir, 'groups', c.profile.groupFolder ?? 'naru', 'briefing/my-briefing.json');
}

const ok = (detail?: string): Result => ({ done: true, detail });
const no = (detail?: string): Result => ({ done: false, detail });

async function nclJson(c: Ctx, args: string[]) {
  if (!existsSync(c.ncl)) return undefined;
  const r = await c.run(c.ncl, [...args, '--json'], { timeoutMs: 30_000 });
  return parseNcl(r.stdout);
}

async function nclRows<T>(c: Ctx, args: string[]): Promise<T[]> {
  const f = await nclJson(c, args);
  return (f?.ok && Array.isArray(f.data) ? f.data : []) as T[];
}

async function groupRows(c: Ctx): Promise<NclGroup[]> {
  const f = await nclJson(c, ['groups', 'list']);
  return (f?.ok && Array.isArray(f.data) ? f.data : []) as NclGroup[];
}

async function saveProfile(p: Profile) {
  const v = validateProfile(p);
  const f = profileFile();
  await mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
  await writeFile(`${f}.tmp`, `${JSON.stringify(v, null, 2)}\n`, { mode: 0o600 });
  await rename(`${f}.tmp`, f);
}

function getStatus(url: string, timeoutMs = 3000): Promise<{ status: number; body: string }> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (d) => { if (body.length < 200_000) body += d; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ status: 0, body: '' }); });
    req.on('error', () => resolve({ status: 0, body: '' }));
  });
}

export function steps(): Step[] {
  return [
    {
      id: 'preflight', title: '사전 점검 (preflight 필수 항목)', kind: 'manual',
      async check(c) {
        const fails = (await preflight(c.repoRoot, c.run)).filter((x) => x.level === 'fail');
        return fails.length ? no(fails.map((f) => `${f.label}: ${f.detail}`).join(' / ')) : ok('필수 항목 모두 ✅');
      },
      guide: () => ['node scripts/naru.ts preflight 의 ❌ 줄을 먼저 해결한다 (힌트 → 줄 참고)'],
    },
    {
      id: 'profile', title: 'PC 이름·모델 고르기 (profile)', kind: 'manual',
      async check(c) { return c.profile.name && c.profile.provider ? ok(`${c.profile.name}, ${c.profile.provider}`) : no(); },
      guide: () => [
        'node scripts/naru.ts profile set name company-mac        # 이 PC 이름 (영문 소문자·숫자·-)',
        'node scripts/naru.ts profile set provider claude          # 또는 gemini (Gemini 는 아직 검증 전 — 먼저 claude 로 setup 을 검증하길 권함)',
        '  gemini 면: node scripts/naru.ts profile set geminiModel google/<모델 id>',
        'node scripts/naru.ts profile set briefingTemplate basic   # (선택) 아침 브리핑 시작 템플릿: basic 기본·developer 개발자·full 전체 — 없으면 basic',
        '  템플릿 보기: node scripts/briefing.ts template list   (설치 뒤에는 나루 DM으로 항목·시각을 바꾼다: "내 브리핑 설정 보여줘")',
      ],
      async ask(c) {
        const { askProfile } = await import('./install.ts');
        c.profile = await askProfile(c.io, c.repoRoot, c.profile, c.install);
        return [`profile: ${c.profile.name}, ${c.profile.provider}, Slack ${c.profile.slackMode ?? 'personal'}`];
      },
    },
    {
      id: 'git-hooks', title: 'naru-ai 커밋 훅 (gitleaks)', kind: 'auto',
      async check(c) {
        const r = await c.run('git', ['-C', c.repoRoot, 'config', '--get', 'core.hooksPath']);
        return r.stdout.trim() === '.githooks' ? ok() : no();
      },
      plan: () => [`git config core.hooksPath .githooks  (이 PC에서 커밋하지 않으면 영향 없음. gitleaks 가 없으면 커밋이 막힘 → ${installHint('gitleaks')})`],
      async apply(c) { await c.run('git', ['-C', c.repoRoot, 'config', 'core.hooksPath', '.githooks']); return ['core.hooksPath = .githooks']; },
    },
    {
      id: 'env', title: 'naru-ai/.env (n8n 암호화 키·MCP 토큰)', kind: 'auto',
      async check(c) {
        const f = path.join(c.repoRoot, '.env');
        if (!existsSync(f)) return no('.env 없음');
        const k = envKeys(await readFile(f, 'utf8'));
        const empty = ['N8N_ENCRYPTION_KEY', 'N8N_MCP_TOKEN'].filter((x) => !k.get(x));
        return empty.length ? no(`비어 있음: ${empty.join(', ')}`) : ok('N8N_ENCRYPTION_KEY·N8N_MCP_TOKEN 있음 (값은 보지 않음)');
      },
      plan: () => ['.env 가 없으면 .env.example 로 만들고, 비어 있는 N8N_ENCRYPTION_KEY·N8N_MCP_TOKEN 에 무작위 값(32바이트 hex)을 넣는다 (권한 600, 화면에 안 보임)',
        '이미 값이 있으면 건드리지 않는다. n8n 데이터(볼륨)가 이미 있는데 암호화 키가 비어 있으면 멈춘다 (새 키로는 기존 자격 증명을 못 품)'],
      async apply(c) {
        const f = path.join(c.repoRoot, '.env');
        const text = existsSync(f) ? await readFile(f, 'utf8') : await readFile(path.join(c.repoRoot, '.env.example'), 'utf8');
        const k = envKeys(text);
        if (!k.get('N8N_ENCRYPTION_KEY')) {
          const vols = await c.run('docker', ['volume', 'ls', '--format', '{{.Name}}']);
          if (vols.stdout.split('\n').some((v) => /(^|_)n8n_data$/.test(v.trim()))) {
            throw new UsageError('n8n 볼륨(…n8n_data)이 이미 있는데 N8N_ENCRYPTION_KEY 가 비어 있습니다. 예전 키를 .env 에 직접 넣으세요 (새 키를 만들면 기존 자격 증명을 못 씀)');
          }
        }
        const r = fillEnv(text, { N8N_ENCRYPTION_KEY: randomBytes(32).toString('hex'), N8N_MCP_TOKEN: randomBytes(32).toString('hex') });
        await writeFile(`${f}.tmp`, r.text, { mode: 0o600 });
        await rename(`${f}.tmp`, f);
        return [r.filled.length ? `채움: ${r.filled.join(', ')} (값은 출력하지 않음)` : '이미 채워져 있음'];
      },
    },
    {
      id: 'n8n', title: 'n8n 컨테이너 (docker compose up -d)', kind: 'auto',
      async check(c) {
        const ins = await c.run('docker', ['inspect', N8N, '--format', '{{.State.Status}}']);
        if (ins.stdout.trim() !== 'running') return no(ins.code ? '컨테이너 없음' : ins.stdout.trim());
        return (await getStatus('http://127.0.0.1:5678/healthz')).status === 200 ? ok('running, /healthz 200') : no('/healthz 응답 없음');
      },
      plan: () => ['docker compose up -d (이미지 받기 몇 분) → /healthz 기다림'],
      async apply(c) {
        const r = await c.run('docker', ['compose', 'up', '-d'], { cwd: c.repoRoot, timeoutMs: 900_000 });
        if (r.code !== 0) throw new UsageError(`docker compose up -d 실패: ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' / ')}`);
        return [await waitN8nHealthy(120) ? 'n8n 응답 확인' : 'n8n 이 120초 안에 응답하지 않음 — docker logs naru-n8n --tail 50'];
      },
    },
    {
      id: 'n8n-owner', title: 'n8n 소유자 계정', kind: 'manual', confirmable: true,
      async check(c) {
        if (c.state['n8n-owner']) return ok(`기록 ${c.state['n8n-owner']}`);
        // 새로 뜬 n8n 은 /healthz 가 먼저 200 이 되고 /rest 는 몇 초 늦게 열린다 → 몇 번 기다려 본다
        let last = { status: 0, body: '' };
        for (let i = 0; i < 3; i++) {
          last = await getStatus('http://127.0.0.1:5678/rest/settings', 10_000);
          if (last.status === 200) break;
          if (c.run !== defaultRun) break; // 시험에서는 기다리지 않음
          await new Promise((r) => setTimeout(r, 3000));
        }
        try {
          const j = JSON.parse(last.body) as { data?: { userManagement?: { showSetupOnFirstLoad?: boolean } } };
          const v = j.data?.userManagement?.showSetupOnFirstLoad;
          if (v === false) return ok();
          if (v === true) return no('아직 없음');
        } catch { /* 모양이 다르면 아래 */ }
        return no(`확인 못 함 (/rest/settings 응답 ${last.status || '없음'}) — 계정을 만들었으면 setup done n8n-owner`);
      },
      guide: () => [
        '브라우저 http://localhost:5678 → 소유자 계정 만들기 (이 n8n 안에만 저장되는 로컬 계정 — 집 맥과 같은 이메일·비밀번호여도 됨, 비밀번호 관리자에 저장)',
        '이어서 나오는 설문·무료 라이선스 키 안내는 건너뛰어도 됨',
        '끝나면 다시: node scripts/naru.ts setup   (계속 "확인 못 함"이면: node scripts/naru.ts setup done n8n-owner)',
      ],
      async ask(c) {
        if ((await ownerMissing()) === false) { await saveState(c, 'n8n-owner'); return ['n8n 소유자 이미 있음']; }
        c.io.print('  n8n 관리 화면(http://localhost:5678) 로그인 계정을 만듭니다. 이 PC 안에만 저장되는 계정이에요 (비밀번호 관리자에 저장해 두세요)');
        const email = await askValue(c.io, '  n8n 로그인 이메일', { check: emailProblem });
        const password = await askValue(c.io, '  n8n 비밀번호 (8자 이상, 숫자·대문자 포함, 화면에 안 보임)', { secret: true, check: passwordProblem });
        const again = await askValue(c.io, '  비밀번호 한 번 더', { secret: true });
        if (again !== password) throw new UsageError('두 비밀번호가 다릅니다 — 다시 setup');
        c.n8n = await setupOwner({ email, firstName: c.profile.name ?? 'naru', lastName: 'naru', password });
        await saveState(c, 'n8n-owner');
        const out = [`n8n 소유자 ${email}`];
        if (await ensureDataTable(c.n8n, 'naru_conflicts', ['key'])) out.push('데이터 테이블 naru_conflicts (열 key)');
        await saveState(c, 'n8n-datatable');
        return out;
      },
    },
    {
      id: 'calendar', title: '나루 데모 캘린더 (이 PC 전용, profile.calendarId)', kind: 'manual',
      async check(c) { return c.profile.calendarId ? ok(c.profile.calendarId.replace(/^(.{8}).*(@.*)$/, '$1…$2')) : no(); },
      guide: () => [
        '1. calendar.google.com (집 맥과 같은 개인 계정) → 다른 캘린더 + → 새 캘린더 만들기 → 이름 "나루 데모 2"',
        '2. 그 캘린더 설정 → "캘린더 통합" → 캘린더 ID (…@group.calendar.google.com) 복사',
        '3. node scripts/naru.ts profile set calendarId <복사한 ID>',
        '   (집 맥의 "나루 데모"와 따로 두는 이유: 같은 캘린더를 두 PC가 보면 충돌·10분 전 알림이 두 번씩 온다)',
      ],
      async ask(c) {
        for (const g of [
          '나루가 볼 구글 캘린더를 하나 새로 만듭니다 (원래 쓰던 캘린더는 건드리지 않게):',
          '  1. calendar.google.com (내 구글 계정) → 왼쪽 "다른 캘린더" + → 새 캘린더 만들기 → 이름 "나루 데모"',
          '  2. 만든 캘린더의 ⋮ → 설정 및 공유 → 아래 "캘린더 통합" → 캘린더 ID (…@group.calendar.google.com) 복사',
        ]) c.io.print(`  ${g}`);
        const id = await askValue(c.io, '  캘린더 ID 붙여 넣기', { check: (v) => (KEYS.calendarId.re.test(v) ? undefined : KEYS.calendarId.hint) });
        c.profile.calendarId = id;
        await saveProfile(c.profile);
        return [`profile.calendarId = ${id.replace(/^(.{8}).*(@.*)$/, '$1…$2')}`];
      },
    },
    {
      id: 'slack-app', title: '이 PC용 Slack 앱 (naru-dev 워크스페이스)', kind: 'manual', confirmable: true,
      applies: (c) => !isShared(c.profile),
      async check(c) { return c.state['slack-app'] ? ok(`기록 ${c.state['slack-app']}`) : no(); },
      guide: (c) => [
        '1. api.slack.com/apps → Create New App → From an app manifest → 워크스페이스 naru-dev',
        `2. ${path.join(c.repoRoot, 'slack/naru-dev-manifest.yaml')} 내용을 붙여 넣되 두 줄만 바꾼다:`,
        '     display_information.name: 나루-회사맥      bot_user.display_name: naru-work   (영문)',
        '   (같은 앱을 두 PC가 쓰면 Slack 이 메시지를 두 연결에 나눠 보내 DM 이 아무 PC로나 간다)',
        '3. Install to Workspace → Bot User OAuth Token(xoxb-…) 확인',
        '4. Basic Information → App-Level Tokens → Generate (scope connections:write) → xapp-… 확인',
        '5. 두 토큰은 다음 단계(나노클로 마법사)와 n8n 자격 증명에 바로 붙여 넣는다. 파일·채팅에 남기지 않는다',
        '6. 끝나면: node scripts/naru.ts setup done slack-app',
      ],
    },
    {
      id: 'nanoclaw', title: '나노클로 설치 (고정 커밋 + 설치 마법사)', kind: 'manual',
      async check(c) {
        if (!existsSync(path.join(c.nanoclawDir, '.git'))) return no(`${c.nanoclawDir} 없음`);
        const want = commitFromTag(JSON.parse(await readFile(path.join(c.repoRoot, 'config/versions.json'), 'utf8')).nanoclaw?.tag);
        const head = (await c.run('git', ['-C', c.nanoclawDir, 'rev-parse', 'HEAD'])).stdout.trim();
        // 고정 커밋이 HEAD 이거나 그 조상이면 통과 (마법사가 그 위에 setup: apply … 커밋을 더 만들 수 있음)
        const onPin = !want || head.startsWith(want) || (await c.run('git', ['-C', c.nanoclawDir, 'merge-base', '--is-ancestor', want, 'HEAD'])).code === 0;
        if (!onPin) return no(`커밋 ${head.slice(0, 9)} — 고정값 ${want} 이 이력에 없음`);
        if (!existsSync(c.ncl)) return no('bin/ncl 없음 (마법사가 아직 안 끝남)');
        if (hostPlatform() === 'linux') {
          if (!(await findNanoclawService(c.run, 'linux'))) return no('나노클로 서비스(nanoclaw*.service, systemd 사용자 유닛) 없음');
        } else {
          const list = await c.run('launchctl', ['list']);
          if (!/com\.nanoclaw/.test(list.stdout)) return no('나노클로 서비스(com.nanoclaw*) 없음');
        }
        if (isShared(c.profile)) {
          let slackTs = '';
          try { slackTs = await readFile(path.join(c.nanoclawDir, 'src/channels/slack.ts'), 'utf8'); } catch { slackTs = ''; }
          if (!slackTs.includes(PATCH_MARKER)) return no(`공용 봇 패치가 든 커밋이 아님 (src/channels/slack.ts) — ${c.install.nanoclaw.sharedRef} 으로 받아야 함`);
        }
        return ok(`커밋 ${head.slice(0, 9)}${want && !head.startsWith(want) ? ` (고정값 ${want} 위에 로컬 커밋 더 있음)` : ''}, 서비스 등록됨`);
      },
      guide: (c) => {
        if (isShared(c.profile)) {
          return [
            `1. git clone ${c.install.nanoclaw.repo} ${c.nanoclawDir} && git -C ${c.nanoclawDir} checkout -b naru ${c.install.nanoclaw.sharedRef}`,
            `   (${c.install.nanoclaw.sharedRef} = 고정 커밋 + Slack 채널 + 공용 봇 패치. 저장소는 비공개라 GitHub 초대 수락·gh 로그인 필요)`,
            `2. cd ${c.nanoclawDir} && NANOCLAW_SKIP=${WIZARD_SKIP_SHARED} NANOCLAW_AGENT_PROVIDER=${expectedProvider(c.profile)} bash nanoclaw.sh`,
            '   Slack 단계는 건너뛴다 (공용 봇은 뒤의 relay-pair 단계에서 연결). 마법사에서는 런타임 Docker, AI 키만',
            '3. 다시: node scripts/naru.ts setup   (naru.ts install 로 하면 위를 대신 한다)',
          ];
        }
        return [
          '1. 나노클로는 개인 비공개 저장소에서 받는다 (집 맥 고정 커밋 9cceb160 = upstream df750f67 + 집 맥 로컬 커밋 setup: apply add-onecli·add-opencode 라 upstream 에 없음, docs/setup.md S-3)',
          '     집 맥에서 한 번: git -C ~/nanoclaw push naru HEAD:refs/heads/main && git -C ~/nanoclaw push naru v2026.11.0-beta.1',
          `2. git clone https://github.com/k7125/naru-nanoclaw.git ${c.nanoclawDir} && git -C ${c.nanoclawDir} checkout -b naru 9cceb160`,
          hostOs() === 'macos'
            ? '   회사 HTTPS 검사 망이면(Node 접속이 SELF_SIGNED_CERT_IN_CHAIN) 먼저: security find-certificate -a -p /Library/Keychains/System.keychain > ~/.naru/corp-ca.pem && export NODE_EXTRA_CA_CERTS=~/.naru/corp-ca.pem'
            : '   회사 HTTPS 검사 망이면(Node 접속이 SELF_SIGNED_CERT_IN_CHAIN) 먼저: 회사 루트 인증서(.pem)를 ~/.naru/corp-ca.pem 에 두고 export NODE_EXTRA_CA_CERTS=~/.naru/corp-ca.pem (setup corp-ca 단계가 WSL 이면 Windows 인증서 저장소에서 꺼내 줌)',
          `3. cd ${c.nanoclawDir} && bash nanoclaw.sh   — 마법사에서:`,
          '     런타임 Docker / 모델: provider=claude 면 Anthropic API 키, gemini 면 Anthropic 은 건너뛰고 뒤의 model 단계에서',
          '     채널 Slack: 방금 만든 앱의 xoxb-·xapp- 토큰 / 첫 에이전트 이름 "나루", 폴더 naru (물으면)',
          '     owner 등록: 내 Slack 계정 (처음 DM 을 보내라고 하면 이 PC 나루 앱에 DM)',
          '4. 등록 카드가 오면 Reject 만 누른다 (CLAUDE.md 보안 원칙)',
          '5. 다시: node scripts/naru.ts setup',
        ];
      },
      async ask(c) {
        if (!isShared(c.profile)) {
          for (const g of steps().find((x) => x.id === 'nanoclaw')!.guide!(c)) c.io.print(`    ${g}`);
          await pause(c.io, '위를 다른 터미널에서 끝내면 Enter');
          return ['(사람이 직접 함)'];
        }
        const out: string[] = [];
        const ref = c.install.nanoclaw.sharedRef;
        if (!existsSync(path.join(c.nanoclawDir, '.git'))) {
          const cl = await withSpinner(`나노클로 받는 중 (${ref})`, () => c.run('git', ['clone', '--quiet', c.install.nanoclaw.repo, c.nanoclawDir], { timeoutMs: 900_000 }));
          if (cl.code !== 0) throw new UsageError(`나노클로 clone 실패: ${(cl.stderr || cl.stdout).trim().split('\n').pop()} — GitHub 초대를 수락했는지, gh auth status · gh auth setup-git 확인`);
          const co = await c.run('git', ['-C', c.nanoclawDir, 'checkout', '--quiet', '-b', 'naru', ref]);
          if (co.code !== 0) throw new UsageError(`나노클로 ${ref} checkout 실패: ${(co.stderr || co.stdout).trim().split('\n').pop()} (태그가 아직 안 올라왔으면 docs/setup.md "동료 설치" 준비 1)`);
          out.push(`나노클로 ${ref} → ${c.nanoclawDir}`);
        }
        // 모델 호출 실패를 DM에 한국어로 알리는 러너 패치 — 마법사 전에 커밋해 두면 마법사가 이 커밋을 기록한다 (11/29)
        const np = await applyNoticePatch(c.run, c.nanoclawDir, c.repoRoot);
        if (np === 'applied') out.push('실패 안내 한국어 패치 적용');
        else if (np !== 'already') out.push(`⚠️ 실패 안내 한국어 패치 못 함 (${np.failed}) — 설치는 계속, 나중에 doctor 안내대로`);
        // 회사 HTTPS 검사 망이면 마법사 터미널에도 회사 인증서가 있어야 한다 (11/23: sandbox 단계 fetch failed)
        const env: Record<string, string> = { NANOCLAW_SKIP: WIZARD_SKIP_SHARED, NANOCLAW_AGENT_PROVIDER: expectedProvider(c.profile), NANOCLAW_NO_DIAGNOSTICS: '1' };
        const t = await probeNodeTls(c.run, c.profile.caCert ? expandHome(c.profile.caCert, c.home) : undefined, caProbeUrls(c));
        if (!t.ok && isInterception(t.code)) {
          const pem = defaultPemPath(c.home);
          await mkdir(path.dirname(pem), { recursive: true, mode: 0o700 });
          const n = await exportSystemPem(c.run, pem, c.home);
          if (!(await probeNodeTls(c.run, pem, caProbeUrls(c))).ok) throw new UsageError(`회사 HTTPS 검사 망인데 ${certSourceWord()} 인증서 ${n}개로도 Node 접속이 안 됩니다 — IT 에 회사 루트 인증서(.pem)를 받아 profile set caCert <경로>`);
          c.profile.caCert = '~/.naru/corp-ca.pem';
          await saveProfile(c.profile);
          out.push(`회사 HTTPS 검사 → 회사 인증서 ~/.naru/corp-ca.pem (${n}개)`);
        }
        // 12/1 동료 설치: 유선(HTTPS 검사)에서 마법사의 에이전트 이미지 빌드가 실패 — 빌드 안의 curl(bun)·corepack(pnpm)·npm 은
        // 회사 인증서를 모른다. 12/14: 나노클로 Dockerfile 패치(build-extra-ca)로 인증서 자리를 만들고 회사 인증서를 넣는다.
        // 패치는 늘 적용(인증서 없으면 아무것도 안 바뀜), 인증서를 넣었으면 검사 망이어도 마법사로 간다.
        let buildCaCount = 0;
        const bp = await applyBuildCaPatch(c.run, c.nanoclawDir, c.repoRoot);
        if (bp === 'applied') out.push('이미지 빌드 인증서 패치 적용');
        if (bp !== 'applied' && bp !== 'already') out.push(`⚠️ 이미지 빌드 인증서 패치 못 함 (${bp.failed})`);
        else if (c.profile.caCert) {
          try {
            buildCaCount = await stageBuildCa(c.nanoclawDir, expandHome(c.profile.caCert, c.home));
            out.push(`이미지 빌드에 회사 인증서 ${buildCaCount}개 (container/naru-extra-ca, 커밋 안 함)`);
          } catch (e) { out.push(`⚠️ 이미지 빌드에 회사 인증서를 못 넣음 (${(e as Error).message})`); }
        }
        if (process.env.NARU_ALLOW_INSPECTED_BUILD !== '1' && buildCaCount === 0) {
          const raw = c.profile.caCert ? await probeNodeTls(c.run, undefined, caProbeUrls(c)) : t;
          if (!raw.ok && isInterception(raw.code)) {
            // 12/1 동료 빌드 로그로 확정: 빌드 안 `curl https://bun.sh/install` 이 curl: (60) self-signed certificate in certificate chain
            for (const l of out) c.io.print(`  ${l}`);
            throw new UsageError(INSPECTED_BUILD_MESSAGE);
          }
        }
        if (c.profile.caCert) env.NODE_EXTRA_CA_CERTS = expandHome(c.profile.caCert, c.home);
        // 회의 분석 차트가 한글이라 에이전트 이미지에 CJK 글꼴을 넣는다 — 마법사의 이미지 빌드가 .env 의 이 값을 읽음 (11/28 리허설)
        await ensureCjkEnv(c);
        const name = await askValue(c.io, '  나루가 나를 부를 이름 (예: 홍길동)', { def: os.userInfo().username, check: (v) => (v.length >= 1 && v.length <= 40 ? undefined : '1~40자') });
        env.NANOCLAW_DISPLAY_NAME = name;
        for (const g of [
          '',
          '  ── 나노클로 설치 마법사를 이 터미널에서 띄웁니다 (10~20분, 대부분 이미지 빌드 기다림) ──',
          '  물어보면 이렇게 답하세요:',
          '    • 런타임(컨테이너): Docker',
          `    • "Echo hardened image" 같은 미리 만든 이미지 질문: No (${hostOs() === 'macos' ? '이 맥' : '이 PC'}에서 빌드)`,
          c.profile.provider === 'gemini' ? '    • AI 키: Google AI Studio(Gemini) API 키 붙여 넣기 (받은 키, 화면에 안 보임)' : '    • AI 키: Anthropic API 키(sk-ant-…) 붙여 넣기 (받은 키, 화면에 안 보임)',
          '    • "Want to debug this with Claude?" / "with OpenCode?": No',
          '    • Slack·채널 질문은 안 나옵니다 (공용 봇은 마법사 뒤에 연결)',
          '',
        ]) c.io.print(g);
        await pause(c.io, '준비됐으면 Enter');
        const code = await (c.interactive ?? defaultInteractive)('bash', ['nanoclaw.sh'], { cwd: c.nanoclawDir, env });
        out.push(code === 0 ? '나노클로 설치 마법사 끝' : `⚠️ 마법사 종료 코드 ${code} — ${c.nanoclawDir}/logs/setup.log 확인. 다시 naru.ts install 하면 이어서 함`);
        return out;
      },
    },
    {
      id: 'corp-ca', title: '회사 HTTPS 검사 대응 (회사 루트 인증서 → 나노클로 서비스·n8n)', kind: 'auto',
      async check(c) {
        if (!c.profile.caCert) {
          const t = await probeNodeTls(c.run, undefined, caProbeUrls(c));
          if (t.ok) return ok('해당 없음 (Node 로 바깥 HTTPS 정상)');
          return isInterception(t.code) ? no(`회사 HTTPS 검사 있음 (${t.code})`) : no(`Node 바깥 접속 실패: ${t.code} — preflight·프록시 확인`);
        }
        const pem = expandHome(c.profile.caCert, c.home);
        const t = await probeNodeTls(c.run, pem, caProbeUrls(c));
        if (!t.ok) return no(`이 인증서로도 Node 접속 실패: ${t.code}`);
        const gaps = caGaps(await caState(c.run, c.repoRoot, pem, c.home), pem);
        return gaps.length ? no(gaps.join(' / ')) : ok(`${c.profile.caCert} — ${hostPlatform() === 'linux' ? '사용자 환경(environment.d)·나노클로 유닛' : '로그인 LaunchAgent·나노클로 서비스'}·n8n 적용됨`);
      },
      plan: (c) => hostPlatform() === 'linux' ? [
        ...(c.profile.caCert ? [] : [`${certSourceWord()}의 인증서를 ~/.naru/corp-ca.pem 으로 (공개 인증서, 비밀값 아님) → Node 로 다시 시험 → profile.caCert`]),
        '~/.config/environment.d/naru-ca.conf + systemctl --user set-environment NODE_EXTRA_CA_CERTS (재부팅해도 유지)',
        '나노클로 유닛 drop-in(naru-ca.conf)에도 같은 값 → 서비스 다시 띄움',
        'docker-compose.override.yml(커밋 안 함): n8n 에 인증서 읽기 전용 마운트 + NODE_EXTRA_CA_CERTS → n8n 다시 띄움',
        '인증서 검사를 끄는 설정(NODE_TLS_REJECT_UNAUTHORIZED=0)은 쓰지 않음',
      ] : [
        ...(c.profile.caCert ? [] : ['키체인(시스템·로그인)의 인증서를 ~/.naru/corp-ca.pem 으로 (공개 인증서, 비밀값 아님) → Node 로 다시 시험 → profile.caCert']),
        '로그인할 때 launchctl setenv NODE_EXTRA_CA_CERTS 하는 LaunchAgent com.naru-ai.ca-env (재부팅해도 유지)',
        '나노클로 서비스 plist 에도 같은 값 → 서비스 다시 띄움',
        'docker-compose.override.yml(커밋 안 함): n8n 에 인증서 읽기 전용 마운트 + NODE_EXTRA_CA_CERTS → n8n 다시 띄움',
        '인증서 검사를 끄는 설정(NODE_TLS_REJECT_UNAUTHORIZED=0)은 쓰지 않음',
      ],
      async apply(c) {
        const out: string[] = [];
        let pemSetting = c.profile.caCert;
        if (!pemSetting) {
          const t0 = await probeNodeTls(c.run, undefined, caProbeUrls(c));
          if (!isInterception(t0.code)) throw new UsageError(`회사 HTTPS 검사로 보이지 않습니다 (${t0.code ?? '정상'}). 프록시·방화벽이면 preflight 를 보세요`);
          const pem = defaultPemPath(c.home);
          await mkdir(path.dirname(pem), { recursive: true, mode: 0o700 });
          const n = await exportSystemPem(c.run, pem, c.home);
          const t = await probeNodeTls(c.run, pem, caProbeUrls(c));
          if (!t.ok) throw new UsageError(`${certSourceWord()} 인증서 ${n}개로도 Node 접속 실패 (${t.code}). 회사 루트 인증서 파일을 IT 에서 받아 profile set caCert <경로.pem>`);
          pemSetting = '~/.naru/corp-ca.pem';
          c.profile.caCert = pemSetting;
          await saveProfile(c.profile);
          out.push(`~/.naru/corp-ca.pem (인증서 ${n}개) → Node 접속 확인 → profile.caCert`);
        }
        out.push(...await applyCa(c.run, c.repoRoot, expandHome(pemSetting, c.home), c.home));
        if (await waitN8nHealthy(120)) out.push('n8n 응답 확인');
        return out;
      },
    },
    {
      id: 'cjk-fonts', title: '나루 컨테이너 한글 글꼴 (회의 분석 차트)', kind: 'auto',
      async check(c) {
        if (!existsSync(c.ncl)) return no('나노클로가 먼저');
        const f = await agentImageFonts(c);
        if (!f.image) return no('에이전트 이미지(nanoclaw-agent…:latest)를 못 찾음');
        return f.font ? ok(`${f.font.split(',')[0]} (${f.image})`) : no(`${f.image} 에 한글 글꼴 없음 → 차트 글자가 네모로 나옴`);
      },
      plan: (c) => [
        `${path.join(c.nanoclawDir, '.env')} 에 INSTALL_CJK_FONTS=true (비밀 아님)`,
        `cd ${c.nanoclawDir} && ./container/build.sh   (이미지 다시 빌드 5~10분, 약 200MB 늘어남)`,
        ...(c.profile.agentGroupId ? ['나루 그룹 재시작 (새 이미지로)'] : []),
      ],
      async apply(c) {
        const out: string[] = [];
        if (await ensureCjkEnv(c)) out.push('INSTALL_CJK_FONTS=true');
        const b = await c.run('bash', [path.join(c.nanoclawDir, 'container/build.sh')], { cwd: c.nanoclawDir, timeoutMs: 1_800_000 });
        if (b.code !== 0) throw new UsageError(`컨테이너 빌드 실패: ${(b.stderr || b.stdout).trim().split('\n').filter(Boolean).pop()?.slice(0, 200) ?? ''}`);
        out.push('에이전트 이미지 다시 빌드 (한글 글꼴)');
        if (c.profile.agentGroupId) {
          await c.run(c.ncl, ['groups', 'restart', '--id', c.profile.agentGroupId], { timeoutMs: 60_000 });
          out.push('나루 그룹 재시작');
        }
        return out;
      },
    },
    {
      id: 'naru-group', title: '나루 그룹 → profile.agentGroupId·groupFolder', kind: 'auto',
      async check(c) {
        const rows = await groupRows(c);
        const want = c.profile.groupFolder ?? 'naru';
        const g = c.profile.agentGroupId ? rows.find((x) => x.id === c.profile.agentGroupId) : undefined;
        if (g && g.folder === want) return ok(`${g.id} (folder ${g.folder})`);
        if (g) return no(`${g.id} 의 folder 는 ${g.folder} — profile 은 ${want}`);
        const cands = naruGroupCandidates(rows);
        return no(cands.length === 1 ? `${cands[0]!.id} (folder ${cands[0]!.folder}) — profile 에 아직 없음` : `나루 그룹 후보 ${cands.length}개`);
      },
      plan: (c) => [...(isShared(c.profile) ? ['(공용 봇만) 나루 그룹이 없으면 만든다: ncl groups create --folder naru --name 나루'] : []),
        'ncl groups list 에서 나루 그룹(folder naru, 없으면 이름 "나루")이 하나면 그 id·폴더를 profile.agentGroupId·groupFolder 에 넣는다',
        '(새 마법사는 폴더를 dm-with-… 로 만든다 — 폴더 이름은 바꾸지 않고 profile 로 맞춘다)'],
      async apply(c) {
        let cands = naruGroupCandidates(await groupRows(c));
        const made: string[] = [];
        if (cands.length === 0 && isShared(c.profile)) {
          // 공용 봇만: 마법사의 채널 단계를 건너뛰었으니 나루 그룹이 없다 → 만든다 (폴더 naru, 집 맥과 같게)
          const r = await c.run(c.ncl, ['groups', 'create', '--folder', 'naru', '--name', '나루', '--json'], { timeoutMs: 60_000 });
          if (r.code !== 0) throw new UsageError(`ncl groups create 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
          made.push('나루 그룹 만듦 (folder naru)');
          cands = naruGroupCandidates(await groupRows(c));
        }
        if (cands.length !== 1) throw new UsageError(`나루 그룹 후보가 ${cands.length}개입니다. ${c.ncl} groups list 로 보고 profile set agentGroupId <id> / profile set groupFolder <folder>`);
        const g = cands[0]!;
        c.profile.agentGroupId = g.id;
        if (g.folder && g.folder !== 'naru') c.profile.groupFolder = g.folder;
        else delete c.profile.groupFolder;
        await saveProfile(c.profile);
        return [...made, `profile.agentGroupId = ${g.id}`, `profile.groupFolder = ${g.folder ?? 'naru'}`];
      },
    },
    {
      id: 'slack-dm', title: '나루 DM 대화방 (strict) → profile.slackDmPlatformId·destination', kind: 'auto',
      applies: (c) => !isShared(c.profile),
      async check(c) {
        if (!c.profile.slackDmPlatformId || !c.profile.destination) return no('profile 에 아직 없음');
        const f = await nclJson(c, ['messaging-groups', 'list']);
        const mg = ((f?.ok && Array.isArray(f.data) ? f.data : []) as NclMg[]).find((m) => m.platform_id === c.profile.slackDmPlatformId);
        if (!mg) return no(`${c.profile.slackDmPlatformId} 대화방 없음`);
        if (mg.unknown_sender_policy !== 'strict') return no(`unknown_sender_policy ${mg.unknown_sender_policy} — strict 여야 함`);
        return ok(`${c.profile.slackDmPlatformId}, strict, destination ${c.profile.destination}`);
      },
      plan: () => ['ncl messaging-groups list 에서 거절 안 된 Slack DM(slack:D…)이 하나면 profile.slackDmPlatformId 로, ncl destinations list 에서 그 대화방의 이름을 profile.destination 으로',
        'strict 가 아니면 멈추고 명령을 알려 준다 (접근 정책은 직접 바꾼다)'],
      async apply(c) {
        if (!c.profile.agentGroupId) throw new UsageError('나루 그룹(naru-group 단계)이 먼저입니다');
        const f = await nclJson(c, ['messaging-groups', 'list']);
        const all = dmCandidates((f?.ok && Array.isArray(f.data) ? f.data : []) as NclMg[]);
        const d = await nclJson(c, ['destinations', 'list']);
        const dests = (d?.ok && Array.isArray(d.data) ? d.data : []) as NclDest[];
        const w = await nclJson(c, ['wirings', 'list']);
        const wirings = (w?.ok && Array.isArray(w.data) ? w.data : []) as NclWiring[];
        // DM 이 여럿이면(다른 계정이 DM 을 보낸 적 있음) 지금 나루 그룹에 연결(wiring)된 것만.
        // destinations 는 wiring 을 지워도 남을 수 있어 기준으로 쓰지 않는다 (11/23 회사 맥)
        const cands = pickNaruDm(all, wirings, c.profile.agentGroupId);
        if (cands.length !== 1) {
          throw new UsageError(`나루 그룹에 연결된 Slack DM 이 ${cands.length}개입니다 (전체 DM ${all.length}개). ${c.ncl} wirings list 로 보고, 쓸 DM 하나만 나루에 연결하거나 profile set slackDmPlatformId slack:D… / profile set destination <이름>`);
        }
        const mg = cands[0]!;
        const dest = destinationFor(dests, c.profile.agentGroupId, mg.id);
        if (!dest) throw new UsageError(`${mg.platform_id} 는 나루에 연결돼 있지만 destination 이 없습니다. ${c.ncl} destinations list 로 보고 profile set destination <이름>`);
        c.profile.slackDmPlatformId = mg.platform_id;
        c.profile.destination = dest;
        await saveProfile(c.profile);
        const out = [`profile.slackDmPlatformId = ${mg.platform_id}`, `profile.destination = ${dest}`];
        if (mg.unknown_sender_policy !== 'strict') {
          out.push(`⚠️ unknown_sender_policy 가 ${mg.unknown_sender_policy} — 직접: ${c.ncl} messaging-groups --help 에서 정책 바꾸기로 strict (11/12 집 맥과 같게: owner 등록, strict, sender_scope known)`);
        }
        return out;
      },
    },
    {
      id: 'relay-pair', title: '공용 봇 연결 (연결 코드 → 이 PC 토큰)', kind: 'manual',
      applies: (c) => isShared(c.profile),
      async check(c) {
        if (!c.profile.relayDmPlatformId || !c.profile.relayUserId) return no('아직 연결 안 함');
        const envFile = path.join(c.nanoclawDir, '.env');
        const keys = existsSync(envFile) ? envKeys(await readFile(envFile, 'utf8')) : new Map<string, boolean>();
        if (!keys.get('SLACK_BOT_TOKEN_RELAY')) return no(`${envFile} 에 공용 봇 토큰 줄이 없음`);
        if (existsSync(path.join(c.home, '.naru', 'relay.env'))) return no('~/.naru/relay.env 가 남아 있음 (나노클로 .env 에 붙이지 않음)');
        return ok(`공용 봇 DM ${c.profile.relayDmPlatformId}, 내 Slack ID ${c.profile.relayUserId}`);
      },
      guide: (c) => [
        `1. 회사 Slack → 앱 → "${c.install.sharedBotName}" → 메시지 탭에 \`연결\` → 코드(XXXX-XXXX)`,
        `2. node scripts/naru.ts relay pair <코드> --url ${c.profile.relayUrl ?? c.install.relayUrl} --name ${c.profile.name ?? '<PC 이름>'}`,
        `3. { echo; cat ~/.naru/relay.env; } >> ${path.join(c.nanoclawDir, '.env')} && rm ~/.naru/relay.env`,
        '4. 다시: node scripts/naru.ts setup   (naru.ts install 이면 코드만 붙여 넣으면 나머지는 자동)',
      ],
      async ask(c) {
        if (c.profile.caCert && !process.env.NODE_EXTRA_CA_CERTS) throw new NeedCaRestart('회사 인증서로 다시 시작');
        const relayUrl = normalizeRelayUrl(c.profile.relayUrl ?? c.install.relayUrl);
        for (const g of [
          `회사 Slack 의 공용 봇 "${c.install.sharedBotName}"에 이 PC 를 연결합니다:`,
          `  1. 회사 Slack → 왼쪽 "앱" → "${c.install.sharedBotName}" (없으면 앱 추가에서 검색) → 메시지 탭`,
          '  2. `연결` 이라고 보내면 코드(XXXX-XXXX)가 옵니다 (10분 안에, 한 번만 쓸 수 있음)',
        ]) c.io.print(`  ${g}`);
        const code = await askValue(c.io, '  연결 코드', { check: (v) => (isPairCode(v) ? undefined : 'XXXX-XXXX 형식') });
        const r = await requestPair(relayUrl, code, pcNameFrom(c.profile.name, os.hostname()), c.profile);
        const envFile = path.join(c.nanoclawDir, '.env');
        if (!existsSync(envFile)) throw new UsageError(`${envFile} 가 없습니다 — 나노클로 마법사 먼저`);
        // 나노클로 .env 는 같은 키가 여러 번이면 뒤의 것을 쓴다 → 다시 연결해도 덧붙이면 된다 (열지 않고 덧붙이기만)
        const { appendFile, chmod } = await import('node:fs/promises');
        await appendFile(envFile, `\n${relayEnvText(r, pcNameFrom(c.profile.name, os.hostname()), new Date()).replace('끝에 붙인 뒤 이 파일은 지운다', '(naru.ts install 이 붙임)')}`);
        await chmod(envFile, 0o600);
        Object.assign(c.profile, { relayUrl, relayDmPlatformId: `slack:${r.dmChannelId}`, relayUserId: r.userId, slackOwnerId: r.userId });
        await saveProfile(c.profile);
        const out = [`연결됨: 내 Slack ID ${r.userId}, 공용 봇 DM ${r.dmChannelId} (토큰은 ${envFile} 에만, 출력 안 함)`];
        // n8n 이 공용 봇으로 알림(10분 전·오류)을 보낼 때 쓰는 자격 증명 — 다시 연결하면 토큰이 바뀌므로 같은 id 로 덮어쓴다
        await withSpinner('n8n 에 공용 봇 토큰 넣는 중', () => importCredentials(c.run, [bearer('naru-relay-bot', r.botToken)], c.pipe));
        out.push(`n8n 자격 증명 ${RELAY_CREDENTIAL.name}`);
        out.push(await withSpinner('나노클로 다시 시작하는 중', () => restartNanoclaw(c)));
        return out;
      },
    },
    {
      id: 'relay-owner', title: '나루 owner = 내 회사 Slack 계정', kind: 'auto',
      applies: (c) => isShared(c.profile),
      async check(c) {
        if (!c.profile.relayUserId) return no('공용 봇 연결이 먼저');
        const f = await nclJson(c, ['roles', 'list']);
        const rows = (f?.ok && Array.isArray(f.data) ? f.data : []) as { user_id?: string; role?: string }[];
        return rows.some((x) => x.user_id === `slack:${c.profile.relayUserId}` && x.role === 'owner') ? ok(`slack:${c.profile.relayUserId}`) : no('owner 아님');
      },
      plan: (c) => [`ncl users create --id slack:${c.profile.relayUserId ?? 'U…'} --kind slack → ncl roles grant --role owner (안 하면 known 연결이 내 메시지도 무시)`],
      async apply(c) {
        const id = `slack:${c.profile.relayUserId}`;
        await c.run(c.ncl, ['users', 'create', '--id', id, '--kind', 'slack', '--display-name', `${c.profile.name ?? 'me'} (Slack)`], { timeoutMs: 30_000 }); // 이미 있으면 오류 — 무시
        const g = await c.run(c.ncl, ['roles', 'grant', '--user', id, '--role', 'owner'], { timeoutMs: 30_000 });
        if (g.code !== 0 && !/UNIQUE|exists/i.test(g.stderr + g.stdout)) throw new UsageError(`ncl roles grant 실패: ${(g.stderr || g.stdout).trim().split('\n').pop()}`);
        return [`${id} owner`];
      },
    },
    {
      id: 'relay-dm', title: '공용 봇 DM → 나루 (strict·known) · 알림도 공용 봇으로', kind: 'manual',
      applies: (c) => isShared(c.profile),
      async check(c) {
        if (!c.profile.agentGroupId || !c.profile.relayDmPlatformId) return no('나루 그룹·공용 봇 연결이 먼저');
        const mgs = await nclRows<NclMg>(c, ['messaging-groups', 'list']);
        const mg = findRelayMg(mgs, c.profile.relayDmPlatformId);
        if (!mg) return no('공용 봇 DM 대화방이 아직 없음 — 공용 봇 DM에 아무 말이나 한 번');
        if (mg.unknown_sender_policy !== 'strict') return no(`unknown_sender_policy ${mg.unknown_sender_policy}`);
        const w = (await nclRows<NclWiringRow>(c, ['wirings', 'list'])).find((x) => x.messaging_group_id === mg.id && x.agent_group_id === c.profile.agentGroupId);
        if (!w || w.sender_scope !== 'known') return no(w ? `sender_scope ${w.sender_scope}` : '나루에 연결 안 됨');
        const p = c.profile;
        if (p.slackDmPlatformId !== p.relayDmPlatformId || !p.destination || p.notifyVia !== 'shared' || p.relayDestination !== p.destination) return no('profile 의 보낼 곳이 공용 봇 DM 이 아님');
        let route = '';
        try { route = await readFile(notifyRouteFile(), 'utf8'); } catch { route = ''; }
        if (!route.includes(p.relayDmPlatformId!)) return no(`${notifyRouteFile()} 없음`);
        return ok(`${mg.platform_id}, strict, known, 알림 공용 봇 (${p.destination})`);
      },
      guide: (c) => [
        `1. 회사 Slack "${c.install.sharedBotName}" DM에 \`안녕\` (아직 대답 없음이 정상 — 대화방이 생긴다. 등록 카드가 오면 누르지 않는다)`,
        '2. 다시: node scripts/naru.ts setup  (strict·known 연결·알림 설정은 자동)',
      ],
      async ask(c) {
        const out: string[] = [];
        let mg = findRelayMg(await nclRows<NclMg>(c, ['messaging-groups', 'list']), c.profile.relayDmPlatformId);
        if (!mg) {
          c.io.print(`  회사 Slack "${c.install.sharedBotName}" DM에 \`안녕\` 이라고 보내 주세요. 아직 대답이 없는 게 정상이에요 (기다리는 중, 3분까지)`);
          c.io.print('  "New direct message" 같은 등록 카드가 와도 누르지 마세요 (여기서 strict·known 으로 직접 연결합니다)');
          mg = await withSpinner('`안녕` 을 기다리는 중', async () => {
            let found: NclMg | undefined;
            for (let i = 0; i < 36 && !found; i++) {
              if (c.run === defaultRun) await new Promise((r) => setTimeout(r, 5000));
              found = findRelayMg(await nclRows<NclMg>(c, ['messaging-groups', 'list']), c.profile.relayDmPlatformId);
            }
            return found;
          });
          if (!mg) throw new UsageError('3분 동안 공용 봇 DM 대화방이 생기지 않았습니다 — 나노클로 로그(~/nanoclaw/logs/nanoclaw.log)에서 slack-relay 연결을 확인하고 다시 install');
          out.push(`공용 봇 DM 대화방 ${mg.platform_id}`);
        }
        if (mg.unknown_sender_policy !== 'strict') {
          const r = await c.run(c.ncl, ['messaging-groups', 'update', '--id', mg.id, '--unknown-sender-policy', 'strict'], { timeoutMs: 30_000 });
          if (r.code !== 0) throw new UsageError(`strict 로 바꾸기 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
          out.push('unknown_sender_policy strict');
        }
        const gid = c.profile.agentGroupId!;
        const wirings = await nclRows<NclWiringRow>(c, ['wirings', 'list']);
        const w = wirings.find((x) => x.messaging_group_id === mg!.id && x.agent_group_id === gid);
        if (!w) {
          const r = await c.run(c.ncl, ['wirings', 'create', '--messaging-group-id', mg.id, '--agent-group-id', gid, '--sender-scope', 'known'], { timeoutMs: 30_000 });
          if (r.code !== 0) throw new UsageError(`나루 연결(wirings create) 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
          out.push('나루에 연결 (sender_scope known)');
        } else if (w.sender_scope !== 'known') {
          await c.run(c.ncl, ['wirings', 'update', '--id', String(w.id), '--sender-scope', 'known'], { timeoutMs: 30_000 });
          out.push('sender_scope known');
        }
        const dest = destinationFor(await nclRows<NclDest>(c, ['destinations', 'list']), gid, mg.id);
        if (!dest) throw new UsageError(`공용 봇 DM 의 destination 이 없습니다 — ${c.ncl} destinations list`);
        Object.assign(c.profile, { slackDmPlatformId: c.profile.relayDmPlatformId, destination: dest, notifyVia: 'shared', relayDestination: dest });
        await saveProfile(c.profile);
        await mkdir(path.dirname(notifyRouteFile()), { recursive: true, mode: 0o700 });
        await writeFile(notifyRouteFile(), `${JSON.stringify(notifyRouteFor(c.profile), null, 2)}\n`, { mode: 0o600 });
        out.push(`브리핑·충돌 알림 보낼 곳 = 공용 봇 DM (${dest}, instance ${RELAY_INSTANCE})`);
        return out;
      },
    },
    {
      id: 'model', title: '나루 모델 (profile.provider 대로)', kind: 'auto',
      async check(c) {
        if (!c.profile.agentGroupId) return no('나루 그룹이 먼저');
        const f = await nclJson(c, ['groups', 'config', 'get', '--id', c.profile.agentGroupId]);
        const d = (f?.ok ? f.data : {}) as { provider?: string | null; model?: string | null };
        const want = expectedProvider(c.profile);
        const now = d.provider ?? 'claude';
        return now === want && !d.model ? ok(`${now}`) : no(`지금 ${now}${d.model ? ` / ${d.model}` : ''}, 원함 ${want}`);
      },
      plan: (c) => expectedProvider(c.profile) === 'claude'
        ? ['ncl groups config update --provider claude --model "" → groups restart']
        : ['node scripts/naru.ts model use gemini 와 같음: OpenCode 가 설치돼 있어야 함 (없으면 멈추고 설치 명령을 알려 줌)'],
      async apply(c) {
        if (!c.profile.agentGroupId) throw new UsageError('나루 그룹(naru-group 단계)이 먼저입니다');
        const { useModel } = await import('./model.ts');
        return useModel(c.repoRoot, c.profile.provider === 'gemini' ? 'gemini' : 'claude', { profile: c.profile, run: c.run, snapshot: false });
      },
    },
    {
      id: 'naru-exec-env', title: 'naru-exec/.env (토큰·설정 경로)', kind: 'auto',
      async check(c) {
        const f = path.join(c.repoRoot, 'naru-exec/.env');
        if (!existsSync(f)) return no('없음');
        const text = await readFile(f, 'utf8');
        const k = envKeys(text);
        const empty = ['NARU_EXEC_TOKEN', 'NARU_EXEC_REPOS_CONFIG', 'NARU_EXEC_NOTIFY_CONFIG'].filter((x) => !k.get(x));
        if (empty.length) return no(`비어 있음: ${empty.join(', ')}`);
        const repos = envValue(text, 'NARU_EXEC_REPOS_CONFIG');
        if (c.profile.reposConfig && repos !== c.profile.reposConfig) return no(`레포 목록이 ${repos} — profile 은 ${c.profile.reposConfig}`);
        return ok(`토큰 있음 (보지 않음), 레포 목록 ${repos}`);
      },
      plan: (c) => [`naru-exec/.env 를 만들거나 빈 값만 채움: NARU_EXEC_TOKEN(무작위 32바이트 hex), NARU_EXEC_PORT=8790, NARU_EXEC_REPOS_CONFIG=${c.profile.reposConfig ?? DEMO_REPOS}, NARU_EXEC_NOTIFY_CONFIG=${path.join(c.home, '.naru/naru-notify.json')} (권한 600)`,
        ...(c.profile.reposConfig ? [`profile.reposConfig 가 있으므로 NARU_EXEC_REPOS_CONFIG 는 이미 값이 있어도 ${c.profile.reposConfig} 로 바꾼다 → naru-exec 가 등록돼 있으면 재시작`] : [])],
      async apply(c) {
        const f = path.join(c.repoRoot, 'naru-exec/.env');
        const text = existsSync(f) ? await readFile(f, 'utf8') : '';
        const r = fillEnv(text, {
          NARU_EXEC_TOKEN: randomBytes(32).toString('hex'),
          NARU_EXEC_PORT: String(DEFAULT_PORT),
          NARU_EXEC_REPOS_CONFIG: c.profile.reposConfig ?? DEMO_REPOS,
          NARU_EXEC_NOTIFY_CONFIG: path.join(c.home, '.naru/naru-notify.json'),
        });
        let out = r.text;
        const changed = [...r.filled];
        if (c.profile.reposConfig && envValue(out, 'NARU_EXEC_REPOS_CONFIG') !== c.profile.reposConfig) {
          out = setEnvLines(out, { NARU_EXEC_REPOS_CONFIG: c.profile.reposConfig }).text;
          changed.push('NARU_EXEC_REPOS_CONFIG');
        }
        await writeFile(`${f}.tmp`, out, { mode: 0o600 });
        await rename(`${f}.tmp`, f);
        const done = [`채움·바꿈: ${[...new Set(changed)].join(', ') || '없음'} (토큰 값은 출력하지 않음)`];
        if (changed.length && await execServiceLoaded(c.run)) {
          const rs = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/naru.ts'), 'service', 'restart'], { cwd: c.repoRoot, timeoutMs: 60_000 });
          done.push(rs.code === 0 ? 'naru-exec 재시작 (새 설정 적용)' : `⚠️ naru-exec 재시작 실패: ${(rs.stdout + rs.stderr).trim().split('\n').pop()}`);
        }
        return done;
      },
    },
    {
      id: 'notify-config', title: '충돌 알림 설정 ~/.naru/naru-notify.json (이 PC DM 으로)', kind: 'auto',
      async check(c) {
        const f = path.join(c.home, '.naru/naru-notify.json');
        if (!existsSync(f)) return no('없음');
        const want = renderNotifyConfig(JSON.parse(await readFile(path.join(c.repoRoot, 'config/naru-notify.json'), 'utf8')), c.profile);
        return JSON.stringify(JSON.parse(await readFile(f, 'utf8'))) === JSON.stringify(want) ? ok() : no('profile 과 다름');
      },
      plan: () => ['config/naru-notify.json 위에 profile(나노클로 위치·DM·내 Slack id)을 덮어 ~/.naru/naru-notify.json 으로 쓴다'],
      async apply(c) {
        if (!c.profile.slackDmPlatformId) throw new UsageError('나루 DM(slack-dm 단계)이 먼저입니다');
        const want = renderNotifyConfig(JSON.parse(await readFile(path.join(c.repoRoot, 'config/naru-notify.json'), 'utf8')), c.profile);
        const f = path.join(c.home, '.naru/naru-notify.json');
        await mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
        await writeFile(f, `${JSON.stringify(want, null, 2)}\n`, { mode: 0o600 });
        return [`${f} (platformId ${String(want.platformId)})`];
      },
    },
    {
      id: 'repos', title: '동기화 레포 (naru-exec 목록 — 시연 레포 또는 profile.reposConfig)', kind: 'manual',
      async check(c) {
        const cc = await c.run(process.execPath, ['--env-file-if-exists=.env', 'src/cli.ts', 'check-config'], { cwd: path.join(c.repoRoot, 'naru-exec'), timeoutMs: 60_000 });
        if (cc.code !== 0) return no(`naru-exec check-config 실패: ${(cc.stderr || cc.stdout).trim().split('\n').filter((l) => l.trim()).slice(0, 3).join(' / ').slice(0, 300)}`);
        try {
          const names = ((JSON.parse(cc.stdout) as { repos?: { name: string }[] }).repos ?? []).map((r) => r.name);
          return ok(`${names.length}개 (${names.join(', ').slice(0, 100)}) — ${c.profile.reposConfig ?? 'config/repos.demo.json'}`);
        } catch { return no('check-config 출력을 못 읽음'); }
      },
      guide: (c) => c.profile.reposConfig ? [
        `업무 레포 목록 ${c.profile.reposConfig} (저장소 밖, 커밋하지 않음). 형식은 config/repos.demo.json 과 같다:`,
        '  { "root": "~/work", "timeouts": { "fetchSec": 60, "localSec": 15, "totalSec": 300 },',
        '    "repos": { "my-api": { "dir": "my-api", "updateLocal": ["main", "develop"], "default": true } } }',
        '  • 이름(키)은 소문자·숫자·._- (나루에게 부르는 이름), dir 은 root 안 clone 폴더, updateLocal 은 ff 할 로컬 브랜치 (release/1.2 같은 / 도 됨)',
        '  • 커밋 제목을 Slack·모델에 보내지 않으려면 그 레포에 "commitSubjects": false (개수·상태만)',
        '  • git에 없는 로컬 파일(설정 파일 등)이 있어도 동기화하려면 "localFiles": "ignore-untracked" (받아올 파일과 이름이 겹치면 dirty로 멈춤)',
        '1. 레포를 root 아래에 clone 해 둔다 (이미 있으면 그 폴더를 root/dir 로). Bitbucket 인증은 이 맥의 SSH 키·키체인 그대로',
        '   SSH 면 처음 한 번: ssh -T git@bitbucket.org   (사내 서버면 그 주소. 안 하면 Host key verification failed)',
        `2. 확인: cd ${path.join(c.repoRoot, 'naru-exec')} && npm run check-config      # 레포 이름 목록이 나오면 됨`,
        '3. 인증까지 보려면: npm run sync      # fetch 후 updateLocal 브랜치만 ff (작업 중 변경·갈라짐은 건드리지 않음). auth_failed 면 SSH 키·권한',
        '4. 목록을 바꾼 뒤에는: node scripts/naru.ts service restart',
      ] : [
        '이 PC에서 개인 GitHub 비공개 레포에 접근할 수 있게 한 뒤 (gh auth login 또는 SSH 키):',
        `  ${path.join(c.repoRoot, 'scripts/demo-repos-setup.sh')} k7125`,
        '업무 레포로 바꾸려면: node scripts/naru.ts profile set reposConfig ~/.naru/repos.json → setup (docs/setup.md "동기화 레포")',
      ],
      async ask(c) {
        if (!c.profile.reposConfig) {
          const r = await withSpinner('시연 레포(개인 GitHub 비공개 3개) 받는 중', () => c.run('bash', [path.join(c.repoRoot, 'scripts/demo-repos-setup.sh'), 'k7125'], { cwd: c.repoRoot, timeoutMs: 600_000 }));
          if (r.code !== 0) throw new UsageError(`시연 레포 받기 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()} — 시연 레포 접근 권한이 없으면 install 을 다시 해서 "내 업무 레포"를 고르세요`);
          return ['시연 레포 3개'];
        }
        const cc = await c.run(process.execPath, ['--env-file-if-exists=.env', 'src/cli.ts', 'check-config'], { cwd: path.join(c.repoRoot, 'naru-exec'), timeoutMs: 60_000 });
        c.io.print(`  레포 목록 ${c.profile.reposConfig} 검사 결과:`);
        for (const l of (cc.stderr || cc.stdout).trim().split('\n').slice(0, 8)) c.io.print(`    ${l}`);
        c.io.print(`  목록 파일을 고친 뒤 다시 install 하세요 (형식: config/repos.demo.json)`);
        return [];
      },
    },
    {
      id: 'naru-exec-service', title: hostPlatform() === 'linux' ? 'naru-exec 상시 서비스 (systemd 사용자 유닛)' : 'naru-exec 상시 서비스 (LaunchAgent)', kind: 'auto',
      async check(c) {
        if (!(await execServiceLoaded(c.run))) return no('등록 안 됨');
        return (await probe(DEFAULT_PORT)).kind === 'auth_required' ? ok('running, 401') : no('응답 없음');
      },
      plan: () => ['node scripts/naru.ts service install (설정이 바뀌었으면 restart)'],
      async apply(c) {
        const already = await execServiceLoaded(c.run);
        const r = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/naru.ts'), 'service', already ? 'restart' : 'install'], { cwd: c.repoRoot, timeoutMs: 60_000 });
        if (r.code !== 0) throw new UsageError(`service ${already ? 'restart' : 'install'} 실패:\n${(r.stdout + r.stderr).trim()}`);
        return [(r.stdout.trim().split('\n').pop() ?? '').trim()];
      },
    },
    {
      id: 'n8n-credentials', title: 'n8n 자격 증명 4개 (이름 그대로 — 구글 로그인 포함)', kind: 'manual',
      async check(c) {
        const tmp = `/tmp/naru-setup-creds-${process.pid}.json`;
        const r = await c.run('docker', ['exec', N8N, 'n8n', 'export:credentials', '--all', `--output=${tmp}`], { timeoutMs: 120_000 });
        if (r.code !== 0) {
          // 자격 증명이 하나도 없으면 n8n 이 오류로 끝난다
          if (/No credentials found/i.test(r.stdout + r.stderr)) return no(`없음: ${REQUIRED_CREDENTIALS.map((x) => x.name).join(', ')}`);
          return no(`n8n 에서 목록을 못 읽음: ${(r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 200) ?? ''}`);
        }
        const cat = await c.run('docker', ['exec', N8N, 'cat', tmp]);
        await c.run('docker', ['exec', N8N, 'rm', '-f', tmp]);
        let list: unknown;
        try { list = JSON.parse(cat.stdout); } catch { return no('목록 형식을 못 읽음'); }
        const req = requiredCredentials(c.profile);
        const g = credentialGaps(list, req); // 이름·종류만 본다 (값은 암호화돼 있고 쓰지 않음)
        if (g.dup.length) return no(`같은 이름이 둘 이상: ${g.dup.join(', ')} — 하나만 남길 것`);
        if (g.missing.length) return no(`없음: ${g.missing.join(', ')}`);
        if (c.state['google-imported'] && !c.state['google-login']) return no('Google Calendar account: n8n 화면에서 Sign in with Google 을 아직 안 함');
        return ok(`${req.length}개 모두 있음`);
      },
      guide: (c) => [
        'n8n(http://localhost:5678) → Overview → Credentials → Create credential. **이름을 그대로** (워크플로를 가져올 때 이름으로 연결됨):',
        ...requiredCredentials(c.profile).map((x) => `  • ${x.name}  — ${x.how}`),
        '토큰 값 복사 (화면에 안 보이게, 붙여 넣은 뒤 클립보드 비우기):',
        `  sed -n 's/^NARU_EXEC_TOKEN=//p' ${path.join(c.repoRoot, 'naru-exec/.env')} | tr -d '\\n' | ${clipboardCmd()}`,
        `  sed -n 's/^N8N_MCP_TOKEN=//p' ${path.join(c.repoRoot, '.env')} | tr -d '\\n' | ${clipboardCmd()}`,
        `  sed -n 's/^SLACK_BOT_TOKEN=//p' ${path.join(c.nanoclawDir, '.env')} | tr -d '\\n' | ${clipboardCmd()}     # naru-slack-bot (이 PC 앱 xoxb-)`,
        `  ${clipboardClearCmd()}`,
        '구글 OAuth: Google Cloud 콘솔(naru-ai 프로젝트) → 사용자 인증 정보의 웹 클라이언트 ID·비밀번호. 리디렉션 URI 는 집 맥과 같은 localhost 라 그대로 된다',
        '  비밀번호가 가려져 안 보이면 그 클라이언트 화면에서 "Add secret"으로 새로 만들고 복사 (기존 비밀번호는 집 맥이 계속 씀 — 지우지 않음)',
        '  Sign in 에서 인증서 오류(certificate)가 나면: node scripts/naru.ts profile set caCert ~/.naru/corp-ca.pem → setup (n8n 에 회사 인증서)',
      ],
      async ask(c) {
        const out: string[] = [];
        const list: CredentialInput[] = [];
        const execToken = await envSecret(path.join(c.repoRoot, 'naru-exec/.env'), 'NARU_EXEC_TOKEN');
        const mcpToken = await envSecret(path.join(c.repoRoot, '.env'), 'N8N_MCP_TOKEN');
        if (!execToken || !mcpToken) throw new UsageError('naru-exec/.env·.env 의 토큰이 없습니다 — env·naru-exec-env 단계가 먼저');
        list.push(bearer('naru-exec-bearer', execToken), bearer('naru-mcp-bearer', mcpToken));
        const ncEnv = path.join(c.nanoclawDir, '.env');
        if (isShared(c.profile)) {
          const relay = await envSecret(ncEnv, 'SLACK_BOT_TOKEN_RELAY');
          if (relay) list.push(bearer('naru-relay-bot', relay));
        } else {
          const bot = await envSecret(ncEnv, 'SLACK_BOT_TOKEN');
          if (bot) list.push(slackBot(bot));
        }
        await withSpinner('n8n 자격 증명 넣는 중', () => importCredentials(c.run, list, c.pipe));
        out.push(`자동으로 넣음: ${list.map((x) => x.name).join(', ')} (값은 .env 에서 바로, 출력 안 함)`);

        if (!c.state['google-imported']) {
          for (const g of [
            '구글 캘린더 연결 — 받은 OAuth 클라이언트 ID·비밀번호를 붙여 넣습니다 (담당자가 따로 전달한 값):',
          ]) c.io.print(`  ${g}`);
          const clientId = await askValue(c.io, '  클라이언트 ID', { check: clientIdProblem });
          const clientSecret = await askValue(c.io, '  클라이언트 비밀번호 (화면에 안 보임)', { secret: true, check: (v) => (v.length >= 10 ? undefined : '너무 짧음') });
          await importCredentials(c.run, [googleCalendar(clientId, clientSecret)], c.pipe);
          await saveState(c, 'google-imported');
          out.push('Google Calendar account (클라이언트 ID·비밀번호)');
        }
        if (!c.state['google-login']) {
          for (const g of [
            '이제 브라우저에서 구글 로그인을 한 번 합니다:',
            '  1. http://localhost:5678 → 왼쪽 Overview → Credentials → "Google Calendar account" 열기',
            '  2. "Sign in with Google" → 나루 데모 캘린더를 만든 구글 계정 선택',
            '  3. "확인되지 않은 앱" 화면이 나오면: 고급 → naru-ai(으)로 이동 → 캘린더 권한 허용 (담당자 테스트 앱이라 나오는 화면)',
            '  4. "Account connected" 가 보이면 창을 닫는다 (Save 는 안 눌러도 됨)',
            '  ⚠️ 구글 테스트 앱이라 7일마다 다시 로그인해야 합니다 (같은 화면에서 Sign in 다시)',
          ]) c.io.print(`  ${g}`);
          await pause(c.io, 'Account connected 를 봤으면 Enter');
          await saveState(c, 'google-login');
          out.push('구글 로그인 기록');
        }
        return out;
      },
    },
    {
      id: 'n8n-datatable', title: 'n8n 데이터 테이블 naru_conflicts (열 key)', kind: 'manual', confirmable: true,
      async check(c) { return c.state['n8n-datatable'] ? ok(`기록 ${c.state['n8n-datatable']}`) : no(); },
      guide: () => [
        'n8n → Overview → Data tables → Create → 이름 naru_conflicts → 열 하나: key (String)',
        '  (watch-conflicts 가 이미 알린 겹침을 이 이름으로 찾는다)',
        '끝나면: node scripts/naru.ts setup done n8n-datatable',
      ],
      async ask(c) {
        if (!c.n8n) {
          c.io.print('  n8n 에 로그인해서 데이터 테이블을 만듭니다 (n8n-owner 단계에서 정한 계정)');
          const email = await askValue(c.io, '  n8n 로그인 이메일', { check: emailProblem });
          const password = await askValue(c.io, '  n8n 비밀번호 (화면에 안 보임)', { secret: true });
          c.n8n = await login(email, password);
        }
        const made = await ensureDataTable(c.n8n, 'naru_conflicts', ['key']);
        await saveState(c, 'n8n-datatable');
        return [made ? '데이터 테이블 naru_conflicts (열 key)' : '데이터 테이블 naru_conflicts 이미 있음'];
      },
    },
    {
      id: 'workflows', title: 'n8n 워크플로 가져오기 (이 PC 캘린더로) · 게시', kind: 'auto',
      async check(c) {
        const files = (await readdir(path.join(c.repoRoot, 'n8n/workflows'))).filter((f) => f.endsWith('.json'));
        const repo = await Promise.all(files.map(async (f) => JSON.parse(await readFile(path.join(c.repoRoot, 'n8n/workflows', f), 'utf8')) as { id: string; active?: boolean; name: string }));
        const all = idsFromList((await c.run('docker', ['exec', N8N, 'n8n', 'list:workflow', '--onlyId'], { timeoutMs: 120_000 })).stdout);
        const active = idsFromList((await c.run('docker', ['exec', N8N, 'n8n', 'list:workflow', '--active=true', '--onlyId'], { timeoutMs: 120_000 })).stdout);
        const missing = repo.filter((w) => !all.includes(w.id)).map((w) => w.name);
        const unpublished = repo.filter((w) => w.active && !active.includes(w.id)).map((w) => w.name);
        if (missing.length) return no(`없음 ${missing.length}개: ${missing.slice(0, 4).join(', ')}${missing.length > 4 ? ' …' : ''}`);
        if (unpublished.length) return no(`게시 안 됨: ${unpublished.join(', ')}`);
        return ok(`${repo.length}개, 게시 ${repo.filter((w) => w.active).length}개`);
      },
      plan: (c) => [`저장소 워크플로 전부를 profile 값(캘린더 ${c.profile.calendarId ? '나루 데모 2' : '—'})으로 바꿔 가져오기 → active 인 것만 게시 → n8n 재시작`,
        '자격 증명 4개·데이터 테이블이 먼저 있어야 이름으로 연결된다'],
      async apply(c) {
        if (!c.profile.calendarId) throw new UsageError('calendar 단계가 먼저입니다 (집 맥 캘린더로 가져오면 알림이 두 번 옴)');
        const tmp = await mkdtemp(path.join(os.tmpdir(), 'naru-setup-wf-'));
        try {
          const pub: string[] = [];
          let replaced = 0;
          for (const f of (await readdir(path.join(c.repoRoot, 'n8n/workflows'))).filter((x) => x.endsWith('.json'))) {
            const r = renderWorkflow(await readFile(path.join(c.repoRoot, 'n8n/workflows', f), 'utf8'), c.profile);
            replaced += r.replaced;
            await writeFile(path.join(tmp, f), r.text, { mode: 0o600 });
            const j = JSON.parse(r.text) as { id?: string; active?: boolean };
            if (j.id && j.active) pub.push(j.id);
          }
          const res = await importAndPublish(c.run, tmp, pub, `naru-setup-${process.pid}`);
          const out = [`캘린더·Slack id ${replaced}곳 바꿔 가져옴, 게시 ${pub.length - res.failed.length}/${pub.length}`];
          if (res.failed.length) out.push(`⚠️ 게시 실패: ${res.reasons.join(' / ')} — n8n 화면에서 Publish`);
          const rs = await c.run('docker', ['compose', 'restart', 'n8n'], { cwd: c.repoRoot, timeoutMs: 180_000 });
          out.push(rs.code === 0 && (await waitN8nHealthy()) ? 'n8n 재시작·응답 확인' : '⚠️ n8n 재시작 확인 필요');
          return out;
        } finally {
          await rm(tmp, { recursive: true, force: true });
        }
      },
    },
    {
      id: 'mcp', title: '나루 → n8n MCP 연결 (OneCLI 토큰 주입)', kind: 'auto',
      async check(c) {
        if (!c.profile.agentGroupId) return no('나루 그룹이 먼저');
        const f = await nclJson(c, ['groups', 'config', 'get', '--id', c.profile.agentGroupId]);
        if (!groupHasMcp(f?.data)) return no('나루 그룹에 MCP 서버(n8n) 없음');
        return c.state.mcp ? ok('MCP 서버 있음, OneCLI 토큰 연결 기록') : no('MCP 서버 있음 — OneCLI 토큰 연결 기록 없음');
      },
      plan: (c) => [
        'OneCLI 비밀값 n8n-mcp (host.docker.internal, /mcp/naru 만, Authorization: Bearer — 값은 .env 의 N8N_MCP_TOKEN 을 600 임시 파일로만)',
        `OneCLI 에이전트(identifier ${c.profile.agentGroupId ?? '<그룹 id>'})에 붙이기 → ncl groups config add-mcp-server --name n8n --url ${MCP_URL} (토큰 머리말 없음) → 그룹 재시작`,
        '이미 된 것은 건너뜀 (11/13 집 맥에서 손으로 한 순서와 같음)',
      ],
      async apply(c) {
        if (!c.profile.agentGroupId) throw new UsageError('나루 그룹(naru-group 단계)이 먼저입니다');
        const token = await envSecret(path.join(c.repoRoot, '.env'), 'N8N_MCP_TOKEN');
        if (!token) throw new UsageError('.env 의 N8N_MCP_TOKEN 이 비어 있습니다 (env 단계)');
        // 나노클로 설치가 onecli 를 ~/.local/bin 에 넣는다 — 새 터미널이 아니면 PATH 에 없을 수 있음
        const local = path.join(c.home, '.local/bin/onecli');
        const bin = (await c.run('onecli', ['version'])).code === 0 ? 'onecli' : existsSync(local) ? local : 'onecli';
        let done: string[];
        try {
          done = await connectMcp(c.run, { ncl: c.ncl, groupId: c.profile.agentGroupId, groupName: '나루', mcpToken: token, onecli: bin });
        } catch (e) {
          throw new UsageError(`${(e as Error).message}\n  손으로 하려면 docs/setup.md 의 "mcp 손으로" (onecli secrets create → agents list → attach-secret → add-mcp-server)`);
        }
        await saveState(c, 'mcp');
        return done;
      },
    },
    {
      id: 'briefing', title: '지시문 복사·아침 브리핑 예약', kind: 'auto',
      async check(c) {
        const s = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/briefing.ts'), 'sync', '--dry-run'], { cwd: c.repoRoot });
        if (s.code !== 0 || /^(created|updated)\s/m.test(s.stdout)) return no('지시문이 그룹 폴더와 다름');
        const t = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/briefing.ts'), 'status'], { cwd: c.repoRoot });
        if (t.code !== 0 || !/morning-briefing-/.test(t.stdout)) return no('예약 작업 없음');
        // 내 브리핑 설정은 확인 조건에 넣지 않는다: 이미 설치한 PC(회사 맥 등)에서 setup 을 다시 돌려도 브리핑이 basic 으로 바뀌지 않게.
        // 새 PC 는 위 조건으로 apply 가 돌며 그때 template use 가 만든다 (이미 있으면 그대로)
        return ok(`sync 같음, 예약 작업 있음, 내 브리핑 ${existsSync(myBriefingFile(c)) ? '설정 있음' : '설정 없음(= full)'}`);
      },
      plan: (c) => [
        ...(existsSync(path.join(c.repoRoot, 'data/mock/menu/weekly-menu.png')) ? [] : ['시연용 식단표 PNG 가 없어서 먼저 만든다 (scripts/make-menu-png.sh — Google Chrome 필요)']),
        `node scripts/briefing.ts sync → install-task (평일 08:30, 이 PC DM 으로) → template use ${briefingTemplateOf(c)} (내 브리핑 시작 템플릿, 이미 있으면 그대로) → ncl groups restart`,
      ],
      async apply(c) {
        const out: string[] = [];
        // 식단표 PNG 는 커밋하지 않는 생성 파일 → 새 PC 에서는 처음에 만든다 (Google Chrome headless)
        const menuMissing = !existsSync(path.join(c.repoRoot, 'data/mock/menu/weekly-menu.png'));
        for (const args of [menuMissing ? ['sync', '--regen'] : ['sync'], ['install-task']]) {
          const r = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/briefing.ts'), ...args], { cwd: c.repoRoot, timeoutMs: 120_000 });
          if (r.code !== 0 && !(args[0] === 'install-task' && /이미|already/.test(r.stdout + r.stderr))) throw new UsageError(`briefing.ts ${args[0]} 실패:\n${(r.stdout + r.stderr).trim()}`);
          out.push(`briefing.ts ${args[0]}`);
        }
        const tpl = briefingTemplateOf(c);
        const tr = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/briefing.ts'), 'template', 'use', tpl], { cwd: c.repoRoot });
        if (tr.code !== 0) throw new UsageError(`briefing.ts template use ${tpl} 실패:\n${(tr.stdout + tr.stderr).trim()}`);
        out.push(`내 브리핑 설정: ${tr.stdout.trim().split('\n')[0]}`);
        if (c.profile.agentGroupId) await c.run(c.ncl, ['groups', 'restart', '--id', c.profile.agentGroupId]);
        out.push('나루 그룹 재시작');
        return out;
      },
    },
    {
      id: 'seed-meetings', title: '회의 다이어트 시연용 회의 (n8n seed-meetings, 지난 4주)', kind: 'auto',
      async check(c) { return c.state['seed-meetings'] ? ok(`기록 ${c.state['seed-meetings']}`) : no(); },
      plan: (c) => [`docker exec naru-n8n n8n execute --id=${SEED_MEETINGS_ID} (MODE reset: 이 PC 캘린더의 지난 4주에 가짜 회의 57개, [나루 시드] 표시만 지우고 넣음 — 오늘 이후에는 안 넣음${c.profile.calendarId ? '' : ', ⚠️ calendarId 없음'})`],
      async apply(c) {
        // n8n execute 는 코드 노드용 작업 실행기(broker)를 따로 띄운다 → 떠 있는 n8n 과 포트(5679)가 겹치지 않게 다른 포트로 (2.47.3 commands/execute.js)
        const r = await c.run('docker', ['exec', '-e', 'N8N_RUNNERS_BROKER_PORT=5690', N8N, 'n8n', 'execute', `--id=${SEED_MEETINGS_ID}`], { timeoutMs: 600_000 });
        if (r.code !== 0) throw new UsageError(`seed-meetings 실행 실패: ${(r.stderr || r.stdout).trim().split('\n').filter(Boolean).pop()?.slice(0, 200) ?? ''} — 구글 로그인(n8n 자격 증명)을 확인하고 다시. n8n 화면에서 seed-meetings 를 열어 Execute workflow 해도 됨`);
        await saveState(c, 'seed-meetings');
        return ['시연용 회의 넣음 (회의 분석해줘 로 확인)'];
      },
    },
    {
      id: 'google-relogin', title: '구글 로그인 날짜 기록 (7일 만료 경고용)', kind: 'auto',
      async check() {
        try { return JSON.parse(await readFile(path.join(os.homedir(), '.naru/state.json'), 'utf8')).googleReloginAt ? ok() : no(); } catch { return no(); }
      },
      plan: () => ['n8n 자격 증명을 방금 만들었으므로 지금 시각을 기록 (node scripts/naru.ts mark google-relogin)'],
      async apply(c) {
        const r = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/naru.ts'), 'mark', 'google-relogin'], { cwd: c.repoRoot });
        return [r.stdout.trim()];
      },
    },
  ];
}

// ---------- 실행 ----------

async function readState(): Promise<Record<string, string>> {
  try { return JSON.parse(await readFile(stateFile(), 'utf8')) as Record<string, string>; } catch { return {}; }
}

export async function loadInstallConfig(repoRoot: string): Promise<InstallConfig> {
  return JSON.parse(await readFile(path.join(repoRoot, 'config/install.json'), 'utf8')) as InstallConfig;
}

export async function buildCtx(repoRoot: string, run: Runner, extra: Partial<Pick<Ctx, 'io' | 'interactive' | 'pipe'>> = {}): Promise<Ctx> {
  const profile = readProfileSync();
  const home = os.homedir();
  const nanoclawDir = expandHome(profile.nanoclawDir ?? '~/nanoclaw', home);
  return { repoRoot, run, home, profile, state: await readState(), nanoclawDir, ncl: path.join(nanoclawDir, 'bin/ncl'), install: await loadInstallConfig(repoRoot), ...extra };
}

async function ask(q: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(q)).trim().toLowerCase() === 'yes'; } finally { rl.close(); }
}

export interface SetupRun { lines: string[]; stoppedAt?: string; allDone: boolean; restartWithCa?: boolean }

export interface SetupOptions { statusOnly: boolean; yes: boolean; confirm?: (q: string) => Promise<boolean>; io?: IO; interactive?: Interactive; pipe?: Ctx['pipe']; skipDoctor?: boolean }

export async function runSetup(repoRoot: string, opts: SetupOptions, run: Runner = defaultRun, print: (s: string) => void = console.log): Promise<SetupRun> {
  const c = await buildCtx(repoRoot, run, { io: opts.io, interactive: opts.interactive, pipe: opts.pipe });
  const lines: string[] = [];
  const out = (s: string) => { lines.push(s); print(s); };
  if (!c.profile.name && !opts.statusOnly) {
    throw new UsageError(`이 PC의 profile 에 name 이 없습니다 (${profileFile()}).\n  집 맥(시연 기준)에서는 setup 을 쓰지 않습니다. 새 PC면: node scripts/naru.ts profile set name <이름>`);
  }
  const all = steps();
  for (let i = 0; i < all.length; i++) {
    const s = all[i]!;
    const n = `${String(i + 1).padStart(2)}/${all.length}`;
    if (s.applies && !s.applies(c)) { out(`➖ ${n} ${s.title} — 이 PC 는 해당 없음 (${isShared(c.profile) ? '공용 봇만' : 'PC별 Slack 앱'})`); continue; }
    let r: Result;
    try { r = await s.check(c); } catch (e) { r = no(`확인 중 오류: ${(e as Error).message}`); }
    if (r.done) { out(`✅ ${n} ${s.title}${r.detail ? ` — ${r.detail}` : ''}`); continue; }
    out(`⬜ ${n} ${s.title}${r.detail ? ` — ${r.detail}` : ''}`);
    if (opts.statusOnly) continue;
    if (s.kind === 'manual' && c.io && s.ask) {
      // install: 이 터미널에서 묻고 대신 한다 → 다시 확인 → 다음 단계로
      out('');
      let done: string[];
      try { done = await s.ask(c as Ctx & { io: IO }); } catch (e) {
        if (e instanceof NeedCaRestart) { out('  ↻ 회사 HTTPS 검사 망 — 회사 인증서를 넣고 이어서 다시 시작합니다'); return { lines, stoppedAt: s.id, allDone: false, restartWithCa: true }; }
        out(`  ❌ ${(e as Error).message}`);
        out('  고친 뒤 다시: node scripts/naru.ts install   (된 단계는 ✅ 로 지나감)');
        return { lines, stoppedAt: s.id, allDone: false };
      }
      // ask 가 profile·기록 파일을 바꿨으니 파일에서 다시 읽는다
      c.profile = readProfileSync();
      c.state = await readState();
      for (const d of done) out(`    → ${d}`);
      let again: Result;
      try { again = await s.check(c); } catch (e) { again = no((e as Error).message); }
      if (!again.done) { out(`  ⚠️ 아직 안 됨: ${again.detail ?? ''}`); out('  다시: node scripts/naru.ts install'); return { lines, stoppedAt: s.id, allDone: false }; }
      out(`  ✅ ${s.title}`);
      continue;
    }
    if (s.kind === 'manual') {
      out('');
      out('  할 일 (사람):');
      for (const g of s.guide?.(c) ?? []) out(`    ${g}`);
      out('');
      out('  끝나면 다시: node scripts/naru.ts setup');
      return { lines, stoppedAt: s.id, allDone: false };
    }
    out('  할 일 (자동):');
    for (const p of s.plan?.(c) ?? []) out(`    • ${p}`);
    const go = opts.yes || (opts.confirm ? await opts.confirm('  진행할까요? (yes 입력) ') : await ask('  진행할까요? (yes 입력) '));
    if (!go) { out('  그만둠'); return { lines, stoppedAt: s.id, allDone: false }; }
    let done: string[];
    try { done = await withSpinner(`${s.title} …`, () => s.apply!(c)); } catch (e) {
      out(`  ❌ ${(e as Error).message}`);
      return { lines, stoppedAt: s.id, allDone: false };
    }
    for (const d of done) out(`    → ${d}`);
    let again: Result;
    try { again = await s.check(c); } catch (e) { again = no((e as Error).message); }
    if (!again.done) { out(`  ⚠️ 아직 안 됨: ${again.detail ?? ''} — 위 내용을 보고 다시 setup`); return { lines, stoppedAt: s.id, allDone: false }; }
    out(`  ✅ ${s.title}`);
  }
  if (opts.statusOnly) return { lines, allDone: lines.every((l) => l.startsWith('✅') || l.startsWith('➖')) };
  if (opts.skipDoctor) return { lines, allDone: true };
  out('');
  out('--- doctor --mcp ---');
  const d = summarize(await doctor(repoRoot, { mcp: true }, run), { compact: true, moreHint: 'node scripts/naru.ts doctor --mcp --all' });
  out(d.text);
  out('');
  if (isShared(c.profile)) {
    out(`마지막 확인 (회사 Slack "${c.install.sharedBotName}" DM): "안녕" → "오늘 일정 알려줘" → "회의 분석해줘"(차트) → "지금 아침 루틴 실행" → "내 브리핑 설정 보여줘"`);
    out('  → 나루 데모 캘린더에 "[나루]" 일정을 하나 잡아 달라고 한 뒤 겹치는 회의를 만들면 1분 안에 버튼 카드');
  } else {
    out('마지막 확인 (Slack, 이 PC 나루 앱 DM): "나루 안녕" → "오늘 일정 알려줘"(나루 데모 2) → "지금 아침 루틴 실행" → 나루 데모 2에 [나루] 일정과 겹치는 회의 → 1분 안에 버튼 카드');
  }
  return { lines, allDone: d.failed === 0 };
}

export async function setupMain(repoRoot: string, args: string[]) {
  if (args[0] === 'done') {
    const id = args[1];
    const ids = steps().filter((s) => s.confirmable).map((s) => s.id);
    if (!id || !ids.includes(id)) throw new UsageError(`setup done <${ids.join(' | ')}>`);
    const st = await readState();
    st[id] = new Date().toISOString();
    await mkdir(path.dirname(stateFile()), { recursive: true, mode: 0o700 });
    await writeFile(stateFile(), `${JSON.stringify(st, null, 2)}\n`, { mode: 0o600 });
    console.log(`기록: ${id} 끝냄 → ${stateFile()}\n다음: node scripts/naru.ts setup`);
    return;
  }
  const statusOnly = args[0] === 'status';
  const rest = statusOnly ? args.slice(1) : args;
  const unknown = rest.filter((a) => a !== '--yes');
  if (unknown.length) throw new UsageError('사용법: node scripts/naru.ts setup [--yes] | setup status | setup done <단계>');
  requireHost();
  const r = await runSetup(repoRoot, { statusOnly, yes: rest.includes('--yes') });
  if (!r.allDone) process.exitCode = 1;
}
