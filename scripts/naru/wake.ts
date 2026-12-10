// naru.ts wake — 아침 브리핑 전에 맥을 깨우는 반복 예약 (pmset) + 깨어난 뒤 잠깐 붙잡기 (결선 준비 12/10, docs/maintenance.md "깨우기 예약")
//
// node scripts/naru.ts wake status
// node scripts/naru.ts wake install [--lead N] [--dry-run] [--force]
// node scripts/naru.ts wake remove  [--dry-run] [--force]
//
// - 브리핑 시각은 나노클로 예약 작업의 recurrence(DM으로 바꾼 시각 포함)를 먼저 보고, 없으면 config/briefing.json 을 쓴다.
// - 깨우기: `sudo pmset repeat wakeorpoweron <요일> <브리핑 N분 전>` (기본 5분). sudo 비밀번호는 이 터미널에서 직접 넣는다.
//   pmset 의 반복 예약은 맥 전체에 "켜기 하나 + 끄기 하나"뿐이고 명령 한 번에 통째로 바뀐다.
//   → 나루가 건 것이 아닌 반복 켜기 예약이 있으면 멈춘다(--force 로 덮어씀). 반복 끄기 예약(sleep·shutdown)은 같은 명령에 다시 넣어 그대로 둔다.
// - 붙잡기: LaunchAgent com.naru-ai.wake-hold 가 깨우기 시각에 `caffeinate -i -s -t <초>` 를 띄워, 예약으로 깨어난 맥이
//   브리핑을 다 보내기 전에 다시 잠들지 않게 한다 (sudo 필요 없음). launchd 는 잠든 사이 지난 시각의 작업을 깨어나면 바로 돌린다.
// - 기록: ~/.naru/state.json 의 wake (나루가 건 예약인지 알아보는 용도). 비밀값 없음.
// - 맥 전용. Linux·WSL2 는 Windows 작업 스케줄러의 깨우기 타이머가 따로 필요하다 (S-5 때).

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadBriefingConfig, taskSlug } from '../briefing.ts';
import { type Check, type Runner, defaultRun, parseNcl, stateFile } from './doctor.ts';
import { UsageError, hostPlatform } from './platform.ts';

export const HOLD_LABEL = 'com.naru-ai.wake-hold';
export const DEFAULT_LEAD_MIN = 5;
/** 깨어난 뒤 붙잡는 시간 = 앞당긴 분 + 이만큼 (Gemini 브리핑 약 3분, 회의 분석 약 5분) */
export const HOLD_AFTER_MIN = 15;

const LETTERS: Record<number, string> = { 1: 'M', 2: 'T', 3: 'W', 4: 'R', 5: 'F', 6: 'S', 0: 'U' };
const LETTER_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES: Record<string, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_KO = ['일', '월', '화', '수', '목', '금', '토'];

// ---------- 계산 (순수 함수, 시험 대상) ----------

export interface CronTime { minute: number; hour: number; days: number[] }

/** "분 시 * * 요일" (한국 시간, 브리핑과 같은 모양)만. 요일 0·7=일 */
export function parseCron(cron: string): CronTime | undefined {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:-[0-7])?(?:,[0-7](?:-[0-7])?)*)$/.exec(cron.trim());
  if (!m) return undefined;
  const minute = Number(m[1]), hour = Number(m[2]);
  if (minute > 59 || hour > 23) return undefined;
  const days = new Set<number>();
  if (m[3] === '*') [0, 1, 2, 3, 4, 5, 6].forEach((d) => days.add(d));
  else for (const part of m[3]!.split(',')) {
    const [a, b] = part.split('-').map(Number) as [number, number | undefined];
    if (b !== undefined && b < a) return undefined;
    for (let d = a; d <= (b ?? a); d++) days.add(d % 7);
  }
  return { minute, hour, days: [...days].sort((x, y) => x - y) };
}

export interface WakePlan {
  briefingMinutes: number; // 0~1439
  briefingDays: number[];
  minutes: number; // 깨우기 시각 0~1439
  days: number[]; // 깨우기 요일 (자정을 넘겨 앞당기면 하루씩 앞으로)
  letters: string; // pmset 요일 글자 MTWRFSU
  lead: number;
}

export function lettersOf(days: number[]): string {
  return LETTER_ORDER.filter((d) => days.includes(d)).map((d) => LETTERS[d]).join('');
}

export function daysOfLetters(letters: string): number[] | undefined {
  const out = new Set<number>();
  for (const ch of letters.toUpperCase()) {
    const d = Object.entries(LETTERS).find(([, l]) => l === ch)?.[0];
    if (d === undefined) return undefined;
    out.add(Number(d));
  }
  return [...out].sort((a, b) => a - b);
}

export function planWake(cron: string, lead = DEFAULT_LEAD_MIN): WakePlan | undefined {
  const c = parseCron(cron);
  if (!c || !c.days.length) return undefined;
  const briefingMinutes = c.hour * 60 + c.minute;
  let minutes = briefingMinutes - lead;
  let shift = 0;
  if (minutes < 0) { minutes += 1440; shift = -1; }
  const days = [...new Set(c.days.map((d) => (d + shift + 7) % 7))].sort((a, b) => a - b);
  return { briefingMinutes, briefingDays: c.days, minutes, days, letters: lettersOf(days), lead };
}

export const hhmm = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;

export function daysKo(days: number[]): string {
  const s = [...days].sort((a, b) => a - b).join(',');
  if (s === '1,2,3,4,5') return '평일';
  if (s === '0,1,2,3,4,5,6') return '매일';
  if (s === '0,6') return '주말';
  return LETTER_ORDER.filter((d) => days.includes(d)).map((d) => DAY_KO[d]).join('·');
}

/** pmset repeat 인자. keepOff 가 있으면 같은 명령에 다시 넣어 반복 끄기 예약을 그대로 둔다 */
export function pmsetRepeatArgs(plan: Pick<WakePlan, 'letters' | 'minutes'>, keepOff?: RepeatEvent): string[] {
  const args = ['repeat', 'wakeorpoweron', plan.letters, `${hhmm(plan.minutes)}:00`];
  if (keepOff?.days) args.push(keepOff.type, lettersOf(keepOff.days), `${hhmm(keepOff.minutes)}:00`);
  return args;
}

// ---------- pmset -g sched 읽기 ----------

export interface RepeatEvent { type: string; minutes: number; days?: number[]; raw: string }

/** "Repeating power events:" 아래 줄들. 요일 문구를 모르면 days 는 undefined */
export function parseRepeating(out: string): RepeatEvent[] {
  const lines = out.split('\n');
  const start = lines.findIndex((l) => /^Repeating power events:/i.test(l.trim()));
  if (start < 0) return [];
  const events: RepeatEvent[] = [];
  for (const l of lines.slice(start + 1)) {
    if (!l.trim()) continue;
    if (!/^\s/.test(l)) break; // 다음 절 (Scheduled power events:)
    const m = /^\s+(\S+)\s+at\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?\s*(.*)$/i.exec(l);
    if (!m) continue;
    let h = Number(m[2]);
    const ap = m[4]?.toUpperCase();
    if (ap === 'AM' && h === 12) h = 0;
    else if (ap === 'PM' && h < 12) h += 12;
    const minutes = h * 60 + Number(m[3]);
    if (h > 23 || Number(m[3]) > 59) continue;
    events.push({ type: m[1]!, minutes, days: parseDayPhrase(m[5] ?? ''), raw: l.trim() });
  }
  return events;
}

export function parseDayPhrase(s: string): number[] | undefined {
  const t = s.trim().toLowerCase();
  if (!t) return undefined;
  if (/^every ?day$/.test(t)) return [0, 1, 2, 3, 4, 5, 6];
  if (/^weekdays( only)?$/.test(t)) return [1, 2, 3, 4, 5];
  if (/^weekends( only)?$/.test(t)) return [0, 6];
  const out = new Set<number>();
  for (const tok of t.split(/[\s,]+/).filter(Boolean)) {
    const d = DAY_NAMES[tok.slice(0, 3)];
    if (d === undefined || !/^[a-z]+$/.test(tok)) return undefined;
    out.add(d);
  }
  return out.size ? [...out].sort((a, b) => a - b) : undefined;
}

export const isOnEvent = (e: RepeatEvent) => /wake|poweron/i.test(e.type);

export interface WakeRecord { minutes: number; letters: string; lead?: number; at?: string }

/** 지금 반복 켜기 예약이 나루가 건 것인지 (기록과 시각이 같고, 요일을 읽을 수 있으면 요일도 같음) */
export function isOurs(e: RepeatEvent | undefined, rec: WakeRecord | undefined): boolean {
  if (!e || !rec || e.minutes !== rec.minutes) return false;
  return !e.days || lettersOf(e.days) === rec.letters;
}

// ---------- 판정 (doctor 줄) ----------

export interface BriefingTask { recurrence: string; status?: string; source: 'ncl' | 'config' }

export function judgeWake(events: RepeatEvent[], task: BriefingTask | undefined, rec: WakeRecord | undefined, holdInstalled: boolean): Check {
  const label = '깨우기 예약';
  const plan = task ? planWake(task.recurrence, rec?.lead ?? DEFAULT_LEAD_MIN) : undefined;
  if (!task || !plan) return { level: 'info', label, detail: `브리핑 시각을 읽지 못함${task ? ` (${task.recurrence})` : ''} — 확인 안 함` };
  const brief = `브리핑 ${daysKo(plan.briefingDays)} ${hhmm(plan.briefingMinutes)}`;
  const on = events.find(isOnEvent);
  if (!on) {
    return { level: 'warn', label, detail: `없음 — 맥이 잠들어 있으면 ${brief}이 깨어날 때까지 밀림`, hint: 'node scripts/naru.ts wake install (sudo 비밀번호 한 번)' };
  }
  const gap = (plan.briefingMinutes - on.minutes + 1440) % 1440;
  const days = on.days ?? (isOurs(on, rec) ? daysOfLetters(rec!.letters) : undefined);
  const wakeText = `${on.type} ${hhmm(on.minutes)}${days ? ` ${daysKo(days)}` : ''}`;
  const fix = 'node scripts/naru.ts wake install (브리핑 시각을 DM으로 바꿨으면 다시)';
  if (gap < 1 || gap > 30) return { level: 'warn', label, detail: `${wakeText} — ${brief}과 안 맞음`, hint: fix };
  if (days) {
    const missing = plan.days.filter((d) => !days.includes(d));
    if (missing.length) return { level: 'warn', label, detail: `${wakeText} — ${daysKo(missing)}에는 안 깨움 (${brief})`, hint: fix };
  }
  if (!holdInstalled) return { level: 'warn', label, detail: `${wakeText} (${gap}분 전), 깨어난 뒤 붙잡기 없음 — 브리핑 전에 다시 잠들 수 있음`, hint: 'node scripts/naru.ts wake install' };
  return { level: 'ok', label, detail: `${wakeText} (${brief} ${gap}분 전)${days ? '' : ', 요일은 읽지 못함'}${task.status === 'paused' ? ' — 브리핑은 지금 멈춤' : ''}` };
}

/** pmset -g custom 의 "AC Power:" 절 sleep 값(분). 0 = 잠자기 안 함 */
export function acSleepMinutes(customOut: string): number | undefined {
  let inAc = false;
  for (const l of customOut.split('\n')) {
    if (/^\S/.test(l)) { inAc = /^AC Power:/i.test(l.trim()); continue; }
    const m = inAc ? /^\s+sleep\s+(\d+)/.exec(l) : null;
    if (m) return Number(m[1]);
  }
  return undefined;
}

export function judgeSleep(customOut: string, battOut: string): Check {
  const label = '잠자기 설정';
  const ac = acSleepMinutes(customOut);
  const onBattery = /drawing from 'Battery Power'/i.test(battOut);
  if (ac === undefined) return { level: 'info', label, detail: 'pmset -g custom 에서 전원 연결 값을 읽지 못함' };
  if (ac > 0) return { level: 'warn', label, detail: `전원 연결 중에도 ${ac}분 쉬면 잠듦`, hint: 'sudo pmset -c sleep 0 (troubleshooting 23번)' };
  if (onBattery) return { level: 'warn', label, detail: '전원 연결 중 잠자기 안 함, 그런데 지금 배터리로 동작 중 — 잠들 수 있음', hint: '전원 연결, 덮개 열어 두기' };
  return { level: 'ok', label, detail: '전원 연결 중 잠자기 안 함 (덮개를 닫으면 잠듦)' };
}

/** Docker Desktop "로그인할 때 시작" — 꺼져 있으면 재부팅·다시 로그인 뒤 n8n·에이전트 컨테이너가 안 뜬다 */
export function judgeDockerAutostart(settingsStore: string | undefined, settingsLegacy: string | undefined): Check | undefined {
  const label = 'Docker 자동 시작';
  const read = (text: string | undefined, key: string): boolean | undefined => {
    if (!text) return undefined;
    try {
      const v = (JSON.parse(text) as Record<string, unknown>)[key];
      return typeof v === 'boolean' ? v : undefined;
    } catch { return undefined; }
  };
  const v = read(settingsStore, 'AutoStart') ?? read(settingsLegacy, 'autoStart');
  if (v === undefined) return { level: 'info', label, detail: '설정을 읽지 못함', hint: 'Docker Desktop → Settings → General → "Start Docker Desktop when you sign in to your computer" 켜짐인지 직접 확인' };
  return v
    ? { level: 'ok', label, detail: '로그인할 때 Docker Desktop 시작' }
    : { level: 'warn', label, detail: '꺼짐 — 재부팅·다시 로그인 뒤 n8n·나루 컨테이너가 안 뜸', hint: 'Docker Desktop → Settings → General → "Start Docker Desktop when you sign in to your computer" 켜기' };
}

// ---------- 붙잡기 LaunchAgent ----------

export function holdSeconds(lead: number): number {
  return (lead + HOLD_AFTER_MIN) * 60;
}

export function buildHoldPlist(plan: Pick<WakePlan, 'minutes' | 'days' | 'lead'>): string {
  const h = Math.floor(plan.minutes / 60), m = plan.minutes % 60;
  const intervals = plan.days.map((d) => `\t\t<dict>\n\t\t\t<key>Weekday</key>\n\t\t\t<integer>${d}</integer>\n\t\t\t<key>Hour</key>\n\t\t\t<integer>${h}</integer>\n\t\t\t<key>Minute</key>\n\t\t\t<integer>${m}</integer>\n\t\t</dict>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- naru-ai: scripts/naru.ts wake install 이 만든 파일. 깨우기 예약 시각에 맥을 잠깐 붙잡는다 (docs/maintenance.md "깨우기 예약") -->
<plist version="1.0">
<dict>
\t<key>Label</key>
\t<string>${HOLD_LABEL}</string>
\t<key>ProgramArguments</key>
\t<array>
\t\t<string>/usr/bin/caffeinate</string>
\t\t<string>-i</string>
\t\t<string>-s</string>
\t\t<string>-t</string>
\t\t<string>${holdSeconds(plan.lead)}</string>
\t</array>
\t<key>StartCalendarInterval</key>
\t<array>
${intervals}
\t</array>
\t<key>ProcessType</key>
\t<string>Background</string>
</dict>
</plist>
`;
}

export function holdPaths(home = os.homedir(), uid = process.getuid?.() ?? 0) {
  return { plist: path.join(home, 'Library', 'LaunchAgents', `${HOLD_LABEL}.plist`), domain: `gui/${uid}`, target: `gui/${uid}/${HOLD_LABEL}` };
}

// ---------- 상태 파일 ----------

async function readStateObj(): Promise<Record<string, unknown>> {
  try { return JSON.parse(await readFile(stateFile(), 'utf8')) as Record<string, unknown>; } catch { return {}; }
}

export async function readWakeRecord(): Promise<WakeRecord | undefined> {
  const w = (await readStateObj()).wake as WakeRecord | undefined;
  return w && typeof w.minutes === 'number' && typeof w.letters === 'string' ? w : undefined;
}

async function writeWakeRecord(rec: WakeRecord | undefined) {
  const s = await readStateObj();
  if (rec) s.wake = rec; else delete s.wake;
  await mkdir(path.dirname(stateFile()), { recursive: true, mode: 0o700 });
  const tmp = `${stateFile()}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, stateFile());
}

// ---------- 읽기 (doctor·status 공용) ----------

/** 브리핑 예약 작업의 recurrence (DM으로 바꾼 값). ncl 을 못 쓰면 config/briefing.json */
export async function briefingTask(repoRoot: string, run: Runner = defaultRun): Promise<BriefingTask> {
  const cfg = await loadBriefingConfig(repoRoot);
  const ncl = path.join(cfg.nanoclawDir.replace(/^~(?=$|\/)/, os.homedir()), 'bin/ncl');
  if (existsSync(ncl)) {
    const t = await run(ncl, ['tasks', 'list', '--group', cfg.agentGroupId, '--json']);
    const frame = parseNcl(t.stdout);
    if (frame?.ok && Array.isArray(frame.data)) return briefingFromRows(frame.data as TaskRow[], taskSlug(cfg.task.name)) ?? { recurrence: cfg.task.recurrence, source: 'config' };
  }
  return { recurrence: cfg.task.recurrence, source: 'config' };
}

interface TaskRow { series_id: string; status?: string; recurrence?: string | null }

export function briefingFromRows(rows: TaskRow[], slug: string): BriefingTask | undefined {
  const b = rows.filter((r) => r.series_id.startsWith(`${slug}-`));
  if (b.length !== 1 || !b[0]!.recurrence) return undefined;
  return { recurrence: b[0]!.recurrence, status: b[0]!.status, source: 'ncl' };
}

/** doctor 의 "잠자기·재부팅 대비" 줄 (맥에서만 부른다) */
export async function powerChecks(run: Runner, task: BriefingTask | undefined, home = os.homedir()): Promise<Check[]> {
  const checks: Check[] = [];
  const custom = await run('pmset', ['-g', 'custom']);
  const batt = await run('pmset', ['-g', 'batt']);
  checks.push(custom.code === 0 ? judgeSleep(custom.stdout, batt.stdout) : { level: 'info', label: '잠자기 설정', detail: 'pmset 실행 실패' });
  const sched = await run('pmset', ['-g', 'sched']);
  if (sched.code !== 0) checks.push({ level: 'info', label: '깨우기 예약', detail: 'pmset -g sched 실패' });
  else checks.push(judgeWake(parseRepeating(sched.stdout), task, await readWakeRecord(), existsSync(holdPaths(home).plist)));
  const gc = path.join(home, 'Library', 'Group Containers', 'group.com.docker');
  const store = await readFile(path.join(gc, 'settings-store.json'), 'utf8').catch(() => undefined);
  const legacy = await readFile(path.join(gc, 'settings.json'), 'utf8').catch(() => undefined);
  const d = judgeDockerAutostart(store, legacy);
  if (d) checks.push(d);
  return checks;
}

// ---------- 명령 ----------

function requireMacWake() {
  if (hostPlatform() !== 'darwin') {
    throw new UsageError('깨우기 예약(pmset)은 macOS 전용입니다. Windows(WSL2)는 작업 스케줄러의 깨우기 타이머가 따로 필요합니다 — docs/setup.md "Windows (WSL2)" 아직 모르는 것');
  }
}

function line(label: string, value: string) { console.log(`${label.padEnd(10)} ${value}`); }

async function readSched(run: Runner): Promise<RepeatEvent[]> {
  const r = await run('pmset', ['-g', 'sched']);
  if (r.code !== 0) throw new UsageError(`pmset -g sched 실패: ${r.stderr.trim()}`);
  return parseRepeating(r.stdout);
}

async function holdLoaded(run: Runner): Promise<boolean> {
  return (await run('launchctl', ['print', holdPaths().target])).code === 0;
}

function sudoPmset(args: string[]): number {
  console.log(`\n실행: sudo pmset ${args.join(' ')}   (맥 로그인 비밀번호를 물으면 입력)`);
  const r = spawnSync('sudo', ['pmset', ...args], { stdio: 'inherit' });
  return r.status ?? 1;
}

export async function wakeStatus(repoRoot: string, run: Runner = defaultRun) {
  requireMacWake();
  const task = await briefingTask(repoRoot, run);
  const rec = await readWakeRecord();
  const plan = planWake(task.recurrence, rec?.lead ?? DEFAULT_LEAD_MIN);
  line('브리핑', `${task.recurrence}${plan ? ` (${daysKo(plan.briefingDays)} ${hhmm(plan.briefingMinutes)})` : ''} — ${task.source === 'ncl' ? '나노클로 예약 작업' : 'config/briefing.json (예약 작업을 못 읽음)'}${task.status ? `, ${task.status}` : ''}`);
  const events = await readSched(run);
  if (!events.length) line('반복 예약', '없음');
  for (const e of events) line('반복 예약', `${e.raw}${isOnEvent(e) && isOurs(e, rec) ? '  ← 나루가 건 것' : ''}`);
  line('붙잡기', existsSync(holdPaths().plist) ? `${HOLD_LABEL} ${(await holdLoaded(run)) ? '등록됨' : 'plist 있음, launchd 미등록'}` : '없음');
  const c = judgeWake(events, task, rec, existsSync(holdPaths().plist));
  console.log(`\n${c.level === 'ok' ? '✅' : c.level === 'warn' ? '⚠️ ' : 'ℹ️ '} ${c.detail}${c.hint ? `\n   → ${c.hint}` : ''}`);
}

export async function wakeInstall(repoRoot: string, opts: { lead: number; dryRun: boolean; force: boolean }, run: Runner = defaultRun) {
  if (!opts.dryRun) requireMacWake();
  const task = await briefingTask(repoRoot, run);
  const plan = planWake(task.recurrence, opts.lead);
  if (!plan) throw new UsageError(`브리핑 시각을 깨우기 예약으로 바꿀 수 없습니다: "${task.recurrence}" ("분 시 * * 요일" 모양만)`);
  line('브리핑', `${daysKo(plan.briefingDays)} ${hhmm(plan.briefingMinutes)} (${task.source === 'ncl' ? '나노클로 예약 작업' : 'config/briefing.json'})`);
  line('깨우기', `${daysKo(plan.days)} ${hhmm(plan.minutes)} (${plan.lead}분 전, pmset 요일 ${plan.letters})`);
  line('붙잡기', `깨어나면 caffeinate ${holdSeconds(plan.lead) / 60}분 (${HOLD_LABEL})`);

  const events = hostPlatform() === 'darwin' ? await readSched(run) : [];
  const rec = await readWakeRecord();
  const on = events.find(isOnEvent);
  const off = events.find((e) => !isOnEvent(e));
  const samePlan = !!on && on.minutes === plan.minutes && !!on.days && lettersOf(on.days) === plan.letters;
  if (on && !isOurs(on, rec) && !samePlan && !opts.force) {
    throw new UsageError(`나루가 걸지 않은 반복 켜기 예약이 있습니다: "${on.raw}"\n  pmset 반복 켜기 예약은 맥에 하나뿐이라 덮어쓰게 됩니다. 괜찮으면 --force 를 붙여 다시 실행하세요`);
  }
  if (off && !off.days && !opts.force) {
    throw new UsageError(`반복 끄기 예약 "${off.raw}" 의 요일을 읽지 못해 그대로 둘 수 없습니다 (pmset repeat 는 통째로 바뀜).\n  지워져도 괜찮으면 --force`);
  }
  const args = pmsetRepeatArgs(plan, off);
  const holdXml = buildHoldPlist(plan);
  if (opts.dryRun) {
    console.log(`\n# --dry-run: 아무것도 바꾸지 않음\nsudo pmset ${args.join(' ')}\n\n# ${holdPaths().plist}\n${holdXml}`);
    return;
  }
  if (off) line('그대로', `반복 끄기 예약 "${off.raw}" 은 같은 명령에 다시 넣어 유지`);

  // 켜기·끄기 예약은 pmset 이 함께 들고 있으므로, 켜기가 이미 같으면 다시 걸 필요가 없다
  if (samePlan) line('pmset', '이미 같은 예약 — 건너뜀 (sudo 필요 없음)');
  else {
    const code = sudoPmset(args);
    if (code !== 0) throw new UsageError(`sudo pmset 실패 (종료 코드 ${code}) — 아무것도 바뀌지 않았을 수 있습니다. pmset -g sched 로 확인`);
  }
  await writeWakeRecord({ minutes: plan.minutes, letters: plan.letters, lead: plan.lead, at: new Date().toISOString() });

  const hp = holdPaths();
  await mkdir(path.dirname(hp.plist), { recursive: true });
  const tmp = `${hp.plist}.tmp-${process.pid}`;
  await writeFile(tmp, holdXml, { mode: 0o644 });
  await rename(tmp, hp.plist);
  if (await holdLoaded(run)) await run('launchctl', ['bootout', hp.target]);
  const b = await run('launchctl', ['bootstrap', hp.domain, hp.plist]);
  if (b.code !== 0) throw new UsageError(`launchctl bootstrap 실패 (code ${b.code}): ${b.stderr.trim()}`);
  line('launchd', `${HOLD_LABEL} 등록`);

  const after = await readSched(run);
  const c = judgeWake(after, task, await readWakeRecord(), true);
  console.log(`\n${c.level === 'ok' ? '✅' : '⚠️ '} 깨우기 예약: ${c.detail}${c.hint ? `\n   → ${c.hint}` : ''}`);
  for (const e of after) console.log(`   pmset -g sched: ${e.raw}`);
  if (c.level !== 'ok') process.exitCode = 1;
  console.log('\n브리핑 시각을 DM으로 바꾸면 이 예약은 따라가지 않습니다 — doctor 가 ⚠️ 로 알려 주면 wake install 을 다시 하세요');
}

export async function wakeRemove(opts: { dryRun: boolean; force: boolean }, run: Runner = defaultRun) {
  requireMacWake();
  const events = await readSched(run);
  const rec = await readWakeRecord();
  const on = events.find(isOnEvent);
  const off = events.find((e) => !isOnEvent(e));
  const hp = holdPaths();
  const steps: string[] = [];
  let pmsetArgs: string[] | undefined;
  if (on) {
    if (!isOurs(on, rec) && !opts.force) throw new UsageError(`반복 켜기 예약 "${on.raw}" 은 나루가 건 것으로 기록돼 있지 않습니다. 지우려면 --force`);
    if (off && !off.days && !opts.force) throw new UsageError(`반복 끄기 예약 "${off.raw}" 의 요일을 읽지 못해 그대로 둘 수 없습니다. 함께 지워져도 괜찮으면 --force`);
    pmsetArgs = off?.days ? ['repeat', off.type, lettersOf(off.days), `${hhmm(off.minutes)}:00`] : ['repeat', 'cancel'];
    steps.push(`sudo pmset ${pmsetArgs.join(' ')}${off?.days ? `  (끄기 예약 "${off.raw}" 만 남김)` : ''}`);
  }
  if (existsSync(hp.plist)) steps.push(`launchctl bootout ${hp.target} + ${hp.plist} 지우기`);
  if (!steps.length) { line('깨우기', '나루가 건 예약 없음 — 할 일 없음'); if (rec) await writeWakeRecord(undefined); return; }
  if (opts.dryRun) { console.log(`# --dry-run: 아무것도 바꾸지 않음\n${steps.join('\n')}`); return; }
  if (pmsetArgs) {
    const code = sudoPmset(pmsetArgs);
    if (code !== 0) throw new UsageError(`sudo pmset 실패 (종료 코드 ${code})`);
  }
  if (existsSync(hp.plist)) {
    if (await holdLoaded(run)) await run('launchctl', ['bootout', hp.target]);
    await unlink(hp.plist).catch(() => {});
    line('launchd', `${HOLD_LABEL} 지움`);
  }
  await writeWakeRecord(undefined);
  for (const e of await readSched(run)) console.log(`   pmset -g sched: ${e.raw}`);
  console.log('✅ 깨우기 예약을 지웠습니다');
}

export async function wakeMain(repoRoot: string, args: string[]) {
  const [sub, ...rest] = args;
  const flags = new Set(rest.filter((a) => a.startsWith('--') && a !== '--lead'));
  const leadIdx = rest.indexOf('--lead');
  let lead = DEFAULT_LEAD_MIN;
  if (leadIdx >= 0) {
    lead = Number(rest[leadIdx + 1]);
    if (!Number.isInteger(lead) || lead < 1 || lead > 30) throw new UsageError('--lead 는 1~30 (분)');
  }
  const known = sub === 'install' ? ['--dry-run', '--force'] : sub === 'remove' ? ['--dry-run', '--force'] : [];
  const extra = rest.filter((a, i) => !(leadIdx >= 0 && sub === 'install' && (i === leadIdx || i === leadIdx + 1)) && !known.includes(a));
  if (extra.length) throw new UsageError(`알 수 없는 옵션: ${extra.join(' ')}`);
  switch (sub) {
    case 'status': case undefined: return wakeStatus(repoRoot);
    case 'install': return wakeInstall(repoRoot, { lead, dryRun: flags.has('--dry-run'), force: flags.has('--force') });
    case 'remove': return wakeRemove({ dryRun: flags.has('--dry-run'), force: flags.has('--force') });
    default: throw new UsageError('사용법: node scripts/naru.ts wake status | wake install [--lead 분] [--dry-run] [--force] | wake remove [--dry-run] [--force]');
  }
}
