// naru.ts doctor — 읽기만 하는 점검 (로드맵 2단계 R2-2, docs/maintenance.md)
//
// node scripts/naru.ts doctor [--mcp] [--all]
//   기본은 짧게: ✅ 줄은 개수만, ⚠️·❌·ℹ️ 만 보여 줌 (12/14). --all: 모든 줄
//   --mcp: scripts/check-mcp-tools.sh 로 n8n MCP 도구 목록까지 본다 (그 스크립트가 .env 에서 N8N_MCP_TOKEN 한 줄만 읽음)
// node scripts/naru.ts mark google-relogin [--at YYYY-MM-DD]
//   n8n 구글 자격 증명을 다시 로그인한 날(기본: 지금, --at 은 한국 시간 지난 날짜)을 ~/.naru/state.json 에 적는다 (테스트 모드 7일 만료 경고용)
//
// 원칙: 아무것도 바꾸지 않는다 (mark 제외). .env 를 열지 않는다. 비밀값을 출력하지 않는다.

import { execFile, spawnSync } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadBriefingConfig, taskSlug } from '../briefing.ts';
import { expectedProvider, readProfileSync } from './profile.ts';
import { judgeNoticePatch, readNoticeTs, readPollLoop } from './runner-patch.ts';
import { summarize as summarizeBriefing, validateMyBriefing } from '../../naru/briefing/my-briefing-check.ts';
import { DEFAULT_PORT, SYSTEMD_UNIT, UsageError, describeProbe, linuxPaths, nodeFromPlist, nodeFromUnit, nodeVersionOk, parseLaunchctlPrint, parseSystemctlShow, paths as execPaths, probe } from './service.ts';
import { hostOs, hostPlatform, requireHost } from './platform.ts';

export type Level = 'ok' | 'warn' | 'fail' | 'info';
/** quiet: 짧게 보기(기본 doctor)에서 숨기는 ℹ️ — 늘 나오는 참고 줄 (12/14) */
export interface Check { level: Level; label: string; detail: string; hint?: string; quiet?: boolean }
export type Runner = (cmd: string, args: string[], opts?: { cwd?: string; timeoutMs?: number }) => Promise<{ code: number; stdout: string; stderr: string }>;

const MARK: Record<Level, string> = { ok: '✅', warn: '⚠️ ', fail: '❌', info: 'ℹ️ ' };

export const defaultRun: Runner = (cmd, args, opts = {}) => new Promise((resolve) => {
  execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeoutMs ?? 30_000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
    const c = (err as { code?: unknown } | null)?.code;
    if (c === 'ENOENT') stderr = `${cmd} 를 찾을 수 없습니다`;
    resolve({ code: err ? (typeof c === 'number' ? c : 127) : 0, stdout: String(stdout), stderr: String(stderr) });
  });
});

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

// ---------- 판정 (순수 함수, 시험 대상) ----------

export function composeImage(composeYml: string): string | undefined {
  return composeYml.match(/^\s*image:\s*(\S+)\s*$/m)?.[1];
}

export function judgeN8nContainer(inspectOut: string, code: number, wantImage: string | undefined): Check {
  if (code !== 0) return { level: 'fail', label: 'n8n 컨테이너', detail: 'naru-n8n 이 없음', hint: 'cd ~/naru-ai && docker compose up -d' };
  const [state, image, restarts] = inspectOut.trim().split('|');
  if (state !== 'running') return { level: 'fail', label: 'n8n 컨테이너', detail: `상태 ${state}`, hint: 'cd ~/naru-ai && docker compose up -d' };
  if (wantImage && image !== wantImage) {
    return { level: 'warn', label: 'n8n 컨테이너', detail: `실행 중 이미지 ${image}, docker-compose.yml 은 ${wantImage}`, hint: 'docker compose pull && docker compose up -d' };
  }
  return { level: 'ok', label: 'n8n 컨테이너', detail: `running, ${image}${restarts && restarts !== '0' ? `, 재시작 ${restarts}번` : ''}` };
}

export function judgePortBinding(portOut: string, code: number): Check {
  const lines = portOut.split('\n').map((l) => l.trim()).filter(Boolean);
  if (code !== 0 || lines.length === 0) return { level: 'fail', label: 'n8n 포트', detail: '5678 공개 정보 없음' };
  const open = lines.filter((l) => !/^127\.0\.0\.1:/.test(l));
  if (open.length) return { level: 'fail', label: 'n8n 포트', detail: `127.0.0.1 밖으로 열림: ${open.join(', ')}`, hint: 'docker-compose.yml ports 는 "127.0.0.1:5678:5678" 이어야 함' };
  return { level: 'ok', label: 'n8n 포트', detail: lines.join(', ') };
}

export function findNanoclawLabel(launchctlList: string): string | undefined {
  const labels = launchctlList.split('\n').map((l) => l.trim().split(/\s+/)[2]).filter((l): l is string => !!l && /^com\.nanoclaw/.test(l));
  return labels[0];
}

export function judgeLaunchd(label: string, printOut: string, code: number, missingHint: string): Check {
  if (code !== 0) return { level: 'fail', label, detail: '등록 안 됨', hint: missingHint };
  const st = parseLaunchctlPrint(printOut);
  if (st.state !== 'running') return { level: 'fail', label, detail: `${st.state ?? '?'}${st.lastExit ? `, 마지막 종료 코드 ${st.lastExit}` : ''}`, hint: missingHint };
  return { level: 'ok', label, detail: `running (pid ${st.pid ?? '?'})` };
}

// ---------- 나노클로 서비스 (맥 launchd / 리눅스 systemd 사용자 유닛 nanoclaw-v2-<slug>) ----------

/** `systemctl --user list-unit-files --no-legend --plain 'nanoclaw*'` 에서 첫 유닛 */
export function findNanoclawUnit(listUnitFiles: string): string | undefined {
  return listUnitFiles.split('\n').map((l) => l.trim().split(/\s+/)[0]).find((u): u is string => !!u && /^nanoclaw[\w.@-]*\.service$/.test(u));
}

/** 나노클로 서비스 이름 (맥: com.nanoclaw* 라벨, 리눅스: nanoclaw*.service). 못 찾으면 undefined */
export async function findNanoclawService(run: Runner, platform: NodeJS.Platform = hostPlatform()): Promise<string | undefined> {
  if (platform === 'linux') return findNanoclawUnit((await run('systemctl', ['--user', 'list-unit-files', '--no-legend', '--plain', 'nanoclaw*'])).stdout);
  return findNanoclawLabel((await run('launchctl', ['list'])).stdout);
}

/** 나노클로 서비스 다시 띄우기 (맥: launchctl kickstart -k gui/<uid>/<라벨>, 리눅스: systemctl --user restart) */
export function restartNanoclawService(run: Runner, name: string, opts: { timeoutMs?: number; uid?: string } = {}, platform: NodeJS.Platform = hostPlatform()) {
  if (platform === 'linux') return run('systemctl', ['--user', 'restart', name], { timeoutMs: opts.timeoutMs });
  return run('launchctl', ['kickstart', '-k', `gui/${opts.uid ?? String(process.getuid?.() ?? 0)}/${name}`], opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : undefined);
}

/** 사람에게 보여 줄 재시작 명령 (이름을 모르면 찾아서 하는 한 줄) */
export function nanoclawRestartHint(name?: string, platform: NodeJS.Platform = hostPlatform()): string {
  if (platform === 'linux') return `systemctl --user restart ${name ?? "$(systemctl --user list-unit-files --no-legend --plain 'nanoclaw*' | awk '{print $1; exit}')"}`;
  return name ? `launchctl kickstart -k gui/$(id -u)/${name}` : 'launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk \'/com\\.nanoclaw/{print $3; exit}\')';
}

/** systemd 사용자 유닛 판정 (judgeLaunchd 의 리눅스 짝) */
export function judgeSystemd(label: string, showOut: string, code: number, missingHint: string): Check {
  const st = code === 0 ? parseSystemctlShow(showOut) : { loaded: false } as ReturnType<typeof parseSystemctlShow>;
  if (!st.loaded) return { level: 'fail', label, detail: '등록 안 됨', hint: missingHint };
  if (st.active !== 'active') return { level: 'fail', label, detail: `${st.active ?? '?'}/${st.sub ?? '?'}${st.exitStatus && st.exitStatus !== '0' ? `, 마지막 종료 코드 ${st.exitStatus}` : ''}`, hint: missingHint };
  return { level: 'ok', label, detail: `running (pid ${st.pid ?? '?'})` };
}

/** 리눅스: n8n 컨테이너 안에서 host.docker.internal:8790 (naru-exec) 에 닿는지 — WSL2 네트워크가 맞는지 보는 줄 */
export function judgeN8nToExec(out: string, code: number): Check {
  const label = 'n8n → naru-exec';
  const st = out.match(/^STATUS (\d+)/m)?.[1];
  if (code === 0 && st === '401') return { level: 'ok', label, detail: 'host.docker.internal:8790 → 401 (정상)' };
  const why = st ? `HTTP ${st}` : (out.match(/^ERR (.+)$/m)?.[1] ?? `exit ${code}`);
  return { level: 'fail', label, detail: `닿지 않음 (${why})`, hint: hostOs() === 'wsl' ? 'Docker Desktop(WSL2 백엔드) + WSL 네트워크 mirrored 인지 — docs/setup.md "Windows (WSL2)"' : 'Docker Desktop 이 아닌 Docker Engine 이면 host.docker.internal 이 127.0.0.1 naru-exec 에 닿지 않음 — docs/setup.md "Windows (WSL2)"' };
}

export const N8N_TO_EXEC_JS = `fetch("http://host.docker.internal:${DEFAULT_PORT}/actions/sync_repos",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}",signal:AbortSignal.timeout(5000)}).then(r=>console.log("STATUS "+r.status)).catch(e=>{console.log("ERR "+(e.cause?.code||e.name));process.exit(3)})`;

export function judgeNanoclawVersion(describe: string, code: number, wantTag: string | null, dirtyCount: number, extraLocal?: string[]): Check {
  if (code !== 0) return { level: 'fail', label: '나노클로 버전', detail: 'git describe 실패 (~/nanoclaw 확인)' };
  const now = describe.trim();
  const dirty = dirtyCount ? `, 바뀐 파일 ${dirtyCount}개` : '';
  if (!wantTag) return { level: 'warn', label: '나노클로 버전', detail: `${now}${dirty} — 고정값 없음`, hint: `config/versions.json 의 nanoclaw.tag 에 "${now}" 를 적는다` };
  // 고정 커밋 위에 이 PC 설치 마법사가 만든 커밋(setup: apply …)과 우리 패치 커밋(naru: …)만 더 있으면 정상
  // (11/23 회사 맥 마법사 커밋, 11/24 공용 봇 패치 — 패치 내용은 relay 점검의 '공용 봇 패치' 줄이 따로 본다)
  if (now !== wantTag && extraLocal?.length && extraLocal.every((s) => /^(setup: apply |naru: )/.test(s))) {
    const wiz = extraLocal.filter((s) => s.startsWith('setup: apply ')).length;
    const ours = extraLocal.length - wiz;
    return { level: 'ok', label: '나노클로 버전', detail: `${wantTag} + 이 PC 마법사 커밋 ${wiz}개${ours ? ` + naru 패치 ${ours}개` : ''}${dirty}` };
  }
  // 고정 커밋 위인데 다른 커밋이 섞였으면 그 제목을 보여 준다 (12/2 동료 맥: 무엇이 섞였는지 doctor 만으로 안 보였음)
  const odd = extraLocal?.filter((s) => !/^(setup: apply |naru: )/.test(s)) ?? [];
  if (now !== wantTag && odd.length) return { level: 'warn', label: '나노클로 버전', detail: `${wantTag} 위에 마법사·naru 패치가 아닌 커밋 ${odd.length}개: ${odd.slice(0, 3).map((s) => `"${s.slice(0, 60)}"`).join(', ')}${odd.length > 3 ? ' …' : ''}${dirty}`, hint: `git -C ~/nanoclaw log --oneline ${wantTag.match(/-g([0-9a-f]+)$/)?.[1] ?? wantTag}..HEAD 로 확인 (설치·패치 외에 직접 받은 커밋인지)` };
  if (now !== wantTag) return { level: 'warn', label: '나노클로 버전', detail: `${now}${dirty}, 고정값 ${wantTag}`, hint: '나노클로를 올렸으면 versions.json 도 함께 바꾼다' };
  return { level: 'ok', label: '나노클로 버전', detail: `${now}${dirty}` };
}

interface NclFrame { ok: boolean; data?: unknown; error?: { code: string; message: string } }

export function parseNcl(stdout: string): NclFrame | undefined {
  try { return JSON.parse(stdout) as NclFrame; } catch { return undefined; }
}

export function judgeProvider(frame: NclFrame | undefined, expected: 'claude' | 'opencode' = 'claude'): Check {
  const label = '나루 모델';
  if (!frame?.ok) return { level: 'fail', label, detail: `ncl groups config get 실패${frame?.error ? `: ${frame.error.message}` : ' (나노클로 서비스 확인)'}` };
  const d = (frame.data ?? {}) as { provider?: string | null; model?: string | null };
  const provider = d.provider ?? null;
  const model = d.model ?? '';
  if (expected === 'opencode') {
    if (provider === 'opencode') return { level: 'ok', label, detail: `opencode (Gemini)${model ? ` / 그룹 모델 ${model}` : ''} — profile 과 같음` };
    return { level: 'warn', label, detail: `${provider ?? 'claude(기본값)'} — profile 은 gemini`, hint: 'node scripts/naru.ts model use gemini' };
  }
  if (provider === null || provider === 'claude') {
    if (model) return { level: 'warn', label, detail: `claude, 그룹 모델 "${model}"`, hint: '되돌릴 때 --model "" 를 빠뜨렸을 수 있음 (docs/gemini-provider.md 7단계)' };
    return { level: 'ok', label, detail: `claude${provider === null ? ' (기본값)' : ''}` };
  }
  return { level: 'warn', label, detail: `${provider}${model ? ` / ${model}` : ''} — 시연 기본값은 claude`, hint: 'docs/gemini-provider.md 7단계로 되돌리기' };
}

interface TaskRow { series_id: string; status?: string; recurrence?: string | null; process_after?: string | null }

export function judgeTasks(frame: NclFrame | undefined, briefingSlug: string): Check[] {
  if (!frame?.ok || !Array.isArray(frame.data)) return [{ level: 'fail', label: '예약 작업', detail: 'ncl tasks list 실패' }];
  const rows = frame.data as TaskRow[];
  const out: Check[] = [];
  const briefing = rows.filter((r) => r.series_id.startsWith(`${briefingSlug}-`));
  if (briefing.length === 0) out.push({ level: 'fail', label: '아침 브리핑', detail: '예약 작업 없음', hint: 'node scripts/briefing.ts install-task' });
  else if (briefing.length > 1) out.push({ level: 'warn', label: '아침 브리핑', detail: `같은 작업이 ${briefing.length}개`, hint: '하나만 남기고 ncl tasks delete' });
  else {
    const b = briefing[0]!;
    const active = !b.status || b.status === 'active' || b.status === 'pending';
    const detail = `${b.series_id}, ${b.status ?? '?'}, ${b.recurrence ?? ''}, 다음 ${b.process_after ?? '?'} (UTC)`;
    // 멈춤은 사용자가 DM으로 멈춘 것일 수 있다 (11/26 내 브리핑) — 오류가 아니라 알림
    if (b.status === 'paused') out.push({ level: 'info', label: '아침 브리핑', detail, hint: '멈춤 — 나루 DM "브리핑 다시 보내줘"로 다시 (시연 전에는 active 여야 함)' });
    else out.push({ level: active ? 'ok' : 'warn', label: '아침 브리핑', detail });
  }
  const goals = rows.filter((r) => r.series_id.startsWith('goal-meeting-diet-'));
  if (goals.length) out.push({ level: 'info', label: '회의 목표 작업', detail: goals.map((g) => g.series_id).join(', '), hint: '시연 전에는 없어야 함 (시연에서 새로 정함)' });
  const others = rows.length - briefing.length - goals.length;
  out.push({ level: 'info', label: '그 밖의 루틴', detail: `${others}개`, quiet: true });
  return out;
}

/** 그룹 폴더 briefing/my-briefing.json → 내 브리핑 줄 (text 가 undefined 면 파일 없음 = 기본 full) */
export function judgeMyBriefing(text: string | undefined): Check {
  const label = '내 브리핑';
  if (text === undefined) return { level: 'ok', label, detail: '설정 파일 없음 → 기본 브리핑(full)' };
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) {
    return { level: 'warn', label, detail: `JSON 오류 → 기본 브리핑(full)으로 나감: ${(e as Error).message.slice(0, 120)}`, hint: '나루 DM "브리핑 처음 상태로" 또는 node scripts/briefing.ts template use full --force' };
  }
  const r = validateMyBriefing(raw);
  if (!r.ok) return { level: 'warn', label, detail: `형식 오류 → 기본 브리핑(full)으로 나감: ${r.errors.slice(0, 3).join(' / ').slice(0, 200)}`, hint: '나루 DM "브리핑 처음 상태로" 또는 node scripts/briefing.ts template use full --force' };
  return { level: 'ok', label, detail: summarizeBriefing(r.value).slice(0, 200) };
}

export function judgeSync(stdout: string, code: number, stderr: string): Check {
  if (code !== 0) return { level: 'warn', label: '지시문 동기화', detail: (stderr || stdout).trim().split('\n')[0] ?? '실패' };
  const changed = stdout.split('\n').filter((l) => /^(created|updated)\s/.test(l)).map((l) => l.replace(/^(created|updated)\s+/, '').split(' → ')[0]);
  if (changed.length) return { level: 'warn', label: '지시문 동기화', detail: `그룹 폴더와 다름: ${changed.join(', ')}`, hint: 'node scripts/briefing.ts sync && ~/nanoclaw/bin/ncl groups restart --id <그룹>' };
  return { level: 'ok', label: '지시문 동기화', detail: '저장소와 같음' };
}

/** naru-exec check-config 결과 → 동기화 레포 줄 (레포 이름만 보여 줌) */
export function judgeRepos(stdout: string, code: number, stderr: string): Check {
  const label = '동기화 레포';
  if (code !== 0) {
    const msg = (stderr || stdout).trim().split('\n').filter((l) => l.trim()).slice(0, 4).join(' / ');
    return { level: 'fail', label, detail: `설정 오류: ${msg.slice(0, 300) || `code ${code}`}`, hint: 'cd naru-exec && npm run check-config' };
  }
  try {
    const j = JSON.parse(stdout) as { repos?: { name: string; default?: boolean; commitSubjects?: boolean; localFiles?: string }[] };
    const r = j.repos ?? [];
    const hidden = r.filter((x) => x.commitSubjects === false).length;
    const local = r.filter((x) => x.localFiles === 'ignore-untracked').length;
    return { level: 'ok', label, detail: `${r.length}개 (${r.map((x) => x.name).join(', ').slice(0, 120)})${hidden ? `, 커밋 제목 숨김 ${hidden}개` : ''}${local ? `, 로컬 파일 허용 ${local}개` : ''}` };
  } catch {
    return { level: 'warn', label, detail: 'check-config 출력을 못 읽음' };
  }
}

export function judgeGoogle(reloginAt: string | undefined, now: Date): Check {
  const label = '구글 재로그인';
  const hint = 'n8n → Credentials → Google Calendar account → Switch account 후: node scripts/naru.ts mark google-relogin';
  if (!reloginAt) return { level: 'warn', label, detail: '기록 없음 (테스트 모드는 7일마다 만료)', hint };
  const days = Math.floor((now.getTime() - new Date(reloginAt).getTime()) / 86_400_000);
  if (!Number.isFinite(days)) return { level: 'warn', label, detail: `기록을 읽지 못함: ${reloginAt}`, hint };
  if (days >= 7) return { level: 'fail', label, detail: `${days}일 지남 — 만료됐을 가능성이 큼`, hint };
  if (days >= 5) return { level: 'warn', label, detail: `${days}일 지남 (7일째 만료)`, hint };
  return { level: 'ok', label, detail: `${days}일 전 (${7 - days}일 남음)` };
}

export function judgeMcp(stdout: string, code: number, stderr: string, expected: string[]): Check {
  const label = 'n8n MCP 도구';
  if (code !== 0) return { level: 'fail', label, detail: (stderr || stdout).trim().split('\n')[0] ?? '실패' };
  const jsonPart = stdout.split('\n== ')[0]!;
  let names: string[];
  try {
    const parsed = JSON.parse(jsonPart) as { result?: { tools?: { name: string }[] } };
    names = (parsed.result?.tools ?? []).map((t) => t.name);
  } catch {
    return { level: 'fail', label, detail: 'tools/list 응답을 읽지 못함' };
  }
  const missing = expected.filter((n) => !names.includes(n));
  const extra = names.filter((n) => !expected.includes(n));
  if (missing.length || extra.length) {
    return { level: 'warn', label, detail: `${missing.length ? `없음: ${missing.join(', ')}` : ''}${missing.length && extra.length ? ' / ' : ''}${extra.length ? `저장소에 없는 도구: ${extra.join(', ')}` : ''}`, hint: 'mcp_naru 노드 이름·Publish 확인' };
  }
  return { level: 'ok', label, detail: `${names.length}개 (저장소 mcp_naru.json 과 같음)` };
}

export function expectedTools(mcpWorkflow: { nodes?: { name: string; type?: string }[] }): string[] {
  return (mcpWorkflow.nodes ?? []).filter((n) => !/Trigger/i.test(n.name) && !/trigger/i.test(n.type ?? '')).map((n) => n.name).sort();
}

/** 터미널 칸 수 기준으로 맞춤 (한글은 2칸) */
export function padWide(s: string, width: number): string {
  let w = 0;
  for (const ch of s) w += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/u.test(ch) ? 2 : 1;
  return s + ' '.repeat(Math.max(1, width - w));
}

/**
 * 점검 결과 → 화면 글.
 * compact(doctor 기본, 12/14): ✅ 줄과 늘 나오는 ℹ️(quiet)는 숨기고 첫 줄에 개수만. ⚠️·❌·나머지 ℹ️ 는 해결 명령과 함께.
 * moreHint: 짧게 볼 때 끝에 붙일 "전부 보기" 안내
 */
export function summarize(checks: Check[], opts: { compact?: boolean; moreHint?: string } = {}): { text: string; failed: number; warned: number } {
  const line = (c: Check) => `${MARK[c.level]} ${padWide(c.label, 18)}${c.detail}${c.hint ? `\n     → ${c.hint}` : ''}`;
  const failed = checks.filter((c) => c.level === 'fail').length;
  const warned = checks.filter((c) => c.level === 'warn').length;
  const verdict = failed ? `❌ 문제 ${failed}개, 확인 필요 ${warned}개` : warned ? `⚠️  확인 필요 ${warned}개 (문제 없음)` : '✅ 모두 정상';
  if (!opts.compact) return { text: [...checks.map(line), '', verdict].join('\n'), failed, warned };
  const shown = checks.filter((c) => c.level === 'warn' || c.level === 'fail' || (c.level === 'info' && !c.quiet));
  const ok = checks.filter((c) => c.level === 'ok').length;
  const info = checks.filter((c) => c.level === 'info').length;
  const more = opts.moreHint ? ` · 전부 보기: ${opts.moreHint}` : '';
  if (!shown.length) return { text: `✅ 모두 정상 (${checks.length}개)${more}`, failed, warned };
  const head = `✅ 정상 ${ok}개${info ? ` · ℹ️ 참고 ${info}개` : ''}`;
  return { text: [head, ...shown.map(line), '', `${verdict}${more}`].join('\n'), failed, warned };
}

// ---------- 상태 파일 (~/.naru/state.json) ----------

export const stateFile = () => path.join(os.homedir(), '.naru', 'state.json');

async function readState(): Promise<Record<string, string>> {
  try { return JSON.parse(await readFile(stateFile(), 'utf8')) as Record<string, string>; } catch { return {}; }
}

/** --at YYYY-MM-DD[ HH:MM] (한국 시간) → ISO. 없으면 지금 */
export function parseAt(v: string | undefined, now = new Date()): string {
  if (v === undefined) return now.toISOString();
  const m = v.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2}))?$/);
  if (!m) throw new UsageError(`--at 형식: YYYY-MM-DD 또는 "YYYY-MM-DD HH:MM" (한국 시간): ${v}`);
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4] ?? '00'}:${m[5] ?? '00'}:00+09:00`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) === 'Invalid') throw new UsageError(`날짜가 잘못됐습니다: ${v}`);
  if (d.getTime() > now.getTime()) throw new UsageError(`앞으로의 날짜는 넣을 수 없습니다: ${v}`);
  return d.toISOString();
}

export async function markMain(args: string[]) {
  const [what, ...rest] = args;
  if (what !== 'google-relogin' || (rest.length && (rest[0] !== '--at' || rest.length !== 2))) {
    throw new UsageError('사용법: node scripts/naru.ts mark google-relogin [--at YYYY-MM-DD]');
  }
  const s = await readState();
  s.googleReloginAt = parseAt(rest[1]);
  await mkdir(path.dirname(stateFile()), { recursive: true, mode: 0o700 });
  const tmp = `${stateFile()}.tmp-${process.pid}`;
  await writeFile(tmp, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
  await rename(tmp, stateFile());
  console.log(`기록: 구글 재로그인 ${s.googleReloginAt} → ${stateFile()}`);
}

// ---------- 점검 실행 ----------

/** n8n 이 다시 뜰 때까지 /healthz 를 기다린다 (재시작 직후용) */
export async function waitN8nHealthy(seconds = 90, sleepMs = 2000): Promise<boolean> {
  const until = Date.now() + seconds * 1000;
  while (Date.now() < until) {
    if ((await getJson('http://127.0.0.1:5678/healthz', 2000)) === 200) return true;
    await new Promise((r) => setTimeout(r, sleepMs));
  }
  return false;
}

function getJson(url: string, timeoutMs = 3000): Promise<number> {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on('timeout', () => { req.destroy(); resolve(0); });
    req.on('error', () => resolve(0));
  });
}

export async function doctor(repoRoot: string, opts: { mcp: boolean }, run: Runner = defaultRun): Promise<Check[]> {
  const platform = requireHost();
  const checks: Check[] = [];
  const versions = JSON.parse(await readFile(path.join(repoRoot, 'config/versions.json'), 'utf8')) as { node: { min: string }; nanoclaw: { tag: string | null }; opencodeSdk?: string };
  const cfg = await loadBriefingConfig(repoRoot);
  const nanoclawDir = expandHome(cfg.nanoclawDir);
  const ncl = path.join(nanoclawDir, 'bin/ncl');
  const uid = String(process.getuid?.() ?? 0);

  // 1. Node
  checks.push(nodeVersionOk(process.version)
    ? { level: 'ok', label: 'Node', detail: process.version }
    : { level: 'fail', label: 'Node', detail: `${process.version} (${versions.node.min} 이상 필요)` });

  // 2. Docker · n8n
  const dinfo = await run('docker', ['info', '--format', '{{.ServerVersion}}']);
  if (dinfo.code !== 0) {
    checks.push({ level: 'fail', label: 'Docker', detail: '응답 없음', hint: 'Docker Desktop 실행 (로그인 시 자동 시작 켜기)' });
  } else {
    checks.push({ level: 'ok', label: 'Docker', detail: `엔진 ${dinfo.stdout.trim()}` });
    const want = composeImage(await readFile(path.join(repoRoot, 'docker-compose.yml'), 'utf8'));
    const ins = await run('docker', ['inspect', 'naru-n8n', '--format', '{{.State.Status}}|{{.Config.Image}}|{{.RestartCount}}']);
    checks.push(judgeN8nContainer(ins.stdout, ins.code, want));
    const port = await run('docker', ['port', 'naru-n8n', '5678/tcp']);
    checks.push(judgePortBinding(port.stdout, port.code));
  }
  const hz = await getJson('http://127.0.0.1:5678/healthz');
  checks.push(hz === 200 ? { level: 'ok', label: 'n8n 응답', detail: '/healthz 200' } : { level: 'fail', label: 'n8n 응답', detail: hz ? `/healthz ${hz}` : '연결 안 됨' });

  // 3. naru-exec
  const ep = platform === 'linux' ? { ...linuxPaths(), plist: linuxPaths().unit } : execPaths();
  if (platform === 'linux') {
    const show = await run('systemctl', ['--user', 'show', SYSTEMD_UNIT, '-p', 'LoadState,ActiveState,SubState,MainPID,NRestarts,Result,ExecMainStatus']);
    checks.push(judgeSystemd('naru-exec 서비스', show.stdout, show.code, 'node scripts/naru.ts service install'));
  } else {
    const eprint = await run('launchctl', ['print', execPaths().target]);
    checks.push(judgeLaunchd('naru-exec 서비스', eprint.stdout, eprint.code, 'node scripts/naru.ts service install'));
  }
  if (existsSync(ep.plist)) {
    const text = await readFile(ep.plist, 'utf8');
    const node = platform === 'linux' ? nodeFromUnit(text) : nodeFromPlist(text);
    if (node && !existsSync(node)) checks.push({ level: 'fail', label: 'naru-exec node', detail: `${node} 없음`, hint: 'Node를 바꿨으면 node scripts/naru.ts service install 다시' });
    else if (node && node !== process.execPath) checks.push({ level: 'info', label: 'naru-exec node', detail: `서비스 ${node}, 지금 셸 ${process.execPath}` });
  }
  const pr = await probe(DEFAULT_PORT);
  checks.push(pr.kind === 'auth_required' ? { level: 'ok', label: 'naru-exec 응답', detail: '401 (정상)' } : { level: 'fail', label: 'naru-exec 응답', detail: describeProbe(pr) });
  if (platform === 'linux' && pr.kind === 'auth_required') {
    // 맥은 Docker Desktop 이 host.docker.internal → 맥 127.0.0.1 로 이어 줘서 확인된 길. 리눅스·WSL2 는 구성에 따라 달라 따로 본다
    const ne = await run('docker', ['exec', 'naru-n8n', 'node', '-e', N8N_TO_EXEC_JS], { timeoutMs: 20_000 });
    checks.push(judgeN8nToExec(ne.stdout, ne.code));
  }
  {
    const cc = await run(process.execPath, ['--env-file-if-exists=.env', 'src/cli.ts', 'check-config'], { cwd: path.join(repoRoot, 'naru-exec'), timeoutMs: 60_000 });
    checks.push(judgeRepos(cc.stdout, cc.code, cc.stderr));
  }

  // 4. 나노클로
  if (platform === 'linux') {
    const unit = await findNanoclawService(run, platform);
    if (!unit) checks.push({ level: 'fail', label: '나노클로 서비스', detail: 'nanoclaw*.service (systemd 사용자 유닛) 등록 안 됨', hint: '나노클로 마법사가 systemd 가 없어 nohup 으로 띄웠을 수 있음 — WSL 이면 systemd=true 뒤 마법사 다시' });
    else {
      const sh = await run('systemctl', ['--user', 'show', unit, '-p', 'LoadState,ActiveState,SubState,MainPID,NRestarts,Result,ExecMainStatus']);
      const c = judgeSystemd('나노클로 서비스', sh.stdout, sh.code, nanoclawRestartHint(unit, platform));
      checks.push({ ...c, detail: `${c.detail} — ${unit}` });
    }
  } else {
    const list = await run('launchctl', ['list']);
    const ncLabel = findNanoclawLabel(list.stdout);
    if (!ncLabel) checks.push({ level: 'fail', label: '나노클로 서비스', detail: 'com.nanoclaw* 등록 안 됨' });
    else {
      const p = await run('launchctl', ['print', `gui/${uid}/${ncLabel}`]);
      const c = judgeLaunchd('나노클로 서비스', p.stdout, p.code, `launchctl kickstart -k gui/$(id -u)/${ncLabel}`);
      checks.push({ ...c, detail: `${c.detail} — ${ncLabel}` });
    }
  }
  const desc = await run('git', ['-C', nanoclawDir, 'describe', '--tags', '--always', '--match', 'v*']);
  const dirty = await run('git', ['-C', nanoclawDir, 'status', '--porcelain']);
  let extraLocal: string[] | undefined;
  const pin = versions.nanoclaw.tag?.match(/-g([0-9a-f]{7,40})$/)?.[1];
  if (pin && desc.code === 0 && desc.stdout.trim() !== versions.nanoclaw.tag) {
    const anc = await run('git', ['-C', nanoclawDir, 'merge-base', '--is-ancestor', pin, 'HEAD']);
    if (anc.code === 0) extraLocal = (await run('git', ['-C', nanoclawDir, 'log', '--format=%s', `${pin}..HEAD`])).stdout.split('\n').filter(Boolean);
  }
  checks.push(judgeNoticePatch(await readPollLoop(nanoclawDir), await readNoticeTs(nanoclawDir)));
  checks.push(judgeNanoclawVersion(desc.stdout, desc.code, versions.nanoclaw.tag, dirty.stdout.split('\n').filter(Boolean).length, extraLocal));
  try {
    const providers = await readFile(path.join(nanoclawDir, 'src/providers/index.ts'), 'utf8');
    if (/opencode/.test(providers)) {
      let sdk = '?';
      try { sdk = (JSON.parse(await readFile(path.join(nanoclawDir, 'container/agent-runner/package.json'), 'utf8')) as { dependencies?: Record<string, string> }).dependencies?.['@opencode-ai/sdk'] ?? '?'; } catch { /* 없음 */ }
      checks.push({ level: sdk !== '?' && versions.opencodeSdk && !sdk.includes(versions.opencodeSdk) ? 'warn' : 'info', label: 'OpenCode', detail: `설치됨 (SDK ${sdk}, 고정 ${versions.opencodeSdk ?? '-'})` });
    }
  } catch { /* 소스 구조가 다르면 건너뜀 */ }

  // 5. 나루 그룹 (ncl)
  let tasksFrame: NclFrame | undefined;
  if (!existsSync(ncl)) checks.push({ level: 'fail', label: 'ncl', detail: `${ncl} 없음` });
  else {
    const g = await run(ncl, ['groups', 'config', 'get', '--id', cfg.agentGroupId, '--json']);
    checks.push(judgeProvider(parseNcl(g.stdout), expectedProvider(readProfileSync())));
    const prof = readProfileSync();
    if (prof.caCert) {
      const { caGaps, caState } = await import('./corp-ca.ts');
      const pem = expandHome(prof.caCert);
      const gaps = caGaps(await caState(run, repoRoot, pem), pem);
      checks.push(gaps.length
        ? { level: 'warn', label: '회사 인증서', detail: gaps.join(' / '), hint: 'node scripts/naru.ts setup (corp-ca 단계)' }
        : { level: 'ok', label: '회사 인증서', detail: `${prof.caCert} — ${platform === 'linux' ? '사용자 환경(environment.d)·나노클로 유닛' : '로그인 LaunchAgent·나노클로 서비스'}·n8n` });
      // 12/14 이미지 빌드에도 회사 인증서 (유선에서 다시 빌드할 때)
      const { judgeBuildCa, readDockerfile, stagedCount } = await import('./build-ca.ts');
      const b = judgeBuildCa(true, await readDockerfile(nanoclawDir), await stagedCount(nanoclawDir));
      if (b) checks.push(b);
    }
    const t = await run(ncl, ['tasks', 'list', '--group', cfg.agentGroupId, '--json']);
    tasksFrame = parseNcl(t.stdout);
    checks.push(...judgeTasks(tasksFrame, taskSlug(cfg.task.name)));
  }

  // 6. 지시문·시연 데이터
  const sync = await run(process.execPath, [path.join(repoRoot, 'scripts/briefing.ts'), 'sync', '--dry-run'], { cwd: repoRoot });
  checks.push(judgeSync(sync.stdout, sync.code, sync.stderr));
  const mails = await readdir(path.join(repoRoot, 'data/mock/mails')).catch(() => [] as string[]);
  const testMails = mails.filter((f) => /^inbox\.test-.*\.json$/.test(f));
  checks.push(testMails.length
    ? { level: 'warn', label: '인젝션 시험 메일', detail: `켜져 있음 (${testMails.join(', ')})`, hint: 'scripts/mail-test.sh off' }
    : { level: 'ok', label: '인젝션 시험 메일', detail: '꺼짐' });
  const groupDir = expandHome(cfg.groupDir);
  checks.push(judgeMyBriefing(await readFile(path.join(groupDir, 'briefing/my-briefing.json'), 'utf8').catch(() => undefined)));
  if (existsSync(path.join(groupDir, 'meetings/goal.json'))) checks.push({ level: 'info', label: '회의 목표', detail: 'meetings/goal.json 있음', hint: '시연 전에는 없어야 함' });

  // 7. 구글 자격 증명
  checks.push(judgeGoogle((await readState()).googleReloginAt, new Date()));

  // 8. MCP 도구 (선택)
  if (opts.mcp) {
    const expected = expectedTools(JSON.parse(await readFile(path.join(repoRoot, 'n8n/workflows/mcp_naru.json'), 'utf8')));
    const m = await run(path.join(repoRoot, 'scripts/check-mcp-tools.sh'), [], { cwd: repoRoot });
    checks.push(judgeMcp(m.stdout, m.code, m.stderr, expected));
  } else {
    checks.push({ level: 'info', label: 'n8n MCP 도구', detail: '건너뜀 (--mcp 로 확인)', quiet: true });
  }

  // 9. 공용 봇 (profile relayUrl 이 있을 때만, 로드맵 3단계)
  if (readProfileSync().relayUrl) {
    const { relayChecks } = await import('./relay.ts');
    checks.push(...(await relayChecks(repoRoot, run)));
  }

  // 10. 잠자기·재부팅 대비 (맥만, 12/10: 깨우기 예약·잠자기 설정·Docker 자동 시작 — troubleshooting 23번)
  if (platform === 'darwin') {
    const { briefingFromRows, powerChecks } = await import('./wake.ts');
    const rows = tasksFrame?.ok && Array.isArray(tasksFrame.data) ? tasksFrame.data as TaskRow[] : undefined;
    const task = (rows && briefingFromRows(rows, taskSlug(cfg.task.name))) ?? { recurrence: cfg.task.recurrence, source: 'config' as const };
    checks.push(...(await powerChecks(run, task)));
  }

  // 11. 로그 크기
  for (const f of ['naru-exec.log', 'naru-exec.err.log']) {
    const p = path.join(ep.logDir, f);
    try {
      const size = statSync(p).size;
      if (size > 20 * 1024 * 1024) checks.push({ level: 'warn', label: '로그 크기', detail: `${f} ${(size / 1024 / 1024).toFixed(0)}MB`, hint: `: > ${p}  (비우기)` });
    } catch { /* 없음 */ }
  }
  return checks;
}

/**
 * update·rollback 끝의 doctor 는 새 프로세스로 돌린다 (11/26 회사 맥).
 * 같은 프로세스에서 부르면 merge·reset 전에 읽어 둔 옛 doctor 코드가 돌아, 이번에 새로 생긴 점검 줄(예: 내 브리핑)이 안 보인다.
 * 출력은 그대로 화면에, 돌려주는 값은 실패 여부.
 */
export function doctorFresh(repoRoot: string, mcp = true): { failed: boolean } {
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/naru.ts'), 'doctor', ...(mcp ? ['--mcp'] : [])], { cwd: repoRoot, stdio: 'inherit' });
  return { failed: r.status !== 0 };
}

export async function doctorMain(repoRoot: string, args: string[]) {
  const unknown = args.filter((a) => a !== '--mcp' && a !== '--all');
  if (unknown.length) throw new UsageError(`알 수 없는 옵션: ${unknown.join(' ')} (doctor [--mcp] [--all])`);
  const mcp = args.includes('--mcp');
  const checks = await doctor(repoRoot, { mcp });
  // 12/14: 기본은 짧게(✅ 숨김), --all 이면 예전처럼 전부
  const s = summarize(checks, args.includes('--all') ? {} : { compact: true, moreHint: `node scripts/naru.ts doctor${mcp ? ' --mcp' : ''} --all` });
  console.log(s.text);
  if (s.failed) process.exitCode = 1;
}

