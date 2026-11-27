// PC별 값 (로드맵 2-B S-1, docs/setup.md)
//
// ~/.naru/profile.json 에 이 PC에서만 다른 값을 둔다. 없거나 비운 키는 저장소 값(= 집 맥, 시연 기준)을 쓴다.
// 그래서 집 맥은 profile 이 없어도 지금과 똑같이 동작한다.
//
// node scripts/naru.ts profile show
// node scripts/naru.ts profile set <키> <값>      (키: name, calendarId, nanoclawDir, agentGroupId, destination, slackDmPlatformId, slackOwnerId, provider, geminiModel, caCert, groupFolder, reposConfig, relayUrl, relayDmPlatformId, relayUserId, notifyVia, relayDestination, slackMode, briefingTemplate)
// node scripts/naru.ts profile unset <키>
//
// 비밀값은 넣지 않는다 (id·경로만).

import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { UsageError } from './service.ts';

/** 저장소(집 맥) 값. 워크플로 JSON 과 config 파일에 들어 있는 것과 같아야 한다 (시험이 확인) */
export const REPO_VALUES = {
  calendarId: '5b94d20b156293b47012fc73c34e4cc2d96123cff0b8db65b3ba1a1f52b6eed0@group.calendar.google.com',
  slackOwnerId: 'U0CG6C8LUD7',
  slackDmPlatformId: 'slack:D0CGZL9TWLS',
} as const;

export interface Profile {
  name?: string;
  calendarId?: string;
  nanoclawDir?: string;
  agentGroupId?: string;
  destination?: string;
  slackDmPlatformId?: string;
  slackOwnerId?: string;
  provider?: string; // claude | gemini (setup 이 고른 모델)
  geminiModel?: string; // provider=gemini 일 때 google/<모델 id>
  caCert?: string; // 회사 HTTPS 검사 망: 회사 루트 인증서 pem (예: ~/.naru/corp-ca.pem). 없으면 해당 없음
  groupFolder?: string; // 나루 그룹 폴더 이름 (~/nanoclaw/groups/<이것>). 없으면 naru. 새 마법사는 dm-with-… 로 만듦
  reposConfig?: string; // 이 PC 동기화 레포 목록 (저장소 밖, 예: ~/.naru/repos.json). 없으면 config/repos.demo.json
  relayUrl?: string; // 공용 봇 중계 서버 주소 (로드맵 3단계, https://…sslip.io). 없으면 공용 봇 안 씀
  relayDmPlatformId?: string; // 공용 봇과의 DM (slack:D…, relay pair 가 채움)
  relayUserId?: string; // 공용 봇 워크스페이스에서 내 Slack 사용자 ID (U…, relay pair 가 채움. 회사 Slack 이면 slackOwnerId 와 다름)
  notifyVia?: string; // 나루가 먼저 보내는 알림을 받을 봇: personal(기본, PC별 앱) | shared(공용 봇). relay notify 가 바꿈 (R3-5)
  relayDestination?: string; // 공용 봇 DM 대화방 이름 (ncl destinations, relay notify shared 가 채움)
  slackMode?: string; // 이 PC 의 Slack 연결: personal(기본, PC별 앱 + 선택으로 공용 봇) | shared(공용 봇만 — 동료 설치, 11/27)
  briefingTemplate?: string; // 설치 때 내 브리핑 시작 템플릿 (naru/briefing/templates/<이름>.json, 없으면 basic). 설치 뒤에는 나루 DM으로 바꿈 (11/26)
}

export const KEYS: Record<keyof Profile, { re: RegExp; hint: string }> = {
  name: { re: /^[a-z0-9][a-z0-9-]{0,31}$/, hint: '영문 소문자·숫자·- (예: company-mac)' },
  calendarId: { re: /^[A-Za-z0-9._-]{1,200}@group\.calendar\.google\.com$/, hint: '구글 캘린더 설정 → 캘린더 통합 → 캘린더 ID (…@group.calendar.google.com)' },
  nanoclawDir: { re: /^~?\/[^\0\n]{1,300}$/, hint: '절대 경로 또는 ~/… (예: ~/nanoclaw)' },
  agentGroupId: { re: /^ag-[0-9A-Za-z-]{6,64}$/, hint: 'ncl groups list 의 id (ag-…, 예: ag-1795417007455-8tafku)' },
  destination: { re: /^[A-Za-z0-9_.-]{1,64}$/, hint: '나루 DM 대화방 이름 (예: slack-mg-12345)' },
  slackDmPlatformId: { re: /^slack:[DCG][A-Z0-9]{6,20}$/, hint: '나루 앱과의 DM 채널 (slack:D…)' },
  slackOwnerId: { re: /^U[A-Z0-9]{6,20}$/, hint: '내 Slack 사용자 ID (U…)' },
  provider: { re: /^(claude|gemini)$/, hint: 'claude 또는 gemini' },
  geminiModel: { re: /^google\/[a-z0-9][a-z0-9.-]{1,60}$/, hint: 'google/<모델 id> (예: google/gemini-3.8-flash, preview·exp·2.5 피하기)' },
  caCert: { re: /^(~\/|\/)[^\0\n]{1,300}\.pem$/, hint: '~/ 또는 / 로 시작하는 .pem 경로 (예: ~/.naru/corp-ca.pem)' },
  groupFolder: { re: /^[a-z0-9][a-z0-9_-]{0,63}$/, hint: '나노클로 groups/ 아래 폴더 이름 (ncl groups list 의 folder, 예: dm-with-unnamed)' },
  reposConfig: { re: /^(~\/|\/)[^\0\n]{1,300}\.json$/, hint: '~/ 또는 / 로 시작하는 .json 경로 (예: ~/.naru/repos.json, 저장소 밖에 둘 것)' },
  relayUrl: { re: /^(https:\/\/[A-Za-z0-9.-]{1,253}|http:\/\/127\.0\.0\.1)(:[0-9]{2,5})?$/, hint: '중계 서버 주소 https://호스트 (경로 없이, 예: https://34-1-2-3.sslip.io)' },
  relayDmPlatformId: { re: /^slack:D[A-Z0-9]{6,20}$/, hint: '공용 봇과의 DM (slack:D…, relay pair 가 채움)' },
  relayUserId: { re: /^U[A-Z0-9]{6,20}$/, hint: '공용 봇 워크스페이스의 내 Slack 사용자 ID (U…, relay pair 가 채움)' },
  notifyVia: { re: /^(personal|shared)$/, hint: 'personal 또는 shared — 직접 바꾸지 말고 node scripts/naru.ts relay notify personal|shared' },
  relayDestination: { re: /^[A-Za-z0-9_.-]{1,64}$/, hint: '공용 봇 DM 대화방 이름 (relay notify shared 가 채움)' },
  slackMode: { re: /^(personal|shared)$/, hint: 'personal(PC별 Slack 앱) 또는 shared(공용 봇만 — 동료 설치). naru.ts install 이 고름' },
  briefingTemplate: { re: /^[a-z][a-z0-9-]{0,23}$/, hint: '아침 브리핑 시작 템플릿 이름: basic, developer, full (node scripts/briefing.ts template list)' },
};

/** 그룹 설정의 provider 가 profile 에서 고른 모델과 맞는지 (profile 에 없으면 claude) */
export function expectedProvider(p: Profile): 'claude' | 'opencode' {
  return p.provider === 'gemini' ? 'opencode' : 'claude';
}

export const profileFile = () => path.join(os.homedir(), '.naru', 'profile.json');

export function validateProfile(raw: unknown): Profile {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) throw new UsageError('profile.json 은 객체여야 합니다');
  const out: Profile = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!(k in KEYS)) throw new UsageError(`profile.json: 모르는 키 ${k} (가능: ${Object.keys(KEYS).join(', ')})`);
    if (v === null || v === undefined || v === '') continue;
    if (typeof v !== 'string' || !KEYS[k as keyof Profile].re.test(v)) throw new UsageError(`profile.json: ${k} 값이 잘못됐습니다 — ${KEYS[k as keyof Profile].hint}`);
    out[k as keyof Profile] = v;
  }
  return out;
}

/** 없으면 빈 profile (= 저장소 값) */
export function readProfileSync(file = profileFile()): Profile {
  if (!existsSync(file)) return {};
  let raw: unknown;
  try { raw = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { throw new UsageError(`${file} JSON 오류: ${(e as Error).message}`); }
  return validateProfile(raw);
}

export async function writeProfile(p: Profile, file = profileFile()) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(p, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

export interface BriefingLike { nanoclawDir: string; groupDir: string; agentGroupId: string; destination: string }

/** briefing.json 값 위에 profile 을 덮는다. groupDir 은 나노클로 위치가 바뀌면 같이 따라간다 */
export function applyProfile<T extends BriefingLike>(cfg: T, p: Profile): T {
  const out = { ...cfg };
  if (p.nanoclawDir) {
    const rel = path.posix.relative(cfg.nanoclawDir, cfg.groupDir);
    out.nanoclawDir = p.nanoclawDir;
    out.groupDir = rel && !rel.startsWith('..') ? path.posix.join(p.nanoclawDir, rel) : cfg.groupDir;
  }
  if (p.groupFolder) out.groupDir = path.posix.join(out.nanoclawDir, 'groups', p.groupFolder);
  if (p.agentGroupId) out.agentGroupId = p.agentGroupId;
  if (p.destination) out.destination = p.destination;
  // 알림 받을 봇이 공용 봇이면 브리핑·목표 보고·루틴이 보내는 곳(destination)도 공용 봇 DM (R3-5)
  if (p.notifyVia === 'shared' && p.relayDestination) out.destination = p.relayDestination;
  return out;
}

/** 저장소 워크플로 JSON 텍스트를 이 PC 값으로 (캘린더 id, Slack 사용자 id). 바꾼 곳 수도 돌려준다 */
export function renderWorkflow(text: string, p: Profile): { text: string; replaced: number } {
  let replaced = 0;
  const swap = (from: string, to: string | undefined) => {
    if (!to || to === from) return;
    const parts = text.split(from);
    replaced += parts.length - 1;
    text = parts.join(to);
  };
  swap(REPO_VALUES.calendarId, p.calendarId);
  swap(encodeURIComponent(REPO_VALUES.calendarId), p.calendarId && encodeURIComponent(p.calendarId));
  swap(REPO_VALUES.slackOwnerId, p.slackOwnerId);
  if (p.notifyVia === 'shared') {
    const r = toRelayNotifySlack(text, p);
    if (r !== text) { text = r; replaced += 1; }
  }
  return { text, replaced };
}

export const RELAY_CREDENTIAL = { name: 'naru-relay-bot', type: 'httpBearerAuth' } as const;

/**
 * notify-slack 워크플로만: Slack 노드(PC별 앱 토큰) 대신 공용 봇 중계로 보내는 HTTP Request (R3-5, docs/relay.md)
 * - POST <relayUrl>/api/chat.postMessage, 자격 증명 naru-relay-bot (Bearer = 이 PC의 공용 봇 PC 토큰 xoxb-naru-…)
 * - 받는 곳은 공용 봇 DM(D…) 고정. 중계도 그 사람 DM 밖으로는 보내지 않는다
 * - Done 은 중계 응답 ok 가 아니면 오류로 (Slack 노드가 실패하면 오류가 나던 것과 같게)
 * 다른 워크플로·personal 이면 그대로 돌려준다. 저장소 파일은 Slack 노드 그대로 둔다
 */
export function toRelayNotifySlack(text: string, p: Profile): string {
  let wf: { name?: string; nodes?: Record<string, unknown>[] };
  try { wf = JSON.parse(text); } catch { return text; }
  if (wf?.name !== 'notify-slack' || !Array.isArray(wf.nodes)) return text;
  if (!p.relayUrl || !p.relayDmPlatformId) throw new UsageError('notifyVia=shared 인데 profile 에 relayUrl·relayDmPlatformId 가 없습니다 — node scripts/naru.ts relay pair 먼저');
  const send = wf.nodes.find((n) => n.name === 'Send to Naru DM');
  const done = wf.nodes.find((n) => n.name === 'Done');
  if (!send || !done) throw new UsageError('notify-slack 워크플로 모양이 바뀜 (Send to Naru DM·Done 노드가 없음) — toRelayNotifySlack 을 맞춰야 함');
  if (send.type === 'n8n-nodes-base.httpRequest') return text; // 이미 바뀜
  const channel = p.relayDmPlatformId.slice('slack:'.length);
  const replacement: Record<string, unknown> = {
    parameters: {
      method: 'POST',
      url: `${p.relayUrl}/api/chat.postMessage`,
      authentication: 'genericCredentialType',
      genericAuthType: 'httpBearerAuth',
      sendBody: true,
      specifyBody: 'json',
      jsonBody: `={{ JSON.stringify({ channel: '${channel}', text: $json.text }) }}`,
      options: { timeout: 15000 },
    },
    type: 'n8n-nodes-base.httpRequest',
    typeVersion: 4.2,
    position: send.position,
    id: send.id,
    name: send.name,
    credentials: { httpBearerAuth: { id: 'naruRelayBot0001', name: RELAY_CREDENTIAL.name } },
  };
  wf.nodes = wf.nodes.map((n) => {
    if (n === send) return replacement;
    if (n === done) return { ...n, parameters: { ...(n.parameters as object), jsCode: RELAY_DONE_CODE } };
    if (n.type === 'n8n-nodes-base.stickyNote') {
      const prm = n.parameters as { content?: string };
      return { ...n, parameters: { ...prm, content: `${prm.content ?? ''}\n\n**이 PC는 공용 봇(shared)**: Slack 노드 대신 중계 ${p.relayUrl} 로 보냄, 자격 증명 ${RELAY_CREDENTIAL.name} (node scripts/naru.ts relay notify, docs/relay.md R3-5)` } };
    }
    return n;
  });
  return `${JSON.stringify(wf, null, 2)}\n`;
}

const RELAY_DONE_CODE = [
  '// 공용 봇 중계(chat.postMessage) 응답: ok 가 아니면 오류로 (error-alert·호출한 워크플로가 알게)',
  'return $input.all().map((item, i) => {',
  '  if (item.json.ok !== true) throw new Error(`중계 chat.postMessage 실패: ${String(item.json.error ?? \'unknown\').slice(0, 100)}`);',
  '  return { json: { ok: true }, pairedItem: { item: i } };',
  '});',
  '',
].join('\n');

/** naru-exec notify_conflict 설정: 저장소 config/naru-notify.json 위에 profile */
export function renderNotifyConfig(repoNotify: Record<string, unknown>, p: Profile): Record<string, unknown> {
  const out = { ...repoNotify };
  if (p.nanoclawDir) out.ncl = path.posix.join(p.nanoclawDir, 'bin/ncl');
  if (p.slackDmPlatformId) out.platformId = p.slackDmPlatformId;
  if (p.slackOwnerId) out.senderId = p.slackOwnerId;
  return out;
}

export async function profileMain(repoRoot: string, args: string[]) {
  const [sub, key, value] = args;
  const file = profileFile();
  if (sub === 'show' || sub === undefined) {
    const p = readProfileSync();
    const briefing = JSON.parse(await readFile(path.join(repoRoot, 'config/briefing.json'), 'utf8')) as BriefingLike;
    const eff = applyProfile(briefing, p);
    const row = (k: string, v: string, mine: boolean) => console.log(`${k.padEnd(18)} ${v}${mine ? '   (profile)' : '   (저장소 값)'}`);
    console.log(`파일: ${file}${existsSync(file) ? '' : ' — 없음 (전부 저장소 값 = 집 맥)'}\n`);
    row('name', p.name ?? '-', !!p.name);
    row('calendarId', p.calendarId ?? REPO_VALUES.calendarId, !!p.calendarId);
    row('nanoclawDir', eff.nanoclawDir, !!p.nanoclawDir);
    row('agentGroupId', eff.agentGroupId, !!p.agentGroupId);
    row('destination', eff.destination, !!p.destination);
    row('slackDmPlatformId', p.slackDmPlatformId ?? REPO_VALUES.slackDmPlatformId, !!p.slackDmPlatformId);
    row('slackOwnerId', p.slackOwnerId ?? REPO_VALUES.slackOwnerId, !!p.slackOwnerId);
    row('provider', p.provider ?? 'claude', !!p.provider);
    if (p.provider === 'gemini' || p.geminiModel) row('geminiModel', p.geminiModel ?? '-', !!p.geminiModel);
    row('caCert', p.caCert ?? '-', !!p.caCert);
    row('groupFolder', p.groupFolder ?? 'naru', !!p.groupFolder);
    row('reposConfig', p.reposConfig ?? 'config/repos.demo.json', !!p.reposConfig);
    row('relayUrl', p.relayUrl ?? '- (공용 봇 안 씀)', !!p.relayUrl);
    if (p.relayUrl || p.relayDmPlatformId) row('relayDmPlatformId', p.relayDmPlatformId ?? '-', !!p.relayDmPlatformId);
    if (p.relayUserId) row('relayUserId', p.relayUserId, true);
    row('slackMode', p.slackMode ?? 'personal', !!p.slackMode);
    row('notifyVia', p.notifyVia ?? 'personal', !!p.notifyVia);
    if (p.relayDestination) row('relayDestination', p.relayDestination, true);
    return;
  }
  if (sub === 'set' || sub === 'unset') {
    if (!key || !(key in KEYS)) throw new UsageError(`키: ${Object.keys(KEYS).join(', ')}`);
    const p = readProfileSync();
    if (sub === 'set') {
      if (value === undefined) throw new UsageError(`값이 필요합니다 — ${KEYS[key as keyof Profile].hint}`);
      Object.assign(p, validateProfile({ [key]: value }));
    } else delete p[key as keyof Profile];
    await writeProfile(p);
    console.log(`${sub === 'set' ? '저장' : '지움'}: ${key} → ${file}`);
    return;
  }
  throw new UsageError('사용법: node scripts/naru.ts profile [show] | set <키> <값> | unset <키>');
}
