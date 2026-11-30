// node --test scripts/naru-update.test.ts
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { classify, planUpdate, rollbackParts, update } from './naru/update.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

// 명령이 찍는 안내문이 node --test 의 자식 프로세스 통신(stdout)과 섞이면 가끔 'Unable to deserialize cloned data' 로 파일째 실패한다 → 시험 중에는 끈다
console.log = () => {};

const REPO = path.resolve(import.meta.dirname, '..');
const SYNC = ['data/mock/menu/weekly-menu.png', 'naru/briefing/morning-briefing.md', 'naru/standing-instructions.md'];

test('classify: 파일 종류별로', () => {
  const ns = [
    'M\tdocker-compose.yml',
    'M\tconfig/briefing-sources.json',
    'M\tn8n/workflows/mcp_naru.json',
    'A\tn8n/workflows/tool-new.json',
    'D\tn8n/workflows/tool-old.json',
    'R100\tn8n/workflows/a.json\tn8n/workflows/b.json',
    'M\tnaru/standing-instructions.md',
    'M\tconfig/briefing.json',
    'M\tdata/mock/menu/weekly-menu.png',
    'M\tnaru-exec/src/notify.ts',
    'M\tnaru-exec/test/notify.test.ts',
    'M\tnaru-exec/README.md',
    'M\tconfig/naru-notify.json',
    'M\tscripts/naru/doctor.ts',
    'M\tscripts/naru.ts',
    'M\tdocs/maintenance.md',
    'M\tscripts/briefing.test.ts',
  ].join('\n');
  const c = classify(ns, SYNC);
  assert.equal(c.compose, true);
  assert.equal(c.n8nConfig, true);
  assert.deepEqual(c.workflows, ['n8n/workflows/mcp_naru.json', 'n8n/workflows/tool-new.json', 'n8n/workflows/b.json']);
  assert.deepEqual(c.workflowsDeleted.sort(), ['n8n/workflows/a.json', 'n8n/workflows/tool-old.json']);
  assert.deepEqual(c.instructions, ['naru/standing-instructions.md', 'config/briefing.json', 'data/mock/menu/weekly-menu.png']);
  assert.deepEqual(c.naruExec, ['naru-exec/src/notify.ts', 'config/naru-notify.json']);
  assert.deepEqual(c.tools, ['scripts/naru/doctor.ts', 'scripts/naru.ts']);
  assert.deepEqual(c.other, ['naru-exec/test/notify.test.ts', 'naru-exec/README.md', 'docs/maintenance.md', 'scripts/briefing.test.ts']);
});

test('planUpdate·rollbackParts', () => {
  const none = classify('M\tdocs/x.md', SYNC);
  assert.match(planUpdate('abc docs', none).join('\n'), /문서·시험 등/);
  assert.equal(rollbackParts(none), 'repo');
  const wf = classify('M\tn8n/workflows/mcp_naru.json', SYNC);
  assert.match(planUpdate('abc wf', wf).join('\n'), /워크플로 1개 가져오기.*mcp_naru/);
  assert.equal(rollbackParts(wf), 'repo,workflows');
  assert.match(planUpdate('', classify('', SYNC)).join('\n'), /• 없음/);
});

function fakeRun(calls: string[], o: { branch?: string; dirty?: string; head?: string; remote?: string; ancestor?: boolean; diff?: string } = {}) {
  return async (cmd: string, args: string[]) => {
    const a = args.join(' ');
    calls.push(`${path.basename(cmd)} ${a}`);
    if (cmd === 'git' && a.includes('--abbrev-ref')) return { code: 0, stdout: `${o.branch ?? 'main'}\n`, stderr: '' };
    if (cmd === 'git' && a.includes('--untracked-files=no')) return { code: 0, stdout: o.dirty ?? '', stderr: '' };
    if (cmd === 'git' && a.endsWith('rev-parse HEAD')) return { code: 0, stdout: `${o.head ?? 'aaaa1111'}\n`, stderr: '' };
    if (cmd === 'git' && a.endsWith('rev-parse origin/main')) return { code: 0, stdout: `${o.remote ?? 'bbbb2222'}\n`, stderr: '' };
    if (cmd === 'git' && a.includes('merge-base')) return { code: o.ancestor === false ? 1 : 0, stdout: '', stderr: '' };
    if (cmd === 'git' && a.includes('diff --name-status')) return { code: 0, stdout: o.diff ?? 'M\tdocs/x.md\n', stderr: '' };
    if (cmd === 'git' && a.includes('log --oneline')) return { code: 0, stdout: 'bbbb222 새 커밋\n', stderr: '' };
    if (cmd === 'git' && a.includes('describe')) return { code: 0, stdout: 'v2026.10.0\n', stderr: '' };
    if (cmd.endsWith('/ncl')) return { code: 0, stdout: a.includes('tasks list') ? '{"ok":true,"data":[]}' : '{"ok":true,"data":{}}', stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
}

async function withHome<T>(fn: () => Promise<T>): Promise<T> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-up-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  await mkdir(path.join(home, 'nanoclaw/groups/naru'), { recursive: true });
  await mkdir(path.join(home, 'nanoclaw/bin'), { recursive: true });
  await writeFile(path.join(home, 'nanoclaw/bin/ncl'), '');
  try { return await fn(); } finally { process.env.HOME = old; }
}

const base = { dryRun: false, yes: true };

test('update: main 이 아니거나 변경이 있거나 갈라졌으면 멈춤', async () => {
  await assert.rejects(update(REPO, base, fakeRun([], { branch: 'feature' })), /main 브랜치/);
  await assert.rejects(update(REPO, base, fakeRun([], { dirty: ' M a' })), /커밋 안 된 변경/);
  await assert.rejects(update(REPO, base, fakeRun([], { ancestor: false })), /앞으로만 갈 수 없습니다/);
});

test('update: 이미 최신이면 아무것도 안 함', async () => {
  const calls: string[] = [];
  const r = await update(REPO, base, fakeRun(calls, { head: 'same', remote: 'same' }));
  assert.equal(r.snapshotId, undefined);
  assert.ok(!calls.some((c) => c.includes('merge --ff-only')));
});

test('update: dry-run 은 계획만', async () => {
  const calls: string[] = [];
  const r = await update(REPO, { dryRun: true, yes: true }, fakeRun(calls, { diff: 'M\tn8n/workflows/mcp_naru.json' }));
  assert.deepEqual(r.changes?.workflows, ['n8n/workflows/mcp_naru.json']);
  assert.ok(!calls.some((c) => c.includes('merge --ff-only') || c.includes('tag naru-snap')));
});

test('update: 스냅샷 → ff merge → 워크플로(active만 게시)·지시문·naru-exec·n8n·그룹 재시작', async () => withHome(async () => {
  const calls: string[] = [];
  const diff = ['M\tn8n/workflows/mcp_naru.json', 'M\tn8n/workflows/seed-meetings.json', 'M\tnaru/standing-instructions.md', 'M\tnaru-exec/src/notify.ts', 'M\tconfig/briefing-sources.json'].join('\n');
  const r = await update(REPO, { ...base, skipWait: true, now: new Date(2026, 10, 22, 19, 0, 0) }, fakeRun(calls, { diff }));
  const idx = (s: string) => calls.findIndex((c) => c.includes(s));
  assert.equal(r.snapshotId, '20261122-190000-before-update');
  assert.ok(idx('tag naru-snap-20261122-190000-before-update') >= 0 && idx('tag naru-snap-20261122-190000-before-update') < idx('merge --ff-only origin/main'));
  assert.ok(idx('import:workflow') > idx('merge --ff-only'));
  assert.ok(calls.some((c) => c.includes('publish:workflow --id=RFvRldbapbv7bbWQ')), 'mcp_naru 는 active');
  assert.ok(!calls.some((c) => c.includes('publish:workflow --id=ydEu8meWSsz0DgCY')), 'seed-meetings 는 게시 안 함');
  assert.ok(idx('briefing.ts sync') > 0);
  assert.ok(idx('service restart') > 0);
  assert.equal(calls.filter((c) => c.includes('compose restart n8n')).length, 1, 'n8n 재시작은 한 번');
  assert.equal(calls.filter((c) => c.includes('groups restart')).length, 1);
  assert.ok(!calls.some((c) => c.includes('compose pull')), 'compose 안 바뀌면 pull 안 함');
  assert.ok(!calls.some((c) => /\.env/.test(c)));
  assert.ok(r.done.some((d) => d.includes('워크플로 2개 가져옴, 1/1개 게시')));
}));

test('update·rollback 끝의 doctor 는 새 프로세스로 (받은 코드의 새 점검 줄이 보이게, 11/26)', async () => {
  const { readFile } = await import('node:fs/promises');
  for (const f of ['scripts/naru/update.ts', 'scripts/naru/rollback.ts']) {
    const src = await readFile(new URL(`../${f}`, import.meta.url), 'utf8');
    assert.match(src, /doctorFresh\(repoRoot\)/, f);
    assert.doesNotMatch(src, /await doctor\(repoRoot/, f);
  }
});
