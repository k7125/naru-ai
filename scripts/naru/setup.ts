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
import { type Runner, defaultRun, doctor, parseNcl, summarize, waitN8nHealthy } from './doctor.ts';
import { preflight } from './preflight.ts';
import { type Profile, expectedProvider, profileFile, readProfileSync, renderNotifyConfig, renderWorkflow, validateProfile } from './profile.ts';
import { importAndPublish } from './rollback.ts';
import { setEnvLines } from './model.ts';
import { applyCa, caGaps, caState, defaultPemPath, exportKeychainPem, isInterception, probeNodeTls } from './corp-ca.ts';
import { DEFAULT_PORT, UsageError, paths as execPaths, probe } from './service.ts';

const N8N = 'naru-n8n';
const expandHome = (p: string, home = os.homedir()) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);
export const stateFile = () => path.join(os.homedir(), '.naru', 'setup-state.json');

export const REQUIRED_CREDENTIALS = [
  { name: 'Google Calendar account', type: 'googleCalendarOAuth2Api', how: 'Google Calendar OAuth2 API — 집 맥과 같은 Google Cloud OAuth 클라이언트 ID·비밀번호, Sign in with Google (나루 데모 2가 있는 개인 계정)' },
  { name: 'naru-slack-bot', type: 'slackApi', how: 'Slack API — 이 PC 나루 앱의 Bot User OAuth Token (xoxb-…)' },
  { name: 'naru-exec-bearer', type: 'httpBearerAuth', how: 'Bearer Auth — naru-exec/.env 의 NARU_EXEC_TOKEN 값' },
  { name: 'naru-mcp-bearer', type: 'httpBearerAuth', how: 'Bearer Auth — .env 의 N8N_MCP_TOKEN 값' },
] as const;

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

export function credentialGaps(exported: unknown): { missing: string[]; dup: string[] } {
  const list = (Array.isArray(exported) ? exported : []) as { name?: string; type?: string }[];
  const missing: string[] = [];
  const dup: string[] = [];
  for (const c of REQUIRED_CREDENTIALS) {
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
}

export interface Result { done: boolean; detail?: string }
export interface Step {
  id: string;
  title: string;
  kind: 'auto' | 'manual';
  check(c: Ctx): Promise<Result>;
  plan?(c: Ctx): string[]; // auto: 무엇을 할지
  apply?(c: Ctx): Promise<string[]>; // auto: 하고 나서 한 일
  guide?(c: Ctx): string[]; // manual: 사람이 할 일
  confirmable?: boolean; // 기계로 확인 못 해 setup done <id> 로 끝냄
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
    },
    {
      id: 'git-hooks', title: 'naru-ai 커밋 훅 (gitleaks)', kind: 'auto',
      async check(c) {
        const r = await c.run('git', ['-C', c.repoRoot, 'config', '--get', 'core.hooksPath']);
        return r.stdout.trim() === '.githooks' ? ok() : no();
      },
      plan: () => ['git config core.hooksPath .githooks  (이 PC에서 커밋하지 않으면 영향 없음. gitleaks 가 없으면 커밋이 막힘 → brew install gitleaks)'],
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
    },
    {
      id: 'calendar', title: '이 PC용 데모 캘린더 ("나루 데모 2")', kind: 'manual',
      async check(c) { return c.profile.calendarId ? ok(c.profile.calendarId.replace(/^(.{8}).*(@.*)$/, '$1…$2')) : no(); },
      guide: () => [
        '1. calendar.google.com (집 맥과 같은 개인 계정) → 다른 캘린더 + → 새 캘린더 만들기 → 이름 "나루 데모 2"',
        '2. 그 캘린더 설정 → "캘린더 통합" → 캘린더 ID (…@group.calendar.google.com) 복사',
        '3. node scripts/naru.ts profile set calendarId <복사한 ID>',
        '   (집 맥의 "나루 데모"와 따로 두는 이유: 같은 캘린더를 두 PC가 보면 충돌·10분 전 알림이 두 번씩 온다)',
      ],
    },
    {
      id: 'slack-app', title: '이 PC용 Slack 앱 (naru-dev 워크스페이스)', kind: 'manual', confirmable: true,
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
      id: 'nanoclaw', title: '나노클로 설치 (집 맥과 같은 커밋 + 설치 마법사)', kind: 'manual',
      async check(c) {
        if (!existsSync(path.join(c.nanoclawDir, '.git'))) return no(`${c.nanoclawDir} 없음`);
        const want = commitFromTag(JSON.parse(await readFile(path.join(c.repoRoot, 'config/versions.json'), 'utf8')).nanoclaw?.tag);
        const head = (await c.run('git', ['-C', c.nanoclawDir, 'rev-parse', 'HEAD'])).stdout.trim();
        // 고정 커밋이 HEAD 이거나 그 조상이면 통과 (마법사가 그 위에 setup: apply … 커밋을 더 만들 수 있음)
        const onPin = !want || head.startsWith(want) || (await c.run('git', ['-C', c.nanoclawDir, 'merge-base', '--is-ancestor', want, 'HEAD'])).code === 0;
        if (!onPin) return no(`커밋 ${head.slice(0, 9)} — 고정값 ${want} 이 이력에 없음`);
        if (!existsSync(c.ncl)) return no('bin/ncl 없음 (마법사가 아직 안 끝남)');
        const list = await c.run('launchctl', ['list']);
        if (!/com\.nanoclaw/.test(list.stdout)) return no('나노클로 서비스(com.nanoclaw*) 없음');
        return ok(`커밋 ${head.slice(0, 9)}${want && !head.startsWith(want) ? ` (고정값 ${want} 위에 로컬 커밋 더 있음)` : ''}, 서비스 등록됨`);
      },
      guide: (c) => {
        return [
          '1. 나노클로는 개인 비공개 저장소에서 받는다 (집 맥 고정 커밋 9cceb160 = upstream df750f67 + 집 맥 로컬 커밋 setup: apply add-onecli·add-opencode 라 upstream 에 없음, docs/setup.md S-3)',
          '     집 맥에서 한 번: git -C ~/nanoclaw push naru HEAD:refs/heads/main && git -C ~/nanoclaw push naru v2026.11.0-beta.1',
          `2. git clone https://github.com/k7125/naru-nanoclaw.git ${c.nanoclawDir} && git -C ${c.nanoclawDir} checkout -b naru 9cceb160`,
          '   회사 HTTPS 검사 망이면(Node 접속이 SELF_SIGNED_CERT_IN_CHAIN) 먼저: security find-certificate -a -p /Library/Keychains/System.keychain > ~/.naru/corp-ca.pem && export NODE_EXTRA_CA_CERTS=~/.naru/corp-ca.pem',
          `3. cd ${c.nanoclawDir} && bash nanoclaw.sh   — 마법사에서:`,
          '     런타임 Docker / 모델: provider=claude 면 Anthropic API 키, gemini 면 Anthropic 은 건너뛰고 뒤의 model 단계에서',
          '     채널 Slack: 방금 만든 앱의 xoxb-·xapp- 토큰 / 첫 에이전트 이름 "나루", 폴더 naru (물으면)',
          '     owner 등록: 내 Slack 계정 (처음 DM 을 보내라고 하면 이 PC 나루 앱에 DM)',
          '4. 등록 카드가 오면 Reject 만 누른다 (CLAUDE.md 보안 원칙)',
          '5. 다시: node scripts/naru.ts setup',
        ];
      },
    },
    {
      id: 'corp-ca', title: '회사 HTTPS 검사 대응 (회사 루트 인증서 → 나노클로 서비스·n8n)', kind: 'auto',
      async check(c) {
        if (!c.profile.caCert) {
          const t = await probeNodeTls(c.run);
          if (t.ok) return ok('해당 없음 (Node 로 바깥 HTTPS 정상)');
          return isInterception(t.code) ? no(`회사 HTTPS 검사 있음 (${t.code})`) : no(`Node 바깥 접속 실패: ${t.code} — preflight·프록시 확인`);
        }
        const pem = expandHome(c.profile.caCert, c.home);
        const t = await probeNodeTls(c.run, pem);
        if (!t.ok) return no(`이 인증서로도 Node 접속 실패: ${t.code}`);
        const gaps = caGaps(await caState(c.run, c.repoRoot, pem, c.home), pem);
        return gaps.length ? no(gaps.join(' / ')) : ok(`${c.profile.caCert} — 로그인 LaunchAgent·나노클로 서비스·n8n 적용됨`);
      },
      plan: (c) => [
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
          const t0 = await probeNodeTls(c.run);
          if (!isInterception(t0.code)) throw new UsageError(`회사 HTTPS 검사로 보이지 않습니다 (${t0.code ?? '정상'}). 프록시·방화벽이면 preflight 를 보세요`);
          const pem = defaultPemPath(c.home);
          await mkdir(path.dirname(pem), { recursive: true, mode: 0o700 });
          const n = await exportKeychainPem(c.run, pem, c.home);
          const t = await probeNodeTls(c.run, pem);
          if (!t.ok) throw new UsageError(`키체인 인증서 ${n}개로도 Node 접속 실패 (${t.code}). 회사 루트 인증서 파일을 IT 에서 받아 profile set caCert <경로.pem>`);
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
      plan: () => ['ncl groups list 에서 나루 그룹(folder naru, 없으면 이름 "나루")이 하나면 그 id·폴더를 profile.agentGroupId·groupFolder 에 넣는다',
        '(새 마법사는 폴더를 dm-with-… 로 만든다 — 폴더 이름은 바꾸지 않고 profile 로 맞춘다)'],
      async apply(c) {
        const cands = naruGroupCandidates(await groupRows(c));
        if (cands.length !== 1) throw new UsageError(`나루 그룹 후보가 ${cands.length}개입니다. ${c.ncl} groups list 로 보고 profile set agentGroupId <id> / profile set groupFolder <folder>`);
        const g = cands[0]!;
        c.profile.agentGroupId = g.id;
        if (g.folder && g.folder !== 'naru') c.profile.groupFolder = g.folder;
        else delete c.profile.groupFolder;
        await saveProfile(c.profile);
        return [`profile.agentGroupId = ${g.id}`, `profile.groupFolder = ${g.folder ?? 'naru'}`];
      },
    },
    {
      id: 'slack-dm', title: '나루 DM 대화방 (strict) → profile.slackDmPlatformId·destination', kind: 'auto',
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
        if (changed.length && (await c.run('launchctl', ['print', execPaths().target])).code === 0) {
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
    },
    {
      id: 'naru-exec-service', title: 'naru-exec 상시 서비스 (LaunchAgent)', kind: 'auto',
      async check(c) {
        const l = await c.run('launchctl', ['print', execPaths().target]);
        if (l.code !== 0) return no('등록 안 됨');
        return (await probe(DEFAULT_PORT)).kind === 'auth_required' ? ok('running, 401') : no('응답 없음');
      },
      plan: () => ['node scripts/naru.ts service install (설정이 바뀌었으면 restart)'],
      async apply(c) {
        const already = (await c.run('launchctl', ['print', execPaths().target])).code === 0;
        const r = await c.run(process.execPath, [path.join(c.repoRoot, 'scripts/naru.ts'), 'service', already ? 'restart' : 'install'], { cwd: c.repoRoot, timeoutMs: 60_000 });
        if (r.code !== 0) throw new UsageError(`service ${already ? 'restart' : 'install'} 실패:\n${(r.stdout + r.stderr).trim()}`);
        return [(r.stdout.trim().split('\n').pop() ?? '').trim()];
      },
    },
    {
      id: 'n8n-credentials', title: 'n8n 자격 증명 4개 (이름 그대로)', kind: 'manual',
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
        const g = credentialGaps(list); // 이름·종류만 본다 (값은 암호화돼 있고 쓰지 않음)
        if (g.dup.length) return no(`같은 이름이 둘 이상: ${g.dup.join(', ')} — 하나만 남길 것`);
        return g.missing.length ? no(`없음: ${g.missing.join(', ')}`) : ok('4개 모두 있음');
      },
      guide: (c) => [
        'n8n(http://localhost:5678) → Overview → Credentials → Create credential. **이름을 그대로** (워크플로를 가져올 때 이름으로 연결됨):',
        ...REQUIRED_CREDENTIALS.map((x) => `  • ${x.name}  — ${x.how}`),
        '토큰 값 복사 (화면에 안 보이게, 붙여 넣은 뒤 클립보드 비우기):',
        `  sed -n 's/^NARU_EXEC_TOKEN=//p' ${path.join(c.repoRoot, 'naru-exec/.env')} | tr -d '\\n' | pbcopy`,
        `  sed -n 's/^N8N_MCP_TOKEN=//p' ${path.join(c.repoRoot, '.env')} | tr -d '\\n' | pbcopy`,
        `  sed -n 's/^SLACK_BOT_TOKEN=//p' ${path.join(c.nanoclawDir, '.env')} | tr -d '\\n' | pbcopy     # naru-slack-bot (이 PC 앱 xoxb-)`,
        '  pbcopy < /dev/null',
        '구글 OAuth: Google Cloud 콘솔(naru-ai 프로젝트) → 사용자 인증 정보의 웹 클라이언트 ID·비밀번호. 리디렉션 URI 는 집 맥과 같은 localhost 라 그대로 된다',
        '  비밀번호가 가려져 안 보이면 그 클라이언트 화면에서 "Add secret"으로 새로 만들고 복사 (기존 비밀번호는 집 맥이 계속 씀 — 지우지 않음)',
        '  Sign in 에서 인증서 오류(certificate)가 나면: node scripts/naru.ts profile set caCert ~/.naru/corp-ca.pem → setup (n8n 에 회사 인증서)',
      ],
    },
    {
      id: 'n8n-datatable', title: 'n8n 데이터 테이블 naru_conflicts (열 key)', kind: 'manual', confirmable: true,
      async check(c) { return c.state['n8n-datatable'] ? ok(`기록 ${c.state['n8n-datatable']}`) : no(); },
      guide: () => [
        'n8n → Overview → Data tables → Create → 이름 naru_conflicts → 열 하나: key (String)',
        '  (watch-conflicts 가 이미 알린 겹침을 이 이름으로 찾는다)',
        '끝나면: node scripts/naru.ts setup done n8n-datatable',
      ],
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
      id: 'mcp', title: '나루 → n8n MCP 연결 (OneCLI 토큰 주입)', kind: 'manual', confirmable: true,
      async check(c) {
        if (!c.profile.agentGroupId) return no('나루 그룹이 먼저');
        const f = await nclJson(c, ['groups', 'config', 'get', '--id', c.profile.agentGroupId]);
        const text = JSON.stringify(f?.data ?? {});
        if (!text.includes('host.docker.internal:5678/mcp/naru')) return no('나루 그룹에 MCP 서버(n8n) 없음');
        return c.state.mcp ? ok('MCP 서버 있음, 토큰 등록 기록') : no('MCP 서버 있음 — OneCLI 토큰 등록을 끝냈으면 setup done mcp');
      },
      guide: (c) => [
        '11/13 집 맥과 같은 순서 (토큰은 파일로만 넘기고 화면에 내지 않는다):',
        `  sed -n 's/^N8N_MCP_TOKEN=//p' ${path.join(c.repoRoot, '.env')} | tr -d '\\n' > ~/.naru-n8n-mcp-token && chmod 600 ~/.naru-n8n-mcp-token`,
        "  onecli secrets create --type generic --name n8n-mcp --host-pattern host.docker.internal --path-pattern '/mcp/naru' \\",
        "    --header-name Authorization --value-format 'Bearer {value}' --file ~/.naru-n8n-mcp-token --dry-run    # 값이 *** 로 가려졌는지 보고 --dry-run 빼고 다시",
        '  onecli agents list --fields id,identifier,name        # identifier 가 나루 그룹 id 인 줄의 id (그룹 id 와 다름!)',
        '  onecli agents grants attach-secret --id <그 id> --secret-id <위에서 나온 secret id>',
        `  ${c.ncl} groups config add-mcp-server --id ${c.profile.agentGroupId ?? '<그룹 id>'} --name n8n --url http://host.docker.internal:5678/mcp/naru   # --headers 넣지 않음`,
        `  ${c.ncl} groups restart --id ${c.profile.agentGroupId ?? '<그룹 id>'}`,
        '  rm ~/.naru-n8n-mcp-token',
        '  Slack DM "오늘 일정 알려줘" → 나루 데모 2 일정으로 답하면: node scripts/naru.ts setup done mcp',
      ],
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

export async function buildCtx(repoRoot: string, run: Runner): Promise<Ctx> {
  const profile = readProfileSync();
  const home = os.homedir();
  const nanoclawDir = expandHome(profile.nanoclawDir ?? '~/nanoclaw', home);
  return { repoRoot, run, home, profile, state: await readState(), nanoclawDir, ncl: path.join(nanoclawDir, 'bin/ncl') };
}

async function ask(q: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(q)).trim().toLowerCase() === 'yes'; } finally { rl.close(); }
}

export interface SetupRun { lines: string[]; stoppedAt?: string; allDone: boolean }

export async function runSetup(repoRoot: string, opts: { statusOnly: boolean; yes: boolean; confirm?: (q: string) => Promise<boolean> }, run: Runner = defaultRun, print: (s: string) => void = console.log): Promise<SetupRun> {
  const c = await buildCtx(repoRoot, run);
  const lines: string[] = [];
  const out = (s: string) => { lines.push(s); print(s); };
  if (!c.profile.name && !opts.statusOnly) {
    throw new UsageError(`이 PC의 profile 에 name 이 없습니다 (${profileFile()}).\n  집 맥(시연 기준)에서는 setup 을 쓰지 않습니다. 새 PC면: node scripts/naru.ts profile set name <이름>`);
  }
  const all = steps();
  for (let i = 0; i < all.length; i++) {
    const s = all[i]!;
    const n = `${String(i + 1).padStart(2)}/${all.length}`;
    let r: Result;
    try { r = await s.check(c); } catch (e) { r = no(`확인 중 오류: ${(e as Error).message}`); }
    if (r.done) { out(`✅ ${n} ${s.title}${r.detail ? ` — ${r.detail}` : ''}`); continue; }
    out(`⬜ ${n} ${s.title}${r.detail ? ` — ${r.detail}` : ''}`);
    if (opts.statusOnly) continue;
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
    try { done = await s.apply!(c); } catch (e) {
      out(`  ❌ ${(e as Error).message}`);
      return { lines, stoppedAt: s.id, allDone: false };
    }
    for (const d of done) out(`    → ${d}`);
    let again: Result;
    try { again = await s.check(c); } catch (e) { again = no((e as Error).message); }
    if (!again.done) { out(`  ⚠️ 아직 안 됨: ${again.detail ?? ''} — 위 내용을 보고 다시 setup`); return { lines, stoppedAt: s.id, allDone: false }; }
    out(`  ✅ ${s.title}`);
  }
  if (opts.statusOnly) return { lines, allDone: lines.every((l) => l.startsWith('✅')) };
  out('');
  out('--- doctor --mcp ---');
  const d = summarize(await doctor(repoRoot, { mcp: true }, run));
  out(d.text);
  out('');
  out('마지막 확인 (Slack, 이 PC 나루 앱 DM): "나루 안녕" → "오늘 일정 알려줘"(나루 데모 2) → "지금 아침 루틴 실행" → 나루 데모 2에 [나루] 일정과 겹치는 회의 → 1분 안에 버튼 카드');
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
  if (process.platform !== 'darwin') throw new UsageError('지금은 macOS만 (리눅스·WSL2 는 S-4)');
  const r = await runSetup(repoRoot, { statusOnly, yes: rest.includes('--yes') });
  if (!r.allDone) process.exitCode = 1;
}
