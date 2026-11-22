// naru.ts snapshot — 바꾸기 전 상태 남기기 (로드맵 2단계 R2-3, docs/maintenance.md)
//
// node scripts/naru.ts snapshot [이름] [--no-n8n-data]
//   ~/naru-backups/<YYYYMMDD-HHMMSS>[-이름]/ (권한 700)에 남긴다:
//     manifest.json        무엇을 어디에 남겼는지
//     naru-ai.diff         저장소의 커밋 안 된 변경 (있을 때만, .env 는 git 밖이라 안 들어감)
//     nanoclaw.diff        나노클로 소스의 커밋 안 된 변경 (있을 때만)
//     n8n/workflows/       n8n export:workflow --backup (워크플로 JSON, 저장소와 비교용)
//     n8n/entities/        n8n export:entities (자격 증명·데이터 테이블 포함, n8n 암호화 키로 암호화됨)
//     group-naru.tar.gz    나루 그룹 폴더 (기억, 회의 목표, 지시문 복사본)
//     group-config.json    ncl groups config get
//     tasks.json           ncl tasks list
//   + git 태그 naru-snap-<시각> (naru-ai, ~/nanoclaw, 로컬만), 에이전트 이미지 태그 :naru-snap-<시각>
// node scripts/naru.ts snapshot list
//
// 넣지 않는 것: .env 파일들, OneCLI 볼트, n8n 볼륨 원본. 비밀값을 출력하지 않는다.

import { existsSync } from 'node:fs';
import { chmod, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { validateConfig } from '../briefing.ts';
import { type Runner, defaultRun, parseNcl } from './doctor.ts';
import { UsageError } from './service.ts';

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);
export const backupRoot = () => path.join(os.homedir(), 'naru-backups');
const N8N = 'naru-n8n';

export function stamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export function snapshotId(d: Date, name?: string): string {
  if (name !== undefined && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) {
    throw new UsageError(`스냅샷 이름은 영문 소문자·숫자·- 만 (40자 이하): ${name}`);
  }
  return name ? `${stamp(d)}-${name}` : stamp(d);
}

/** `docker image ls --format '{{.Repository}}:{{.Tag}}|{{.ID}}'` 에서 나노클로 에이전트 이미지 중 백업할 것 */
export function agentImages(out: string): { ref: string; repo: string; tag: string; id: string }[] {
  return out.split('\n').map((l) => l.trim()).filter(Boolean).flatMap((l) => {
    const [ref, id] = l.split('|');
    if (!ref || !id) return [];
    const i = ref.lastIndexOf(':');
    const repo = ref.slice(0, i);
    const tag = ref.slice(i + 1);
    if (!/^nanoclaw-agent/.test(repo) || tag === '<none>') return [];
    if (/^(naru-snap-|before-opencode)/.test(tag)) return []; // 이미 백업 태그
    return [{ ref, repo, tag, id }];
  });
}

export interface Manifest {
  id: string;
  createdAt: string;
  naruAi: { commit: string; branch: string; tag: string; dirtyFiles: string[]; diff: boolean };
  nanoclaw: { describe: string; commit: string; tag: string; dirtyFiles: string[]; diff: boolean };
  images: { ref: string; id: string; backup: string }[];
  n8n: { image: string; workflows: number; entities: boolean | 'skipped' };
  group: { dir: string; archive: boolean; config: boolean; tasks: number | null };
  problems: string[];
}

export function porcelainFiles(out: string): string[] {
  return out.split('\n').filter((l) => l.length > 3).map((l) => l.slice(3));
}

export function untrackedFiles(out: string): string[] {
  return out.split('\n').filter((l) => l.startsWith('?? ')).map((l) => l.slice(3));
}

export function describeManifest(m: Manifest): string {
  const lines = [
    `스냅샷 ${m.id}  (${m.createdAt})`,
    `  naru-ai     ${m.naruAi.commit.slice(0, 7)} (${m.naruAi.branch}) 태그 ${m.naruAi.tag}${m.naruAi.dirtyFiles.length ? `, 커밋 안 된 변경 ${m.naruAi.dirtyFiles.length}개 → naru-ai.diff` : ''}`,
    `  나노클로    ${m.nanoclaw.describe} 태그 ${m.nanoclaw.tag}${m.nanoclaw.dirtyFiles.length ? `, 바뀐 파일 ${m.nanoclaw.dirtyFiles.length}개${m.nanoclaw.diff ? ' → nanoclaw.diff' : ''}` : ''}`,
    `  이미지      ${m.images.length ? m.images.map((i) => `${i.ref} → :${i.backup.split(':').pop()}`).join(', ') : '없음'}`,
    `  n8n         ${m.n8n.image}, 워크플로 ${m.n8n.workflows}개, 전체 데이터 ${m.n8n.entities === true ? '있음(암호화)' : m.n8n.entities === 'skipped' ? '건너뜀' : '실패'}`,
    `  나루 그룹   폴더 ${m.group.archive ? '있음' : '실패'}, 설정 ${m.group.config ? '있음' : '실패'}, 예약 작업 ${m.group.tasks ?? '실패'}개`,
  ];
  if (m.problems.length) lines.push('', ...m.problems.map((p) => `⚠️  ${p}`));
  return lines.join('\n');
}

async function must(run: Runner, cmd: string, args: string[], what: string, opts?: { cwd?: string; timeoutMs?: number }) {
  const r = await run(cmd, args, opts);
  if (r.code !== 0) throw new UsageError(`${what} 실패 (code ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' / ')}`);
  return r.stdout;
}

export async function snapshot(repoRoot: string, opts: { name?: string; n8nData: boolean; now?: Date }, run: Runner = defaultRun): Promise<{ dir: string; manifest: Manifest }> {
  const now = opts.now ?? new Date();
  const id = snapshotId(now, opts.name);
  const tag = `naru-snap-${id}`;
  const cfg = validateConfig(JSON.parse(await readFile(path.join(repoRoot, 'config/briefing.json'), 'utf8')));
  const nanoclawDir = expandHome(cfg.nanoclawDir);
  const groupDir = expandHome(cfg.groupDir);
  const ncl = path.join(nanoclawDir, 'bin/ncl');
  const root = backupRoot();
  const dir = path.join(root, id);
  if (existsSync(dir)) throw new UsageError(`이미 있습니다: ${dir}`);
  await mkdir(root, { recursive: true, mode: 0o700 });
  await chmod(root, 0o700);
  await mkdir(dir, { mode: 0o700 });
  const problems: string[] = [];

  // 1. naru-ai 저장소
  const naCommit = (await must(run, 'git', ['-C', repoRoot, 'rev-parse', 'HEAD'], 'naru-ai rev-parse')).trim();
  const naBranch = (await run('git', ['-C', repoRoot, 'rev-parse', '--abbrev-ref', 'HEAD'])).stdout.trim();
  const naStatus = (await run('git', ['-C', repoRoot, 'status', '--porcelain'])).stdout;
  const naDirty = porcelainFiles(naStatus);
  let naDiff = false;
  if (naDirty.length) {
    const d = await run('git', ['-C', repoRoot, 'diff', 'HEAD', '--binary']);
    if (d.stdout) { await writeFile(path.join(dir, 'naru-ai.diff'), d.stdout, { mode: 0o600 }); naDiff = true; }
    const un = untrackedFiles(naStatus);
    if (un.length) problems.push(`naru-ai: 추적 안 되는 파일 ${un.length}개는 diff에 안 들어감 (${un.slice(0, 3).join(', ')}${un.length > 3 ? ' …' : ''}) — 필요하면 커밋하고 다시`);
  }
  await must(run, 'git', ['-C', repoRoot, 'tag', tag, naCommit], 'naru-ai 태그');

  // 2. 나노클로 소스
  const ncDescribe = (await must(run, 'git', ['-C', nanoclawDir, 'describe', '--tags', '--always', '--match', 'v*'], '나노클로 describe')).trim();
  const ncCommit = (await must(run, 'git', ['-C', nanoclawDir, 'rev-parse', 'HEAD'], '나노클로 rev-parse')).trim();
  const ncDirty = porcelainFiles((await run('git', ['-C', nanoclawDir, 'status', '--porcelain'])).stdout);
  let ncDiff = false;
  if (ncDirty.length) {
    const d = await run('git', ['-C', nanoclawDir, 'diff', 'HEAD', '--binary']);
    if (d.stdout) { await writeFile(path.join(dir, 'nanoclaw.diff'), d.stdout, { mode: 0o600 }); ncDiff = true; }
  }
  await must(run, 'git', ['-C', nanoclawDir, 'tag', tag, ncCommit], '나노클로 태그');

  // 3. 에이전트 이미지
  const images: Manifest['images'] = [];
  const ls = await run('docker', ['image', 'ls', '--format', '{{.Repository}}:{{.Tag}}|{{.ID}}']);
  if (ls.code !== 0) problems.push('docker image ls 실패 — 이미지 백업 못 함');
  for (const img of agentImages(ls.stdout)) {
    const backup = `${img.repo}:naru-snap-${id}${img.tag === 'latest' ? '' : `-${img.tag}`}`.slice(0, 200);
    const r = await run('docker', ['tag', img.ref, backup]);
    if (r.code === 0) images.push({ ref: img.ref, id: img.id, backup });
    else problems.push(`이미지 태그 실패: ${img.ref}`);
  }
  if (!images.length && ls.code === 0) problems.push('나노클로 에이전트 이미지를 찾지 못함');

  // 4. n8n
  const inspect = await run('docker', ['inspect', N8N, '--format', '{{.Config.Image}}']);
  const n8nImage = inspect.code === 0 ? inspect.stdout.trim() : '(컨테이너 없음)';
  const tmpIn = `/tmp/naru-snap-${id}`;
  let workflows = 0;
  let entities: boolean | 'skipped' = 'skipped';
  if (inspect.code === 0) {
    await mkdir(path.join(dir, 'n8n'), { mode: 0o700 });
    const wf = await run('docker', ['exec', N8N, 'n8n', 'export:workflow', '--backup', `--output=${tmpIn}/workflows/`], { timeoutMs: 180_000 });
    if (wf.code === 0) {
      const cp = await run('docker', ['cp', `${N8N}:${tmpIn}/workflows`, path.join(dir, 'n8n', 'workflows')]);
      if (cp.code === 0) workflows = (await readdir(path.join(dir, 'n8n', 'workflows')).catch(() => [] as string[])).filter((f) => f.endsWith('.json')).length;
      else problems.push('n8n 워크플로 복사(docker cp) 실패');
      if (cp.code === 0 && workflows === 0) problems.push('n8n 워크플로를 하나도 못 남김 (export 결과가 비었음)');
    } else problems.push(`n8n export:workflow 실패: ${(wf.stderr || wf.stdout).trim().split('\n').pop()}`);
    if (opts.n8nData) {
      const en = await run('docker', ['exec', N8N, 'n8n', 'export:entities', `--outputDir=${tmpIn}/entities`], { timeoutMs: 300_000 });
      if (en.code === 0 && (await run('docker', ['cp', `${N8N}:${tmpIn}/entities`, path.join(dir, 'n8n', 'entities')])).code === 0) entities = true;
      else { entities = false; problems.push(`n8n export:entities 실패: ${(en.stderr || en.stdout).trim().split('\n').pop()}`); }
    }
    await run('docker', ['exec', N8N, 'rm', '-rf', tmpIn]);
  } else problems.push('n8n 컨테이너가 없어 워크플로·데이터를 못 남김');

  // 5. 나루 그룹
  let archive = false;
  if (existsSync(groupDir)) {
    const t = await run('tar', ['-czf', path.join(dir, 'group-naru.tar.gz'), '-C', path.dirname(groupDir), path.basename(groupDir)], { timeoutMs: 180_000 });
    archive = t.code === 0;
    if (!archive) problems.push(`그룹 폴더 압축 실패: ${t.stderr.trim()}`);
  } else problems.push(`그룹 폴더 없음: ${groupDir}`);
  let config = false;
  let tasks: number | null = null;
  if (existsSync(ncl)) {
    const g = await run(ncl, ['groups', 'config', 'get', '--id', cfg.agentGroupId, '--json']);
    const gf = parseNcl(g.stdout);
    if (gf?.ok) { await writeFile(path.join(dir, 'group-config.json'), `${JSON.stringify(gf.data, null, 2)}\n`, { mode: 0o600 }); config = true; } else problems.push('ncl groups config get 실패');
    const tl = await run(ncl, ['tasks', 'list', '--group', cfg.agentGroupId, '--json']);
    const tf = parseNcl(tl.stdout);
    if (tf?.ok && Array.isArray(tf.data)) { await writeFile(path.join(dir, 'tasks.json'), `${JSON.stringify(tf.data, null, 2)}\n`, { mode: 0o600 }); tasks = tf.data.length; } else problems.push('ncl tasks list 실패');
  } else problems.push(`ncl 없음: ${ncl}`);

  const manifest: Manifest = {
    id,
    createdAt: now.toISOString(),
    naruAi: { commit: naCommit, branch: naBranch, tag, dirtyFiles: naDirty, diff: naDiff },
    nanoclaw: { describe: ncDescribe, commit: ncCommit, tag, dirtyFiles: ncDirty, diff: ncDiff },
    images,
    n8n: { image: n8nImage, workflows, entities },
    group: { dir: groupDir, archive, config, tasks },
    problems,
  };
  await writeFile(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  return { dir, manifest };
}

export async function listSnapshots(): Promise<Manifest[]> {
  const root = backupRoot();
  const names = await readdir(root).catch(() => [] as string[]);
  const out: Manifest[] = [];
  for (const n of names.sort()) {
    try { out.push(JSON.parse(await readFile(path.join(root, n, 'manifest.json'), 'utf8')) as Manifest); } catch { /* manifest 없는 폴더는 건너뜀 */ }
  }
  return out;
}

export async function snapshotMain(repoRoot: string, args: string[]) {
  if (args[0] === 'list') {
    const all = await listSnapshots();
    if (!all.length) { console.log(`스냅샷 없음 (${backupRoot()})`); return; }
    for (const m of all) {
      console.log(`${m.id.padEnd(28)} naru-ai ${m.naruAi.commit.slice(0, 7)}  나노클로 ${m.nanoclaw.describe}  워크플로 ${m.n8n.workflows}  데이터 ${m.n8n.entities === true ? 'O' : '-'}${m.problems.length ? `  ⚠️ ${m.problems.length}` : ''}`);
    }
    console.log(`\n위치: ${backupRoot()}  (오래된 것은 폴더째 지우면 됨. git 태그 naru-snap-*·이미지 태그도 남아 있음)`);
    return;
  }
  if (process.platform !== 'darwin') throw new UsageError('macOS에서만 동작합니다');
  let name: string | undefined;
  let n8nData = true;
  for (const a of args) {
    if (a === '--no-n8n-data') n8nData = false;
    else if (a.startsWith('--')) throw new UsageError(`알 수 없는 옵션: ${a}`);
    else if (name) throw new UsageError('이름은 하나만');
    else name = a;
  }
  const { dir, manifest } = await snapshot(repoRoot, { name, n8nData });
  console.log(describeManifest(manifest));
  console.log(`\n위치: ${dir}`);
  if (manifest.problems.length) process.exitCode = 1;
}

