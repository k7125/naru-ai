// briefing.ts — 나루 모닝 브리핑 준비·예약 도구 (Node 22가 .ts를 바로 실행, 의존성 없음)
//
// 사용 (저장소 루트에서):
//   node scripts/briefing.ts sync [--regen [YYYY-MM-DD]] [--dry-run]
//       config/briefing.json 의 files 를 나루 그룹 폴더로 복사하고,
//       standingInstructions 를 instructions.prepend.md 의 표시 구간에 넣는다.
//       --regen: 복사 전에 scripts/make-menu-png.sh [날짜] 로 식단표 PNG를 다시 만든다.
//   node scripts/briefing.ts install-task [--update [--reset-schedule]]
//       예약 작업(평일 08:30, 시각은 config/briefing.json)을 등록한다. 이미 있으면 그대로 둔다.
//       --update: 프롬프트를 설정값으로 바꾼다. 반복 시각은 사용자가 DM으로 바꿨을 수 있어 그대로 둔다 (11/26 내 브리핑).
//       --reset-schedule: 반복 시각도 설정값으로 — 반복 시각과 다음 실행 시각(--process-after)을 함께 update (11/26, 지우지 않음).
//         cron 이 "분 시 * * 요일" 모양이 아니면 지우고 다시 등록.
//   node scripts/briefing.ts template list
//       브리핑 템플릿(naru/briefing/templates/*.json)과 이 PC의 내 브리핑 설정(그룹 폴더 briefing/my-briefing.json)
//   node scripts/briefing.ts template use <이름> [--force] [--dry-run]
//       내 브리핑 설정을 템플릿으로 만든다. 이미 있으면 그대로 둔다 (--force: 지금 설정을 my-briefing.prev.json 으로 남기고 바꿈).
//       설치(setup) 때 profile briefingTemplate 으로 부른다. 평소에는 나루 DM으로 바꾼다 (naru/briefing/edit-briefing.md).
//   node scripts/briefing.ts run       예약을 바꾸지 않고 지금 한 번 실행 (ncl tasks run)
//   node scripts/briefing.ts status    작업 상태·실행 기록 (ncl tasks get)
//
// 공통: --config <경로> (기본 config/briefing.json)
// 경로 규칙: src 는 저장소 안, dest 는 groupDir 안만 허용. 경로는 설정 파일에서만 온다.
// PC별 값: ~/.naru/profile.json 의 nanoclawDir·agentGroupId·destination 이 있으면 덮는다 (없으면 그대로, docs/setup.md)

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { applyProfile, readProfileSync } from './naru/profile.ts';
import { summarize as summarizeBriefing, validateMyBriefing, type MyBriefing } from '../naru/briefing/my-briefing-check.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BLOCK_BEGIN = '<!-- naru-ai:begin (scripts/briefing.ts sync가 관리, 이 구간은 직접 고치지 않음) -->';
const BLOCK_END = '<!-- naru-ai:end -->';
const BLOCK_RE = /<!-- naru-ai:begin[^\n]*-->\n[\s\S]*?<!-- naru-ai:end -->\n?/;

interface FileEntry { src: string; dest: string; template?: boolean }
interface BriefingConfig {
  nanoclawDir: string;
  groupDir: string;
  agentGroupId: string;
  destination: string;
  task: { name: string; recurrence: string; prompt: string };
  files: FileEntry[];
  standingInstructions?: { src: string; dest: string };
}

class UsageError extends Error {}

function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p;
}

/** base 안의 상대 경로만 허용 (절대 경로, .. 탈출 금지) */
export function resolveInside(base: string, rel: string, what: string): string {
  if (typeof rel !== 'string' || rel === '' || path.isAbsolute(rel)) {
    throw new UsageError(`${what}: 상대 경로여야 합니다: ${JSON.stringify(rel)}`);
  }
  const full = path.resolve(base, rel);
  const r = path.relative(base, full);
  if (r === '' || r.startsWith('..') || path.isAbsolute(r)) {
    throw new UsageError(`${what}: ${base} 밖을 가리킵니다: ${rel}`);
  }
  return full;
}

export function taskSlug(name: string): string {
  // 나노클로 taskNameSlug와 같은 규칙 (series id = <slug>-<4hex>)
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24).replace(/-+$/g, '');
}

export function validateConfig(raw: unknown): BriefingConfig {
  const problems: string[] = [];
  const c = raw as Partial<BriefingConfig>;
  const str = (v: unknown) => typeof v === 'string' && v.trim() !== '';
  if (!c || typeof c !== 'object') throw new UsageError('설정이 JSON 객체가 아닙니다');
  for (const k of ['nanoclawDir', 'groupDir', 'agentGroupId', 'destination'] as const) {
    if (!str(c[k])) problems.push(`${k} 값이 없습니다`);
  }
  if (str(c.agentGroupId) && !/^ag-[0-9A-Za-z-]+$/.test(c.agentGroupId!)) problems.push('agentGroupId 형식은 ag-... 입니다');
  if (str(c.destination) && !/^[A-Za-z0-9_.-]+$/.test(c.destination!)) problems.push('destination 은 영문·숫자·._- 만');
  if (!c.task || !str(c.task.name) || !str(c.task.recurrence) || !str(c.task.prompt)) {
    problems.push('task.name, task.recurrence, task.prompt 가 모두 필요합니다');
  } else {
    if (!taskSlug(c.task.name)) problems.push('task.name 에 영문·숫자가 있어야 합니다 (작업 id에 쓰임)');
    if (c.task.recurrence.trim().split(/\s+/).length !== 5) problems.push('task.recurrence 는 cron 5칸입니다');
  }
  if (!Array.isArray(c.files) || c.files.length === 0) problems.push('files 가 비어 있습니다');
  else c.files.forEach((f, i) => { if (!str(f?.src) || !str(f?.dest)) problems.push(`files[${i}] 에 src·dest 가 필요합니다`); });
  if (c.standingInstructions && (!str(c.standingInstructions.src) || !str(c.standingInstructions.dest))) {
    problems.push('standingInstructions 에 src·dest 가 필요합니다');
  }
  if (problems.length) throw new UsageError(`설정 오류:\n- ${problems.join('\n- ')}`);
  return c as BriefingConfig;
}

async function loadConfig(file: string): Promise<BriefingConfig> {
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch { throw new UsageError(`설정 파일을 읽을 수 없습니다: ${file}`); }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new UsageError(`설정 JSON 오류 (${file}): ${(e as Error).message}`); }
  const cfg = validateConfig(raw);
  try {
    return applyProfile(cfg, readProfileSync()); // PC별 값 (~/.naru/profile.json, 없으면 그대로 = 집 맥)
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
}

/** config/briefing.json + 이 PC의 profile (관리 명령 scripts/naru/* 가 같이 쓴다) */
export async function loadBriefingConfig(repoRoot = REPO_ROOT): Promise<BriefingConfig> {
  return loadConfig(path.join(repoRoot, 'config/briefing.json'));
}

export function renderTemplate(text: string, vars: Record<string, string>): string {
  const out = text.replace(/\{\{([A-Z_]+)\}\}/g, (m, k: string) => vars[k] ?? m);
  const left = out.match(/\{\{[A-Z_]+\}\}/g);
  if (left) throw new UsageError(`템플릿 값이 없습니다: ${[...new Set(left)].join(', ')}`);
  return out;
}

/** instructions.prepend.md 의 표시 구간만 바꾼다. 구간 밖(나루가 직접 쓴 내용)은 그대로 둔다. */
export function upsertBlock(existing: string, body: string): string {
  const block = `${BLOCK_BEGIN}\n${body.replace(/\s+$/, '')}\n${BLOCK_END}\n`;
  if (BLOCK_RE.test(existing)) return existing.replace(BLOCK_RE, block);
  if (existing.trim() === '') return block;
  return `${existing.replace(/\s+$/, '')}\n\n${block}`;
}

const sha = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

async function writeIfChanged(dest: string, data: Buffer | string, dryRun: boolean): Promise<'created' | 'updated' | 'unchanged'> {
  let before: Buffer | undefined;
  try { before = await readFile(dest); } catch { /* 없음 */ }
  if (before && sha(before) === sha(data)) return 'unchanged';
  if (!dryRun) {
    await mkdir(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp-${process.pid}`;
    await writeFile(tmp, data, { mode: 0o600 });
    await rename(tmp, dest); // 나루가 읽는 도중 반쯤 쓴 파일을 보지 않게
  }
  return before ? 'updated' : 'created';
}

function run(cmd: string, args: string[], opts: { cwd?: string; timeoutMs?: number } = {}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      const errCode = (err as { code?: unknown } | null)?.code;
      const code = err ? (typeof errCode === 'number' ? errCode : 1) : 0;
      if (errCode === 'ENOENT') stderr = `${cmd} 를 찾을 수 없습니다\n${stderr}`;
      resolve({ code, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

async function cmdSync(cfg: BriefingConfig, flags: { regen: boolean; regenDate?: string; dryRun: boolean }) {
  const groupDir = path.resolve(expandHome(cfg.groupDir));
  if (!existsSync(groupDir) || !(await stat(groupDir)).isDirectory()) {
    throw new UsageError(`나루 그룹 폴더가 없습니다: ${groupDir} (config groupDir 확인)`);
  }

  if (flags.regen) {
    if (flags.regenDate && !/^\d{4}-\d{2}-\d{2}$/.test(flags.regenDate)) throw new UsageError(`--regen 날짜 형식: YYYY-MM-DD (받은 값: ${flags.regenDate})`);
    const r = await run(path.join(REPO_ROOT, 'scripts/make-menu-png.sh'), flags.regenDate ? [flags.regenDate] : [], { cwd: REPO_ROOT });
    process.stdout.write(r.stdout);
    if (r.code !== 0) throw new UsageError(`식단표 PNG 생성 실패:\n${r.stderr.trim()}`);
  }

  const vars = { DESTINATION: cfg.destination };
  const changed: string[] = [];
  for (const f of cfg.files) {
    const src = resolveInside(REPO_ROOT, f.src, 'files.src');
    const dest = resolveInside(groupDir, f.dest, 'files.dest');
    let data: Buffer | string;
    try { data = await readFile(src); } catch {
      const hint = f.src.endsWith('weekly-menu.png') ? ' (scripts/make-menu-png.sh 로 먼저 만들거나 --regen)' : '';
      throw new UsageError(`원본이 없습니다: ${f.src}${hint}`);
    }
    if (f.template) data = renderTemplate(data.toString('utf8'), vars);
    const result = await writeIfChanged(dest, data, flags.dryRun);
    console.log(`${result.padEnd(9)} ${f.src} → ${path.relative(groupDir, dest)}`);
    if (result !== 'unchanged') changed.push(f.dest);
  }

  let instructionsChanged = false;
  if (cfg.standingInstructions) {
    const src = resolveInside(REPO_ROOT, cfg.standingInstructions.src, 'standingInstructions.src');
    const dest = resolveInside(groupDir, cfg.standingInstructions.dest, 'standingInstructions.dest');
    const body = renderTemplate(await readFile(src, 'utf8'), vars);
    let existing = '';
    try { existing = await readFile(dest, 'utf8'); } catch { /* 없음 */ }
    const result = await writeIfChanged(dest, upsertBlock(existing, body), flags.dryRun);
    console.log(`${result.padEnd(9)} ${cfg.standingInstructions.src} → ${path.relative(groupDir, dest)} (표시 구간만)`);
    instructionsChanged = result !== 'unchanged';
  }

  if (flags.dryRun) console.log('(dry-run: 실제로 쓰지 않음)');
  if (instructionsChanged && !flags.dryRun) {
    console.log(`\n상시 지시가 바뀌었습니다. 나루 컨테이너를 다시 시작해야 적용됩니다:\n  ${path.join(expandHome(cfg.nanoclawDir), 'bin/ncl')} groups restart --id ${cfg.agentGroupId}`);
  }
}

// ---- 예약 작업 (ncl) ----

interface NclFrame { ok: boolean; data?: unknown; error?: { code: string; message: string } }

async function ncl(cfg: BriefingConfig, args: string[]): Promise<NclFrame> {
  const bin = path.join(expandHome(cfg.nanoclawDir), 'bin/ncl');
  if (!existsSync(bin)) throw new UsageError(`ncl 을 찾을 수 없습니다: ${bin} (config nanoclawDir 확인)`);
  const r = await run(bin, [...args, '--json']);
  try {
    return JSON.parse(r.stdout) as NclFrame;
  } catch {
    throw new UsageError(`ncl 응답을 읽지 못했습니다 (나노클로 서비스가 실행 중인지 확인):\n${(r.stderr || r.stdout).trim()}`);
  }
}

function must(frame: NclFrame, what: string): unknown {
  if (!frame.ok) throw new UsageError(`${what} 실패 (${frame.error?.code}): ${frame.error?.message}`);
  return frame.data;
}

interface TaskRow { series_id: string; status: string; recurrence: string | null; process_after: string | null }

async function findTask(cfg: BriefingConfig): Promise<TaskRow | undefined> {
  const rows = must(await ncl(cfg, ['tasks', 'list', '--group', cfg.agentGroupId]), 'ncl tasks list') as TaskRow[];
  const prefix = `${taskSlug(cfg.task.name)}-`;
  const found = rows.filter((r) => r.series_id.startsWith(prefix) && /^[0-9a-f]{4}$/.test(r.series_id.slice(prefix.length)));
  if (found.length > 1) {
    throw new UsageError(`같은 이름의 작업이 ${found.length}개 있습니다: ${found.map((r) => r.series_id).join(', ')}\n하나만 남기고 ncl tasks delete --id <id> 로 지우세요.`);
  }
  return found[0];
}

export type InstallPlan = 'create' | 'keep' | 'update-prompt' | 'reschedule' | 'recreate';

/**
 * 단순한 cron("분 시 * * 요일", 한국 시간)의 다음 실행 시각 → "YYYY-MM-DD HH:MM" (ncl --process-after 형식, 그룹 시간대 = 한국).
 * 요일은 *, 숫자, 범위, 쉼표 목록(0·7=일). 이 모양이 아니면 undefined (그때는 지우고 다시 등록).
 * now 로부터 2분 뒤 이후의 첫 때.
 */
export function nextCronRun(cron: string, now = new Date()): string | undefined {
  const m = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7](?:-[0-7])?(?:,[0-7](?:-[0-7])?)*)$/.exec(cron.trim());
  if (!m) return undefined;
  const min = Number(m[1]), hour = Number(m[2]);
  if (min > 59 || hour > 23) return undefined;
  const days = new Set<number>();
  if (m[3] === '*') [0, 1, 2, 3, 4, 5, 6].forEach((d) => days.add(d));
  else for (const part of m[3]!.split(',')) {
    const [a, b] = part.split('-').map(Number) as [number, number | undefined];
    for (let d = a; d <= (b ?? a); d++) days.add(d % 7);
  }
  const kstNow = new Date(now.getTime() + 9 * 3600_000 + 2 * 60_000); // 한국 시간을 UTC 칸에 놓고 계산
  for (let i = 0; i < 8; i++) {
    const c = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth(), kstNow.getUTCDate() + i, hour, min));
    if (c.getTime() >= kstNow.getTime() && days.has(c.getUTCDay())) return c.toISOString().slice(0, 16).replace('T', ' ');
  }
  return undefined;
}

/** install-task 가 할 일. 반복 시각이 설정값과 달라도 --reset-schedule 없이는 지우지 않는다 (DM으로 바꾼 시각·멈춤을 지킴) */
export function planInstallTask(existing: { recurrence: string | null } | undefined, wantRecurrence: string, flags: { update: boolean; resetSchedule: boolean }): InstallPlan {
  if (!existing) return 'create';
  if (!flags.update) return 'keep';
  if (existing.recurrence !== wantRecurrence && flags.resetSchedule) return nextCronRun(wantRecurrence) ? 'reschedule' : 'recreate';
  return 'update-prompt';
}

async function cmdInstallTask(cfg: BriefingConfig, update: boolean, resetSchedule: boolean) {
  const existing = await findTask(cfg);
  const plan = planInstallTask(existing, cfg.task.recurrence, { update, resetSchedule });
  if (existing && plan === 'keep') {
    console.log(`이미 있습니다: ${existing.series_id} (상태 ${existing.status}, 반복 ${existing.recurrence}, 다음 실행 ${existing.process_after})`);
    console.log('프롬프트를 설정값으로 바꾸려면: node scripts/briefing.ts install-task --update (시각까지: --reset-schedule)');
    return;
  }
  if (existing && plan === 'update-prompt') {
    must(await ncl(cfg, ['tasks', 'update', '--id', existing.series_id, '--group', cfg.agentGroupId,
      '--prompt', cfg.task.prompt]), 'ncl tasks update');
    console.log(`프롬프트 갱신: ${existing.series_id} (반복 ${existing.recurrence}, 상태 ${existing.status}, 다음 실행 ${existing.process_after} 그대로)`);
    if (existing.recurrence !== cfg.task.recurrence) {
      console.log(`반복 시각이 설정값(${cfg.task.recurrence})과 다릅니다 — 나루 DM으로 바꾼 시각일 수 있어 그대로 둡니다. 설정값으로 되돌리려면 --update --reset-schedule`);
    }
    return;
  }
  if (existing && plan === 'reschedule') {
    // 지우지 않고 반복 시각 + 다음 실행 시각을 함께 바꾼다 (11/26: 실행 중·세션이 남아 있으면 tasks delete 가 거부됨, 실행 기록도 남김)
    const next = nextCronRun(cfg.task.recurrence)!;
    must(await ncl(cfg, ['tasks', 'update', '--id', existing.series_id, '--group', cfg.agentGroupId,
      '--recurrence', cfg.task.recurrence, '--process-after', next, '--prompt', cfg.task.prompt]), 'ncl tasks update');
    console.log(`반복 시각 되돌림(${existing.recurrence} → ${cfg.task.recurrence}): ${existing.series_id}, 다음 실행 ${next} (한국 시간)${existing.status === 'paused' ? ' — 멈춤 상태는 그대로 (다시: 나루 DM "브리핑 다시 보내줘")' : ''}`);
    return;
  }
  if (existing) {
    // ncl tasks update --recurrence 는 이미 잡힌 다음 실행 시각(process_after)을 다시 계산하지 않는다.
    // 그래서 반복 시각이 바뀌면 지우고 새로 만들어 첫 실행을 새 cron 기준으로 잡는다 (실행 기록은 사라진다).
    must(await ncl(cfg, ['tasks', 'delete', '--id', existing.series_id, '--group', cfg.agentGroupId]), 'ncl tasks delete');
    console.log(`반복 시각 변경(${existing.recurrence} → ${cfg.task.recurrence}): ${existing.series_id} 삭제 후 다시 등록`);
  }
  const data = must(await ncl(cfg, ['tasks', 'create', '--group', cfg.agentGroupId, '--name', cfg.task.name,
    '--recurrence', cfg.task.recurrence, '--prompt', cfg.task.prompt]), 'ncl tasks create') as TaskRow;
  console.log(`등록: ${data.series_id} (반복 ${data.recurrence}, 다음 실행 ${data.process_after} UTC)`);
}

async function cmdRun(cfg: BriefingConfig) {
  const t = await findTask(cfg);
  if (!t) throw new UsageError('예약 작업이 없습니다. 먼저 node scripts/briefing.ts install-task');
  must(await ncl(cfg, ['tasks', 'run', '--id', t.series_id, '--group', cfg.agentGroupId]), 'ncl tasks run');
  console.log(`실행 요청: ${t.series_id} (예약 시각은 그대로). 몇 분 안에 Slack DM으로 도착합니다.`);
}

async function cmdStatus(cfg: BriefingConfig) {
  const t = await findTask(cfg);
  if (!t) { console.log('예약 작업 없음 (node scripts/briefing.ts install-task)'); return; }
  const data = must(await ncl(cfg, ['tasks', 'get', '--id', t.series_id, '--group', cfg.agentGroupId]), 'ncl tasks get');
  console.log(JSON.stringify(data, null, 2));
}

// ---- 내 브리핑 템플릿 (11/26) ----

const TEMPLATE_DIR = path.join(REPO_ROOT, 'naru/briefing/templates');
const MY_BRIEFING = 'briefing/my-briefing.json';
const MY_BRIEFING_PREV = 'briefing/my-briefing.prev.json';

export async function readTemplate(id: string, dir = TEMPLATE_DIR): Promise<MyBriefing> {
  if (!/^[a-z][a-z0-9-]{0,23}$/.test(id)) throw new UsageError(`템플릿 이름 형식: 영문 소문자 (받은 값: ${id})`);
  let raw: unknown;
  try { raw = JSON.parse(await readFile(path.join(dir, `${id}.json`), 'utf8')); } catch {
    throw new UsageError(`템플릿이 없거나 JSON 오류: ${id} (node scripts/briefing.ts template list)`);
  }
  const r = validateMyBriefing(raw);
  if (!r.ok) throw new UsageError(`템플릿 ${id} 형식 오류:\n- ${r.errors.join('\n- ')}`);
  if (r.value.template !== id) throw new UsageError(`템플릿 ${id}.json 의 template 값이 ${r.value.template}`);
  return r.value;
}

export async function listTemplateIds(dir = TEMPLATE_DIR): Promise<string[]> {
  return (await readdir(dir)).filter((f) => /^[a-z][a-z0-9-]{0,23}\.json$/.test(f)).map((f) => f.slice(0, -5)).sort();
}

/** 지금 한국 시간 YYYY-MM-DDTHH:MM+09:00 */
export function kstStamp(now = new Date()): string {
  return `${new Date(now.getTime() + 9 * 3600_000).toISOString().slice(0, 16)}+09:00`;
}

/** 템플릿 → 내 설정 (title·description 빼고 updatedAt) */
export function settingsFromTemplate(t: MyBriefing, now = new Date()): MyBriefing {
  const out: MyBriefing = { version: t.version, template: t.template, updatedAt: kstStamp(now), items: t.items };
  const r = validateMyBriefing(out);
  if (!r.ok) throw new UsageError(`만든 설정이 검사를 통과하지 못함: ${r.errors.join(', ')}`);
  return out;
}

async function readMySettings(groupDir: string): Promise<{ state: 'none' } | { state: 'ok'; value: MyBriefing; text: string } | { state: 'bad'; errors: string[]; text: string }> {
  let text: string;
  try { text = await readFile(path.join(groupDir, MY_BRIEFING), 'utf8'); } catch { return { state: 'none' }; }
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { return { state: 'bad', errors: [`JSON 오류: ${(e as Error).message}`], text }; }
  const r = validateMyBriefing(raw);
  return r.ok ? { state: 'ok', value: r.value, text } : { state: 'bad', errors: r.errors, text };
}

async function cmdTemplate(cfg: BriefingConfig, sub: string | undefined, id: string | undefined, flags: { force: boolean; dryRun: boolean }) {
  const groupDir = path.resolve(expandHome(cfg.groupDir));
  if (sub === 'list') {
    for (const t of await listTemplateIds()) {
      const v = await readTemplate(t);
      console.log(`${t.padEnd(10)} ${v.title ?? ''} — ${v.description ?? ''}\n           ${summarizeBriefing(v)}`);
    }
    if (!existsSync(groupDir)) { console.log(`\n이 PC 설정: 그룹 폴더 없음 (${groupDir})`); return; }
    const cur = await readMySettings(groupDir);
    console.log(`\n이 PC 설정 (${MY_BRIEFING}): ${cur.state === 'none' ? '없음 → 기본 브리핑(full)' : cur.state === 'ok' ? summarizeBriefing(cur.value) : `형식 오류 → 기본 브리핑(full)으로 나감: ${cur.errors.join(', ')}`}`);
    return;
  }
  if (sub !== 'use' || !id) throw new UsageError('사용법: node scripts/briefing.ts template list | template use <이름> [--force] [--dry-run]');
  if (!existsSync(groupDir)) throw new UsageError(`나루 그룹 폴더가 없습니다: ${groupDir} (config groupDir 확인)`);
  const settings = settingsFromTemplate(await readTemplate(id));
  const cur = await readMySettings(groupDir);
  if (cur.state !== 'none' && !flags.force) {
    console.log(`이미 있습니다: ${MY_BRIEFING} (${cur.state === 'ok' ? summarizeBriefing(cur.value) : '형식 오류'}) — 그대로 둡니다. 바꾸려면 --force (지금 설정은 my-briefing.prev.json 으로 남김)`);
    return;
  }
  if (flags.dryRun) {
    console.log(`(dry-run) ${MY_BRIEFING} ← 템플릿 ${id}: ${summarizeBriefing(settings)}`);
    return;
  }
  if (cur.state !== 'none') await writeIfChanged(path.join(groupDir, MY_BRIEFING_PREV), cur.text, false);
  await writeIfChanged(path.join(groupDir, MY_BRIEFING), `${JSON.stringify(settings, null, 2)}\n`, false);
  console.log(`${MY_BRIEFING} ← 템플릿 ${id}: ${summarizeBriefing(settings)}${cur.state !== 'none' ? ' (이전 설정은 my-briefing.prev.json)' : ''}`);
}

// ---- 진입점 ----

export async function main(argv: string[]): Promise<number> {
  const args = [...argv];
  let configPath = path.join(REPO_ROOT, 'config/briefing.json');
  const ci = args.indexOf('--config');
  if (ci >= 0) {
    if (!args[ci + 1]) throw new UsageError('--config 뒤에 경로가 필요합니다');
    configPath = path.resolve(args[ci + 1]!);
    args.splice(ci, 2);
  }
  const [cmd, ...rest] = args;
  const has = (f: string) => rest.includes(f);
  const known = new Set(['--regen', '--dry-run', '--update', '--reset-schedule', '--force']);
  const unknown = rest.filter((a) => a.startsWith('--') && !known.has(a));
  if (unknown.length) throw new UsageError(`알 수 없는 옵션: ${unknown.join(' ')}`);

  const cfg = await loadConfig(configPath);
  switch (cmd) {
    case 'sync': {
      const ri = rest.indexOf('--regen');
      const next = ri >= 0 ? rest[ri + 1] : undefined;
      await cmdSync(cfg, { regen: ri >= 0, regenDate: next && !next.startsWith('--') ? next : undefined, dryRun: has('--dry-run') });
      return 0;
    }
    case 'install-task':
      if (has('--reset-schedule') && !has('--update')) throw new UsageError('--reset-schedule 은 --update 와 함께');
      await cmdInstallTask(cfg, has('--update'), has('--reset-schedule'));
      return 0;
    case 'template': {
      const pos = rest.filter((a) => !a.startsWith('--'));
      await cmdTemplate(cfg, pos[0], pos[1], { force: has('--force'), dryRun: has('--dry-run') });
      return 0;
    }
    case 'run': await cmdRun(cfg); return 0;
    case 'status': await cmdStatus(cfg); return 0;
    default:
      throw new UsageError('사용법: node scripts/briefing.ts <sync [--regen [YYYY-MM-DD]] [--dry-run] | install-task [--update [--reset-schedule]] | template list | template use <이름> [--force] [--dry-run] | run | status> [--config 경로]');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(e instanceof UsageError ? `오류: ${e.message}` : e);
      process.exit(e instanceof UsageError ? 1 : 2);
    },
  );
}
