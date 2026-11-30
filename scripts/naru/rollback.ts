// naru.ts rollback — 스냅샷에서 고른 것만 되돌리기 (로드맵 2단계 R2-4, docs/maintenance.md)
//
// node scripts/naru.ts rollback <스냅샷 id | latest> [--only 부분,…] [--dry-run] [--yes]
//   기본 부분: repo, provider, workflows
//     repo       naru-ai 를 스냅샷 태그로 (git reset --hard, 추적 파일에 변경이 있으면 멈춤)
//                → briefing.ts sync, naru-exec 재시작, docker compose up -d
//     provider   나루 그룹 provider·model 을 스냅샷 값으로
//     workflows  n8n 워크플로를 스냅샷 JSON으로 가져오고, 게시돼 있던 것만 다시 게시 → n8n 재시작
//   골라야 하는 부분:
//     group      나루 그룹 폴더(기억·회의 목표·지시문 복사본)를 스냅샷 것으로 (지금 폴더는 직전 스냅샷 안으로 옮김)
//     image      에이전트 이미지 태그를 스냅샷 때 것으로
//     n8n-data   n8n 전체 데이터(자격 증명·데이터 테이블 포함)를 스냅샷 것으로 (n8n을 멈추고 import:entities, workflows 대신)
//     nanoclaw   나노클로 소스 — 실행하지 않고 할 명령만 보여 줌
// 되돌리기 전에 항상 지금 상태를 스냅샷(before-rollback)으로 남긴다. 끝나면 doctor.

import { existsSync } from 'node:fs';
import { readdir, readFile, rename } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { loadBriefingConfig } from '../briefing.ts';
import { type Runner, defaultRun, doctorFresh, nanoclawRestartHint, waitN8nHealthy } from './doctor.ts';
import { type Manifest, backupRoot, listSnapshots, snapshot } from './snapshot.ts';
import { hostPlatform, requireHost } from './platform.ts';
import { UsageError } from './service.ts';

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
const N8N = 'naru-n8n';

export const ALL_PARTS = ['repo', 'provider', 'workflows', 'group', 'image', 'n8n-data', 'nanoclaw'] as const;
export type Part = (typeof ALL_PARTS)[number];
export const DEFAULT_PARTS: Part[] = ['repo', 'provider', 'workflows'];

export function parseParts(v: string | undefined): Part[] {
  if (v === undefined) return [...DEFAULT_PARTS];
  const parts = v.split(',').map((s) => s.trim()).filter(Boolean);
  if (!parts.length) throw new UsageError('--only 뒤에 부분 이름이 필요합니다');
  for (const p of parts) if (!(ALL_PARTS as readonly string[]).includes(p)) throw new UsageError(`모르는 부분: ${p} (가능: ${ALL_PARTS.join(', ')})`);
  const out = [...new Set(parts)] as Part[];
  // n8n-data 가 워크플로까지 덮으므로 함께 고르면 workflows 는 뺀다
  return out.includes('n8n-data') ? out.filter((p) => p !== 'workflows') : out;
}

/** latest = 가장 최근 스냅샷 중 rollback 이 자동으로 만든 것(before-rollback) 을 뺀 것 */
export function pickSnapshot(all: Manifest[], want: string): Manifest {
  if (want === 'latest') {
    const c = all.filter((m) => !m.id.endsWith('-before-rollback')).sort((a, b) => a.id.localeCompare(b.id));
    const m = c.at(-1);
    if (!m) throw new UsageError('스냅샷이 없습니다 (node scripts/naru.ts snapshot)');
    return m;
  }
  const m = all.find((x) => x.id === want);
  if (!m) throw new UsageError(`스냅샷을 찾지 못했습니다: ${want} (node scripts/naru.ts snapshot list)`);
  return m;
}

/** export:workflow 결과에서 게시돼 있던 워크플로 id */
export function publishedIds(workflows: { id?: string; active?: boolean; activeVersionId?: string | null }[]): string[] {
  return workflows.filter((w) => w.id && (w.active === true || (w.activeVersionId ?? null) !== null)).map((w) => w.id!);
}

/** n8n 출력에서 의미 있는 마지막 줄 몇 개 (로그 머리말 제거) */
export function lastLines(out: string, n = 3): string {
  return out.split('\n').map((l) => l.trim()).filter((l) => l && !/^=+$/.test(l)).slice(-n).join(' / ').slice(0, 400);
}

/** publish:workflow 는 실패해도 오류를 로그로만 남길 수 있어 출력도 본다 */
export function publishFailed(code: number, output: string): boolean {
  return code !== 0 || /Error publishing|not supported|not found/i.test(output);
}

export function providerArgs(cfg: { provider?: string | null; model?: string | null }): { provider: string; model: string } {
  return { provider: cfg.provider ?? 'claude', model: cfg.model ?? '' };
}

export function planLines(m: Manifest, parts: Part[], snapDir: string, extra: { published?: number; workflows?: number; provider?: { provider: string; model: string } }): string[] {
  const l: string[] = [`되돌릴 스냅샷: ${m.id} (${m.createdAt})`, `먼저 지금 상태를 스냅샷 *-before-rollback 으로 남김`, ''];
  for (const p of parts) {
    switch (p) {
      case 'repo': l.push(`• repo      naru-ai → ${m.naruAi.commit.slice(0, 7)} (태그 ${m.naruAi.tag}), 지시문 sync, naru-exec 재시작, docker compose up -d${m.naruAi.diff ? `\n            (그때 커밋 안 된 변경은 ${path.join(snapDir, 'naru-ai.diff')} — 자동으로 적용하지 않음)` : ''}`); break;
      case 'provider': l.push(`• provider  나루 그룹 → ${extra.provider ? `${extra.provider.provider}${extra.provider.model ? ` / ${extra.provider.model}` : ''}` : '(group-config.json 없음 — 건너뜀)'}`); break;
      case 'workflows': l.push(`• workflows n8n 워크플로 ${extra.workflows ?? 0}개 가져오기(모두 게시 해제됨) → 게시돼 있던 ${extra.published ?? 0}개 다시 게시 → n8n 재시작`); break;
      case 'group': l.push(`• group     나루 그룹 폴더 → 스냅샷 것 (지금 폴더는 before-rollback 스냅샷 안 group-naru.replaced/ 로 옮김)`); break;
      case 'image': l.push(`• image     ${m.images.length ? m.images.map((i) => `${i.backup} → ${i.ref}`).join(', ') : '(스냅샷에 이미지 없음 — 건너뜀)'}`); break;
      case 'n8n-data': l.push(`• n8n-data  n8n 멈춤 → import:entities --truncateTables (자격 증명·데이터 테이블·워크플로 전부 스냅샷 것) → 시작${m.n8n.entities === true ? '' : '  ⚠️ 스냅샷에 전체 데이터 없음 — 건너뜀'}`); break;
      case 'nanoclaw': l.push(`• nanoclaw  실행하지 않음 — 할 명령만 보여 줌 (${m.nanoclaw.describe}, 태그 ${m.nanoclaw.tag})`); break;
    }
  }
  return l;
}

async function must(run: Runner, cmd: string, args: string[], what: string, opts?: { cwd?: string; timeoutMs?: number }) {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new UsageError(`${what} 실패 (code ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' / ')}`);
  return r.stdout;
}

async function readWorkflows(dir: string): Promise<{ id?: string; active?: boolean; activeVersionId?: string | null }[]> {
  const files = (await readdir(dir).catch(() => [] as string[])).filter((f) => f.endsWith('.json'));
  const out = [];
  for (const f of files) {
    try { out.push(JSON.parse(await readFile(path.join(dir, f), 'utf8'))); } catch { /* 깨진 파일은 n8n import 가 알려 줌 */ }
  }
  return out;
}

/** 호스트 폴더의 워크플로 JSON 을 n8n 에 가져오고(같은 id 는 덮어씀, 모두 게시 해제됨) publishIds 만 다시 게시. 적용하려면 n8n 재시작 필요 */
export async function importAndPublish(run: Runner, hostDir: string, publishIds: string[], tmpName: string, retryDelayMs = 5000): Promise<{ failed: string[]; reasons: string[] }> {
  const tmpIn = `/tmp/${tmpName}`;
  await must(run, 'docker', ['cp', hostDir, `${N8N}:${tmpIn}`], 'docker cp (워크플로)');
  try {
    await run('docker', ['exec', '-u', 'root', N8N, 'chmod', '-R', 'a+rX', tmpIn]);
    await must(run, 'docker', ['exec', N8N, 'n8n', 'import:workflow', '--separate', `--input=${tmpIn}`], 'n8n import:workflow', { timeoutMs: 300_000 });
    // 여러 번 돌린다: (1) 하위 워크플로(notify-slack 등)가 먼저 게시돼야 부르는 쪽이 게시된다 — 순서는 파일 이름순이라
    // 첫 바퀴에 부르는 쪽이 먼저 실패할 수 있다 (11/23 회사 맥 error-alert·meeting-reminders)
    // (2) 트리거가 있는 워크플로는 게시할 때 외부(구글 등)에 접속해 잠깐 실패할 수 있다 (11/22 watch-conflicts)
    let remaining = [...publishIds];
    let lastOut = new Map<string, string>();
    for (let pass = 0; pass < 3 && remaining.length; pass++) {
      if (pass > 0) await new Promise((ok) => setTimeout(ok, retryDelayMs));
      const still: string[] = [];
      const out = new Map<string, string>();
      for (const id of remaining) {
        const r = await run('docker', ['exec', N8N, 'n8n', 'publish:workflow', `--id=${id}`], { timeoutMs: 120_000 });
        if (publishFailed(r.code, r.stdout + r.stderr)) { still.push(id); out.set(id, r.stdout + r.stderr); }
      }
      lastOut = out;
      if (pass > 0 && still.length === remaining.length) { remaining = still; break; } // 더 나아지지 않음
      remaining = still;
    }
    const failed = remaining;
    const reasons = failed.map((id) => `${id}: ${lastLines(lastOut.get(id) ?? '')}`);
    return { failed, reasons };
  } finally {
    await run('docker', ['exec', '-u', 'root', N8N, 'rm', '-rf', tmpIn]);
  }
}

export interface RollbackOptions { target: string; parts: Part[]; dryRun: boolean; yes: boolean; now?: Date; confirm?: (q: string) => Promise<boolean>; skipWait?: boolean }

export async function rollback(repoRoot: string, opts: RollbackOptions, run: Runner = defaultRun): Promise<{ done: string[]; notes: string[] }> {
  const m = pickSnapshot(await listSnapshots(), opts.target);
  const snapDir = path.join(backupRoot(), m.id);
  const cfg = await loadBriefingConfig(repoRoot);
  const ncl = path.join(expandHome(cfg.nanoclawDir), 'bin/ncl');
  const groupDir = expandHome(cfg.groupDir);

  let provider: { provider: string; model: string } | undefined;
  if (existsSync(path.join(snapDir, 'group-config.json'))) provider = providerArgs(JSON.parse(await readFile(path.join(snapDir, 'group-config.json'), 'utf8')));
  const wfs = await readWorkflows(path.join(snapDir, 'n8n', 'workflows'));
  const pub = publishedIds(wfs);

  console.log(planLines(m, opts.parts, snapDir, { published: pub.length, workflows: wfs.length, provider }).join('\n'));
  if (opts.dryRun) { console.log('\n(dry-run: 아무것도 바꾸지 않음)'); return { done: [], notes: [] }; }

  // repo: 추적 파일 변경이 있으면 시작 전에 멈춘다
  if (opts.parts.includes('repo')) {
    const st = (await run('git', ['-C', repoRoot, 'status', '--porcelain', '--untracked-files=no'])).stdout.trim();
    if (st) throw new UsageError(`naru-ai 에 커밋 안 된 변경이 있습니다. 커밋하거나 git stash 한 뒤 다시:\n${st}`);
  }
  if (!opts.yes) {
    const ok = opts.confirm ? await opts.confirm('되돌릴까요? (yes 입력) ') : await ask('\n되돌릴까요? (yes 입력) ');
    if (!ok) { console.log('그만둠'); return { done: [], notes: [] }; }
  }

  const done: string[] = [];
  const notes: string[] = [];
  const before = await snapshot(repoRoot, { name: 'before-rollback', n8nData: true, now: opts.now }, run);
  console.log(`\n지금 상태를 남김: ${before.dir}${before.manifest.problems.length ? ` (⚠️ ${before.manifest.problems.length}개 — 위 내용 확인)` : ''}`);
  let restartGroup = false;
  let restartN8n = false;

  if (opts.parts.includes('repo')) {
    const head = (await must(run, 'git', ['-C', repoRoot, 'rev-parse', 'HEAD'], 'rev-parse')).trim();
    if (head === m.naruAi.commit) done.push('repo: 이미 스냅샷 커밋 — 그대로');
    else {
      await must(run, 'git', ['-C', repoRoot, 'reset', '--hard', m.naruAi.tag], 'git reset');
      done.push(`repo: ${head.slice(0, 7)} → ${m.naruAi.commit.slice(0, 7)}`);
    }
    const sync = await run(process.execPath, [path.join(repoRoot, 'scripts/briefing.ts'), 'sync'], { cwd: repoRoot });
    if (sync.code === 0) { done.push('지시문 sync'); restartGroup = true; } else notes.push(`briefing.ts sync 실패: ${(sync.stderr || sync.stdout).trim().split('\n')[0]}`);
    const svc = await run(process.execPath, [path.join(repoRoot, 'scripts/naru.ts'), 'service', 'restart'], { cwd: repoRoot });
    if (svc.code === 0) done.push('naru-exec 재시작'); else notes.push('naru-exec 재시작 실패 — node scripts/naru.ts service status');
    const up = await run('docker', ['compose', 'up', '-d'], { cwd: repoRoot, timeoutMs: 300_000 });
    if (up.code === 0) done.push('docker compose up -d'); else notes.push(`docker compose up -d 실패: ${(up.stderr || '').trim().split('\n').pop()}`);
    if (m.naruAi.diff) notes.push(`스냅샷 당시 커밋 안 된 변경: git -C ${repoRoot} apply ${path.join(snapDir, 'naru-ai.diff')} (필요할 때만)`);
  }

  if (opts.parts.includes('provider')) {
    if (!provider) notes.push('provider: 스냅샷에 group-config.json 없음 — 건너뜀');
    else {
      await must(run, ncl, ['groups', 'config', 'update', '--id', cfg.agentGroupId, '--provider', provider.provider, '--model', provider.model], 'ncl groups config update');
      done.push(`provider: ${provider.provider}${provider.model ? ` / ${provider.model}` : ''}`);
      restartGroup = true;
    }
  }

  if (opts.parts.includes('workflows')) {
    if (!wfs.length) notes.push('workflows: 스냅샷에 워크플로 없음 — 건너뜀');
    else {
      const r = await importAndPublish(run, path.join(snapDir, 'n8n', 'workflows'), pub, `naru-rb-${before.manifest.id}`);
      done.push(`workflows: ${wfs.length}개 가져옴`, `workflows: ${pub.length - r.failed.length}/${pub.length}개 다시 게시`);
      if (r.failed.length) notes.push(`게시 실패한 워크플로 — n8n 화면에서 Publish (화면에서 하면 재시작 없이 적용):\n      ${r.reasons.join('\n      ')}`);
      restartN8n = true;
    }
  }

  if (opts.parts.includes('n8n-data')) {
    if (m.n8n.entities !== true) notes.push('n8n-data: 스냅샷에 전체 데이터 없음 — 건너뜀');
    else {
      await must(run, 'docker', ['compose', 'stop', 'n8n'], 'docker compose stop n8n', { cwd: repoRoot, timeoutMs: 120_000 });
      const imp = await run('docker', ['compose', 'run', '--rm', '--no-deps', '-v', `${path.join(snapDir, 'n8n', 'entities')}:/naru-import:ro`, 'n8n', 'import:entities', '--inputDir=/naru-import', '--truncateTables=true'], { cwd: repoRoot, timeoutMs: 600_000 });
      await must(run, 'docker', ['compose', 'start', 'n8n'], 'docker compose start n8n', { cwd: repoRoot, timeoutMs: 120_000 });
      if (imp.code !== 0) throw new UsageError(`n8n import:entities 실패 — n8n은 다시 켰음. 직전 상태로 돌아가려면: rollback ${before.manifest.id} --only n8n-data\n${(imp.stderr || imp.stdout).trim().split('\n').slice(-3).join('\n')}`);
      done.push('n8n-data: 전체 데이터 가져옴');
      if (!opts.skipWait && !(await waitN8nHealthy())) notes.push('n8n 이 90초 안에 응답하지 않음 — docker logs naru-n8n --tail 50');
      restartN8n = false; // 방금 시작함
    }
  }

  if (opts.parts.includes('group')) {
    const tar = path.join(snapDir, 'group-naru.tar.gz');
    if (!existsSync(tar)) notes.push('group: 스냅샷에 그룹 폴더 없음 — 건너뜀');
    else {
      if (existsSync(groupDir)) await rename(groupDir, path.join(before.dir, 'group-naru.replaced'));
      await must(run, 'tar', ['-xzf', tar, '-C', path.dirname(groupDir)], '그룹 폴더 풀기', { timeoutMs: 180_000 });
      done.push(`group: 그룹 폴더 되돌림 (지금 것은 ${path.join(before.dir, 'group-naru.replaced')})`);
      restartGroup = true;
    }
  }

  if (opts.parts.includes('image')) {
    for (const img of m.images) {
      const r = await run('docker', ['tag', img.backup, img.ref]);
      if (r.code === 0) done.push(`image: ${img.backup} → ${img.ref}`); else notes.push(`이미지 태그 실패: ${img.backup} (지웠는지 docker image ls 로 확인)`);
    }
    if (m.images.length) restartGroup = true;
  }

  if (opts.parts.includes('nanoclaw')) {
    const nc = expandHome(cfg.nanoclawDir);
    notes.push([
      `nanoclaw: 직접 하세요 (서비스를 멈추고 다시 빌드해야 해서 자동으로 하지 않음)`,
      `  git -C ${nc} status --short          # 바뀐 파일 확인 (스냅샷의 nanoclaw.diff 와 비교)`,
      `  git -C ${nc} reset --hard ${m.nanoclaw.tag}`,
      `  cd ${nc} && pnpm install --frozen-lockfile && pnpm run build`,
      `  ${hostPlatform() === 'linux' ? nanoclawRestartHint() : 'launchctl kickstart -k gui/$(id -u)/<나노클로 라벨>'}   # doctor 의 "나노클로 서비스" 줄`,
    ].join('\n'));
  }

  if (restartN8n) {
    const r = await run('docker', ['compose', 'restart', 'n8n'], { cwd: repoRoot, timeoutMs: 180_000 });
    if (r.code === 0) done.push('n8n 재시작 (게시 적용)'); else notes.push('n8n 재시작 실패 — docker compose restart n8n');
    if (r.code === 0 && !opts.skipWait) { if (await waitN8nHealthy()) done.push('n8n 응답 확인'); else notes.push('n8n 이 90초 안에 응답하지 않음 — docker logs naru-n8n --tail 50'); }
  }
  if (restartGroup) {
    const r = await run(ncl, ['groups', 'restart', '--id', cfg.agentGroupId]);
    if (r.code === 0) done.push('나루 그룹 재시작'); else notes.push(`ncl groups restart 실패 — 직접: ${ncl} groups restart --id ${cfg.agentGroupId}`);
  }
  return { done, notes };
}

async function ask(q: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(q)).trim().toLowerCase() === 'yes'; } finally { rl.close(); }
}

export async function rollbackMain(repoRoot: string, args: string[]) {
  let target: string | undefined;
  let only: string | undefined;
  let dryRun = false;
  let yes = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i]!;
    if (a === '--only') only = args[++i];
    else if (a === '--dry-run') dryRun = true;
    else if (a === '--yes') yes = true;
    else if (a.startsWith('--')) throw new UsageError(`알 수 없는 옵션: ${a}`);
    else if (target) throw new UsageError('스냅샷은 하나만');
    else target = a;
  }
  if (!target) throw new UsageError('사용법: node scripts/naru.ts rollback <스냅샷 id | latest> [--only repo,provider,workflows,group,image,n8n-data,nanoclaw] [--dry-run] [--yes]');
  if (!dryRun) requireHost();
  const { done, notes } = await rollback(repoRoot, { target, parts: parseParts(only), dryRun, yes });
  if (!done.length && !notes.length) return;
  console.log(`\n한 일:\n${done.map((d) => `  ✅ ${d}`).join('\n')}`);
  if (notes.length) console.log(`\n확인할 것:\n${notes.map((n) => `  ⚠️  ${n}`).join('\n')}`);
  console.log('\n--- doctor ---');
  const s = doctorFresh(repoRoot); // 되돌린 코드로 (같은 프로세스면 되돌리기 전 doctor 가 돎)
  if (s.failed || notes.length) process.exitCode = 1;
}

