// naru.ts update — 저장소의 새 버전을 내 맥에 적용 (로드맵 2단계 R2-5, docs/maintenance.md)
//
// node scripts/naru.ts update [--dry-run] [--yes]
//   1. naru-ai 추적 파일에 변경이 없고 main 인지 확인 → git fetch origin main
//   2. 앞으로만 갈 수 있는지(fast-forward) 확인, 바뀐 파일을 종류별로 나눠 할 일을 보여 줌 (--dry-run 은 여기까지)
//   3. yes 확인 → snapshot before-update → git merge --ff-only origin/main
//   4. 종류별 적용: compose 이미지, n8n 설정 마운트 재시작, 워크플로 가져오기·게시, 지시문 sync, naru-exec 재시작, 나루 그룹 재시작
//   5. doctor. 문제가 있으면 rollback 명령을 알려 줌
// 나노클로(upstream)는 건드리지 않는다.

import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { loadBriefingConfig } from '../briefing.ts';
import { type Runner, defaultRun, doctor, summarize, waitN8nHealthy } from './doctor.ts';
import { importAndPublish } from './rollback.ts';
import { readProfileSync, renderWorkflow } from './profile.ts';
import { snapshot } from './snapshot.ts';
import { UsageError } from './service.ts';

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

export interface Changes {
  compose: boolean; // docker-compose.yml
  n8nConfig: boolean; // 파일 하나로 마운트한 설정 → n8n 재시작
  workflows: string[]; // n8n/workflows/*.json (바뀌거나 새로 생긴 것)
  workflowsDeleted: string[];
  instructions: string[]; // 그룹 폴더로 복사되는 것
  naruExec: string[]; // naru-exec 코드·설정 → 서비스 재시작
  tools: string[]; // 관리 명령 자체 (scripts/naru*)
  other: string[];
}

/** `git diff --name-status HEAD origin/main` 을 종류별로. syncSources = briefing.json 의 복사 원본들 */
export function classify(nameStatus: string, syncSources: string[]): Changes {
  const c: Changes = { compose: false, n8nConfig: false, workflows: [], workflowsDeleted: [], instructions: [], naruExec: [], tools: [], other: [] };
  for (const line of nameStatus.split('\n').map((l) => l.trim()).filter(Boolean)) {
    const parts = line.split('\t');
    const status = parts[0]!;
    const file = parts.at(-1)!; // 이름 바뀜(R)이면 새 이름
    const deleted = status.startsWith('D');
    if (file === 'docker-compose.yml') c.compose = true;
    else if (file === 'config/briefing-sources.json') c.n8nConfig = true;
    else if (/^n8n\/workflows\/[^/]+\.json$/.test(file)) (deleted ? c.workflowsDeleted : c.workflows).push(file);
    else if (file.startsWith('naru/') || file === 'config/briefing.json' || syncSources.includes(file)) c.instructions.push(file);
    else if (file.startsWith('naru-exec/') && !file.startsWith('naru-exec/test/') && !file.endsWith('.md')) c.naruExec.push(file);
    else if (file === 'config/repos.demo.json' || file === 'config/naru-notify.json') c.naruExec.push(file);
    else if (/^scripts\/naru(\.ts|\/)/.test(file)) c.tools.push(file);
    else c.other.push(file);
    if (status.startsWith('R') && parts.length === 3 && /^n8n\/workflows\//.test(parts[1]!)) c.workflowsDeleted.push(parts[1]!);
  }
  return c;
}

export function planUpdate(commits: string, c: Changes): string[] {
  const l = ['들어올 커밋:', ...commits.trim().split('\n').map((x) => `  ${x}`), '', '할 일:'];
  const n = l.length;
  if (c.compose) l.push('• docker-compose.yml → docker compose pull && docker compose up -d');
  if (c.n8nConfig) l.push('• config/briefing-sources.json → n8n 재시작 (파일 마운트)');
  if (c.workflows.length) l.push(`• 워크플로 ${c.workflows.length}개 가져오기 → active 인 것만 다시 게시 → n8n 재시작: ${c.workflows.map((f) => path.basename(f, '.json')).join(', ')}`);
  if (c.workflowsDeleted.length) l.push(`• 저장소에서 지운 워크플로 ${c.workflowsDeleted.length}개 — n8n 에서는 지우지 않음 (필요하면 화면에서): ${c.workflowsDeleted.map((f) => path.basename(f, '.json')).join(', ')}`);
  if (c.instructions.length) l.push(`• 지시문 ${c.instructions.length}개 → briefing.ts sync → 나루 그룹 재시작`);
  if (c.naruExec.length) l.push(`• naru-exec ${c.naruExec.length}개 → service restart`);
  if (c.tools.length) l.push(`• 관리 명령(scripts/naru*) ${c.tools.length}개 — 다음 실행부터 새 것`);
  if (c.other.length) l.push(`• 그 밖에 ${c.other.length}개 (문서·시험 등) — 할 일 없음`);
  if (l.length === n) l.push('• 없음');
  return l;
}

/** 실패했을 때 되돌릴 부분 */
export function rollbackParts(c: Changes): string {
  const parts = ['repo'];
  if (c.workflows.length) parts.push('workflows');
  return parts.join(',');
}

export interface UpdateOptions { dryRun: boolean; yes: boolean; now?: Date; confirm?: (q: string) => Promise<boolean>; skipWait?: boolean }

export async function update(repoRoot: string, opts: UpdateOptions, run: Runner = defaultRun): Promise<{ done: string[]; notes: string[]; snapshotId?: string; changes?: Changes }> {
  const git = (args: string[], timeoutMs?: number) => run('git', ['-C', repoRoot, ...args], { timeoutMs });
  const branch = (await git(['rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  if (branch !== 'main') throw new UsageError(`main 브랜치에서만 합니다 (지금 ${branch})`);
  const dirty = (await git(['status', '--porcelain', '--untracked-files=no'])).stdout.trim();
  if (dirty) throw new UsageError(`naru-ai 에 커밋 안 된 변경이 있습니다. 커밋하거나 git stash 한 뒤 다시:\n${dirty}`);
  const f = await git(['fetch', 'origin', 'main'], 120_000);
  if (f.code !== 0) throw new UsageError(`git fetch 실패: ${(f.stderr || f.stdout).trim().split('\n').pop()}`);
  const head = (await git(['rev-parse', 'HEAD'])).stdout.trim();
  const remote = (await git(['rev-parse', 'origin/main'])).stdout.trim();
  if (head === remote) { console.log(`이미 최신입니다 (${head.slice(0, 7)})`); return { done: [], notes: [] }; }
  const anc = await git(['merge-base', '--is-ancestor', 'HEAD', 'origin/main']);
  if (anc.code !== 0) throw new UsageError('로컬 main 에 origin 에 없는 커밋이 있어 앞으로만 갈 수 없습니다. 먼저 push 하거나 정리하세요 (update 는 merge·rebase 하지 않음)');

  const cfg = await loadBriefingConfig(repoRoot);
  const syncSources = [...cfg.files.map((x) => x.src), ...(cfg.standingInstructions ? [cfg.standingInstructions.src] : [])];
  const changes = classify((await git(['diff', '--name-status', '-M', 'HEAD', 'origin/main'])).stdout, syncSources);
  const commits = (await git(['log', '--oneline', '--no-decorate', 'HEAD..origin/main'])).stdout;
  console.log(planUpdate(commits, changes).join('\n'));
  if (opts.dryRun) { console.log('\n(dry-run: 아무것도 바꾸지 않음)'); return { done: [], notes: [], changes }; }
  if (!opts.yes) {
    const ok = opts.confirm ? await opts.confirm('적용할까요? (yes 입력) ') : await ask('\n적용할까요? (yes 입력) ');
    if (!ok) { console.log('그만둠'); return { done: [], notes: [], changes }; }
  }

  const done: string[] = [];
  const notes: string[] = [];
  const snap = await snapshot(repoRoot, { name: 'before-update', n8nData: true, now: opts.now }, run);
  console.log(`\n지금 상태를 남김: ${snap.dir}${snap.manifest.problems.length ? ` (⚠️ ${snap.manifest.problems.length}개)` : ''}`);
  const m = await git(['merge', '--ff-only', 'origin/main']);
  if (m.code !== 0) throw new UsageError(`git merge --ff-only 실패: ${(m.stderr || m.stdout).trim()}`);
  done.push(`naru-ai ${head.slice(0, 7)} → ${remote.slice(0, 7)}`);

  let restartN8n = false;
  let restartGroup = false;
  const ncl = path.join(expandHome(cfg.nanoclawDir), 'bin/ncl');

  if (changes.compose) {
    const p = await run('docker', ['compose', 'pull'], { cwd: repoRoot, timeoutMs: 900_000 });
    if (p.code !== 0) notes.push(`docker compose pull 실패: ${(p.stderr || '').trim().split('\n').pop()}`);
    const u = await run('docker', ['compose', 'up', '-d'], { cwd: repoRoot, timeoutMs: 300_000 });
    if (u.code === 0) done.push('docker compose up -d'); else notes.push(`docker compose up -d 실패: ${(u.stderr || '').trim().split('\n').pop()}`);
    if (u.code === 0 && !opts.skipWait && !(await waitN8nHealthy())) notes.push('n8n 이 90초 안에 응답하지 않음 — docker logs naru-n8n --tail 50');
  }
  if (changes.n8nConfig) restartN8n = true;
  if (changes.workflows.length) {
    const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'naru-wf-'));
    const pub: string[] = [];
    try {
      const profile = readProfileSync();
      for (const f of changes.workflows) {
        // 저장소 워크플로는 집 맥 값 → 이 PC의 캘린더·Slack id 로 바꿔서 가져온다 (profile 없으면 그대로)
        const rendered = renderWorkflow(await readFile(path.join(repoRoot, f), 'utf8'), profile).text;
        await writeFile(path.join(tmp, path.basename(f)), rendered, { mode: 0o600 });
        const j = JSON.parse(rendered) as { id?: string; active?: boolean };
        if (!j.id) notes.push(`${f}: id 가 없어 새 워크플로로 들어갈 수 있음 — n8n 화면에서 중복 확인`);
        if (j.id && j.active) pub.push(j.id);
      }
      const r = await importAndPublish(run, tmp, pub, `naru-up-${snap.manifest.id}`);
      done.push(`워크플로 ${changes.workflows.length}개 가져옴, ${pub.length - r.failed.length}/${pub.length}개 게시`);
      if (r.failed.length) notes.push(`게시 실패한 워크플로 — n8n 화면에서 Publish (화면에서 하면 재시작 없이 적용):\n      ${r.reasons.join('\n      ')}`);
    } catch (e) {
      notes.push(`워크플로 가져오기 실패: ${(e as Error).message}`);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
    restartN8n = true;
  }
  if (changes.instructions.length) {
    const s = await run(process.execPath, [path.join(repoRoot, 'scripts/briefing.ts'), 'sync'], { cwd: repoRoot });
    if (s.code === 0) { done.push('지시문 sync'); restartGroup = true; } else notes.push(`briefing.ts sync 실패: ${(s.stderr || s.stdout).trim().split('\n')[0]}`);
  }
  if (changes.naruExec.length) {
    const s = await run(process.execPath, [path.join(repoRoot, 'scripts/naru.ts'), 'service', 'restart'], { cwd: repoRoot });
    if (s.code === 0) done.push('naru-exec 재시작'); else notes.push('naru-exec 재시작 실패 — node scripts/naru.ts service status');
  }
  if (restartN8n) {
    const r = await run('docker', ['compose', 'restart', 'n8n'], { cwd: repoRoot, timeoutMs: 180_000 });
    if (r.code === 0) done.push('n8n 재시작'); else notes.push('n8n 재시작 실패 — docker compose restart n8n');
    if (r.code === 0 && !opts.skipWait) { if (await waitN8nHealthy()) done.push('n8n 응답 확인'); else notes.push('n8n 이 90초 안에 응답하지 않음 — docker logs naru-n8n --tail 50'); }
  }
  if (restartGroup) {
    const r = await run(ncl, ['groups', 'restart', '--id', cfg.agentGroupId]);
    if (r.code === 0) done.push('나루 그룹 재시작'); else notes.push(`ncl groups restart 실패 — 직접: ${ncl} groups restart --id ${cfg.agentGroupId}`);
  }
  if (changes.workflowsDeleted.length) notes.push(`저장소에서 지운 워크플로는 n8n 에 남아 있음: ${changes.workflowsDeleted.join(', ')}`);
  return { done, notes, snapshotId: snap.manifest.id, changes };
}

async function ask(q: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await rl.question(q)).trim().toLowerCase() === 'yes'; } finally { rl.close(); }
}

export async function updateMain(repoRoot: string, args: string[]) {
  const unknown = args.filter((a) => a !== '--dry-run' && a !== '--yes');
  if (unknown.length) throw new UsageError(`알 수 없는 옵션: ${unknown.join(' ')}`);
  const dryRun = args.includes('--dry-run');
  if (process.platform !== 'darwin' && !dryRun) throw new UsageError('macOS에서만 동작합니다 (--dry-run 은 어디서나 됨)');
  const r = await update(repoRoot, { dryRun, yes: args.includes('--yes') });
  if (!r.snapshotId) return;
  console.log(`\n한 일:\n${r.done.map((d) => `  ✅ ${d}`).join('\n')}`);
  if (r.notes.length) console.log(`\n확인할 것:\n${r.notes.map((n) => `  ⚠️  ${n}`).join('\n')}`);
  console.log('\n--- doctor ---');
  const s = summarize(await doctor(repoRoot, { mcp: true }));
  console.log(s.text);
  if (s.failed || r.notes.length) {
    console.log(`\n문제가 있으면 되돌리기: node scripts/naru.ts rollback ${r.snapshotId} --only ${rollbackParts(r.changes!)}`);
    process.exitCode = 1;
  }
}
