// naru.ts relay notify — 나루가 먼저 보내는 알림을 받을 봇 고르기 (로드맵 3단계 R3-5, docs/relay.md)
//
// node scripts/naru.ts relay notify                     지금 설정 보기
// node scripts/naru.ts relay notify shared   [--dry-run] [--yes] [--no-snapshot]
// node scripts/naru.ts relay notify personal [--dry-run] [--yes] [--no-snapshot]
//
// 대화는 개인봇·공용 봇 DM 어느 쪽에서나 된다. 나루가 **먼저** 보내는 것만 한쪽으로 모은다 (두 번 오지 않게,
// 충돌 버튼 카드는 알림이 간 DM 의 대화에서만 이어지므로). 한 명령으로 세 곳을 함께 바꾸고 되돌린다:
//   1. 아침 브리핑·회의 목표 보고·대화로 만든 루틴이 보내는 곳 = profile.destination → relayDestination
//      (applyProfile 이 바꿈 → briefing.ts sync 가 지시문에 다시 씀 → 그룹 재시작)
//   2. 충돌 알림(naru-exec notify_conflict) = ~/.naru/notify-route.json (알림마다 읽음, 재시작 없음)
//   3. n8n 직접 알림(notify-slack: 알림만·전달 실패·10분 전·오류) = Slack 노드 → 중계 HTTP Request
//      (renderWorkflow 가 profile.notifyVia 로 바꿔 가져옴, 자격 증명 naru-relay-bot)
// 먼저 스냅샷 *-before-notify-<봇> (rollback --only workflows,repo 로 되돌릴 수 있게). 비밀값은 읽거나 출력하지 않는다.

import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { loadBriefingConfig } from '../briefing.ts';
import { type Runner, defaultRun, parseNcl, waitN8nHealthy } from './doctor.ts';
import { type BriefingLike, type Profile, RELAY_CREDENTIAL, applyProfile, readProfileSync, renderWorkflow, writeProfile } from './profile.ts';
import { type NclMgRow, findRelayMg, judgeNotifyVia, notifyRouteFile, notifyRouteFor, relayChecks } from './relay.ts';
import { importAndPublish } from './rollback.ts';
import { type NclDest, destinationFor } from './setup.ts';
import { clipboardCmd, hostOs } from './platform.ts';
import { UsageError } from './service.ts';

const N8N = 'naru-n8n';
const WORKFLOW = 'n8n/workflows/notify-slack.json';
const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

export type Via = 'personal' | 'shared';

// ---------- 순수 함수 (시험 대상) ----------

/** n8n export:credentials 목록에서 이름·종류가 같은 것 개수 (값은 보지 않음) */
export function countCredential(exported: unknown, want: { name: string; type: string } = RELAY_CREDENTIAL): number {
  const list = (Array.isArray(exported) ? exported : []) as { name?: string; type?: string }[];
  return list.filter((c) => c.name === want.name && c.type === want.type).length;
}

/** 바꾼 뒤의 profile */
export function nextProfile(p: Profile, via: Via, relayDestination?: string): Profile {
  const out: Profile = { ...p };
  if (via === 'shared') {
    out.notifyVia = 'shared';
    if (relayDestination) out.relayDestination = relayDestination;
  } else {
    delete out.notifyVia;
    delete out.relayDestination;
  }
  return out;
}

export function credentialHint(nanoclawEnv: string): string {
  return [
    `n8n 자격 증명 ${RELAY_CREDENTIAL.name} (Bearer Auth) 이 필요합니다. n8n 이 공용 봇 중계로 알림을 보낼 때 씁니다:`,
    `  1. 이 PC 공용 봇 토큰을 화면에 띄우지 않고 클립보드로:  grep '^SLACK_BOT_TOKEN_RELAY=' ${nanoclawEnv} | cut -d= -f2- | tr -d '\\n' | ${clipboardCmd()}`,
    '  2. n8n(http://localhost:5678) → Overview → Credentials → Create credential → Bearer Auth',
    `     이름 ${RELAY_CREDENTIAL.name} (그대로), Bearer Token 칸에 ${hostOs() === 'macos' ? '⌘V' : 'Ctrl+V'} → Save`,
    '  3. 다시: node scripts/naru.ts relay notify shared',
    '  (relay pair 로 다시 연결하면 토큰이 바뀌므로 이 자격 증명도 다시 붙여 넣는다)',
  ].join('\n');
}

export function planLines(via: Via, p: Profile, dest: string | undefined, personalDest: string): string[] {
  const dm = p.relayDmPlatformId ?? '-';
  return via === 'shared'
    ? [
        `알림 받을 봇을 공용 봇(shared)으로 바꿉니다:`,
        `  1. 브리핑·목표 보고·루틴 보낼 곳  ${personalDest} → ${dest}  (지시문 sync, 나루 그룹 재시작)`,
        `  2. 충돌 알림 버튼 카드            ${notifyRouteFile()} 에 instance slack-relay, ${dm}`,
        `  3. n8n 알림(10분 전·오류·알림만)  notify-slack 을 중계 ${p.relayUrl}/api/chat.postMessage 로 (가져오기·게시, n8n 재시작)`,
      ]
    : [
        `알림 받을 봇을 개인봇(personal)으로 되돌립니다:`,
        `  1. 브리핑·목표 보고·루틴 보낼 곳  → ${personalDest}  (지시문 sync, 나루 그룹 재시작)`,
        `  2. 충돌 알림 버튼 카드            ${notifyRouteFile()} 지움 → naru-exec 설정(개인봇 DM)`,
        '  3. n8n 알림                       notify-slack 을 Slack 노드(naru-slack-bot)로 (가져오기·게시, n8n 재시작)',
      ];
}

// ---------- 실행 ----------

export interface NotifyOptions { dryRun?: boolean; yes?: boolean; snapshot?: boolean; skipWait?: boolean; confirm?: (q: string) => Promise<boolean>; print?: (s: string) => void }

async function n8nCredentials(run: Runner): Promise<unknown> {
  const tmp = `/tmp/naru-notify-creds-${process.pid}.json`;
  const r = await run('docker', ['exec', N8N, 'n8n', 'export:credentials', '--all', `--output=${tmp}`], { timeoutMs: 120_000 });
  if (r.code !== 0) {
    if (/No credentials found/i.test(r.stdout + r.stderr)) return [];
    throw new UsageError(`n8n 자격 증명 목록을 못 읽음: ${(r.stderr || r.stdout).trim().split('\n').pop()?.slice(0, 200) ?? ''}`);
  }
  const cat = await run('docker', ['exec', N8N, 'cat', tmp]);
  await run('docker', ['exec', N8N, 'rm', '-f', tmp]);
  try { return JSON.parse(cat.stdout); } catch { throw new UsageError('n8n 자격 증명 목록 형식을 못 읽음'); }
}

export async function setNotifyVia(repoRoot: string, via: Via, opts: NotifyOptions = {}, run: Runner = defaultRun): Promise<{ done: string[]; notes: string[] }> {
  const print = opts.print ?? console.log;
  const prof = readProfileSync();
  const cfg = await loadBriefingConfig(repoRoot);
  const nanoclawDir = expandHome(cfg.nanoclawDir);
  const ncl = path.join(nanoclawDir, 'bin/ncl');
  const repoBriefing = JSON.parse(await readFile(path.join(repoRoot, 'config/briefing.json'), 'utf8')) as BriefingLike;
  const personalDest = applyProfile(repoBriefing, nextProfile(prof, 'personal')).destination;

  let dest: string | undefined;
  if (via === 'shared') {
    if (!prof.relayUrl || !prof.relayDmPlatformId) throw new UsageError('공용 봇이 연결되지 않았습니다 — docs/relay.md R3-3 (relay pair → relay status ✅) 먼저');
    const fails = (await relayChecks(repoRoot, run)).filter((c) => c.level === 'fail' && c.label !== '알림 받을 봇');
    if (fails.length) throw new UsageError(`공용 봇 연결이 아직 정상이 아닙니다 (node scripts/naru.ts relay status):\n  ${fails.map((c) => `${c.label}: ${c.detail}`).join('\n  ')}`);
    const mgs = (parseNcl((await run(ncl, ['messaging-groups', 'list', '--json'])).stdout)?.data ?? []) as NclMgRow[];
    const dests = (parseNcl((await run(ncl, ['destinations', 'list', '--json'])).stdout)?.data ?? []) as NclDest[];
    const mg = findRelayMg(Array.isArray(mgs) ? mgs : [], prof.relayDmPlatformId);
    dest = mg ? destinationFor(Array.isArray(dests) ? dests : [], cfg.agentGroupId, mg.id) : undefined;
    if (!dest) throw new UsageError(`공용 봇 DM(${prof.relayDmPlatformId})의 destination 이 나루 그룹에 없습니다 — ${ncl} destinations list 로 확인 (wirings create 로 연결하면 생김)`);
    const n = countCredential(await n8nCredentials(run));
    if (n === 0) throw new UsageError(credentialHint(path.join(nanoclawDir, '.env')));
    if (n > 1) throw new UsageError(`n8n 자격 증명 ${RELAY_CREDENTIAL.name} 이 ${n}개입니다 — 하나만 남기기 (이름으로 연결하므로)`);
  }

  for (const l of planLines(via, prof, dest, personalDest)) print(l);
  if (opts.dryRun) return { done: [], notes: ['--dry-run: 바꾸지 않음'] };
  if (!opts.yes) {
    const ok = await (opts.confirm ?? ask)('진행하려면 yes: ');
    if (!ok) return { done: [], notes: ['취소함'] };
  }

  const done: string[] = [];
  const notes: string[] = [];
  if (opts.snapshot !== false) {
    const r = await run(process.execPath, [path.join(repoRoot, 'scripts/naru.ts'), 'snapshot', `before-notify-${via}`, '--no-n8n-data'], { timeoutMs: 600_000 });
    if (r.code !== 0) throw new UsageError(`스냅샷 실패 — 바꾸지 않았습니다: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
    done.push(`스냅샷 before-notify-${via}`);
  }

  // 1·2. profile 과 naru-exec 경로 파일 (충돌 알림은 다음 알림부터)
  const next = nextProfile(prof, via, dest);
  await writeProfile(next);
  if (via === 'shared') await writeFile(notifyRouteFile(), `${JSON.stringify(notifyRouteFor(next), null, 2)}\n`, { mode: 0o600 });
  else await rm(notifyRouteFile(), { force: true });
  done.push(`profile notifyVia=${via}${dest ? `, relayDestination=${dest}` : ''}`, via === 'shared' ? '충돌 알림 → 공용 봇 DM' : '충돌 알림 → 개인봇 DM');

  // 3. n8n notify-slack
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'naru-notify-'));
  try {
    const rendered = renderWorkflow(await readFile(path.join(repoRoot, WORKFLOW), 'utf8'), next).text;
    await writeFile(path.join(tmp, 'notify-slack.json'), rendered, { mode: 0o600 });
    const j = JSON.parse(rendered) as { id?: string; active?: boolean };
    const r = await importAndPublish(run, tmp, j.id && j.active ? [j.id] : [], `naru-notify-${process.pid}`);
    if (r.failed.length) notes.push(`notify-slack 게시 실패 — n8n 화면에서 Publish:\n      ${r.reasons.join('\n      ')}`);
    else done.push(`n8n notify-slack → ${via === 'shared' ? '공용 봇 중계' : 'Slack 노드(개인봇)'}`);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
  const rs = await run('docker', ['compose', 'restart', 'n8n'], { cwd: repoRoot, timeoutMs: 180_000 });
  if (rs.code === 0) {
    done.push('n8n 재시작');
    if (!opts.skipWait) { if (await waitN8nHealthy()) done.push('n8n 응답 확인'); else notes.push('n8n 이 90초 안에 응답하지 않음 — docker logs naru-n8n --tail 50'); }
  } else notes.push('n8n 재시작 실패 — docker compose restart n8n');

  // 1. 지시문 다시 쓰기 → 그룹 재시작
  const s = await run(process.execPath, [path.join(repoRoot, 'scripts/briefing.ts'), 'sync'], { cwd: repoRoot });
  if (s.code === 0) done.push('지시문 sync (보낼 곳)'); else notes.push(`briefing.ts sync 실패: ${(s.stderr || s.stdout).trim().split('\n')[0]}`);
  const g = await run(ncl, ['groups', 'restart', '--id', cfg.agentGroupId]);
  if (g.code === 0) done.push('나루 그룹 재시작'); else notes.push(`ncl groups restart 실패 — 직접: ${ncl} groups restart --id ${cfg.agentGroupId}`);

  notes.push(`이미 만들어 둔 회의 목표 보고·대화로 만든 루틴은 만들 때의 보낼 곳을 그대로 씁니다 (${ncl} tasks list 로 확인, 바꾸려면 다시 만들기)`);
  return { done, notes };
}

async function ask(q: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(q)).trim().toLowerCase() === 'yes'; } finally { rl.close(); }
}

export async function notifyMain(repoRoot: string, args: string[], run: Runner = defaultRun) {
  const [which, ...rest] = args;
  if (which === undefined) {
    const p = readProfileSync();
    let route: string | undefined;
    try { route = existsSync(notifyRouteFile()) ? await readFile(notifyRouteFile(), 'utf8') : undefined; } catch { route = undefined; }
    const c = judgeNotifyVia(p, route);
    console.log(`${c.level === 'ok' ? '✅' : c.level === 'warn' ? '⚠️' : '❌'} ${c.label}: ${c.detail}${c.hint ? `\n   → ${c.hint}` : ''}`);
    return;
  }
  if (which !== 'personal' && which !== 'shared') throw new UsageError('사용법: node scripts/naru.ts relay notify [personal|shared] [--dry-run] [--yes] [--no-snapshot]');
  const opts: NotifyOptions = {};
  for (const a of rest) {
    if (a === '--dry-run') opts.dryRun = true;
    else if (a === '--yes') opts.yes = true;
    else if (a === '--no-snapshot') opts.snapshot = false;
    else throw new UsageError(`알 수 없는 인자: ${a}`);
  }
  const r = await setNotifyVia(repoRoot, which, opts, run);
  for (const d of r.done) console.log(`→ ${d}`);
  for (const n of r.notes) console.log(`ℹ️  ${n}`);
  if (r.done.length) console.log(`\n확인: node scripts/naru.ts relay notify  (그리고 docs/relay.md R3-5 확인표)`);
}
