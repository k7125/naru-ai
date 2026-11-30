// node --test scripts/naru-rollback.test.ts
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { DEFAULT_PARTS, parseParts, pickSnapshot, planLines, providerArgs, publishFailed, publishedIds, rollback } from './naru/rollback.ts';
import type { Manifest } from './naru/snapshot.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

// 명령이 찍는 안내문이 node --test 의 자식 프로세스 통신(stdout)과 섞이면 가끔 'Unable to deserialize cloned data' 로 파일째 실패한다 → 시험 중에는 끈다
console.log = () => {};

const REPO = path.resolve(import.meta.dirname, '..');

const man = (id: string, extra: Partial<Manifest> = {}): Manifest => ({
  id,
  createdAt: '2026-11-22T08:00:00.000Z',
  naruAi: { commit: 'aaaaaaa1111', branch: 'main', tag: `naru-snap-${id}`, dirtyFiles: [], diff: false },
  nanoclaw: { describe: 'v2026.10.0', commit: 'ccc', tag: `naru-snap-${id}`, dirtyFiles: [], diff: false },
  images: [{ ref: 'nanoclaw-agent-v2-x:latest', id: 'sha256:1', backup: `nanoclaw-agent-v2-x:naru-snap-${id}` }],
  n8n: { image: 'n8n:2.47.3', workflows: 2, entities: true },
  group: { dir: '/g', archive: true, config: true, tasks: 1 },
  problems: [],
  ...extra,
});

test('parseParts: 기본값, 검증, n8n-data 면 workflows 뺌', () => {
  assert.deepEqual(parseParts(undefined), DEFAULT_PARTS);
  assert.deepEqual(parseParts('repo,provider'), ['repo', 'provider']);
  assert.deepEqual(parseParts('workflows,n8n-data'), ['n8n-data']);
  assert.deepEqual(parseParts('repo,repo'), ['repo']);
  assert.throws(() => parseParts('repo,secrets'), /모르는 부분/);
  assert.throws(() => parseParts(''), /부분 이름/);
});

test('pickSnapshot: latest 는 before-rollback 을 건너뜀', () => {
  const all = [man('20261122-100000-first'), man('20261122-120000'), man('20261122-130000-before-rollback')];
  assert.equal(pickSnapshot(all, 'latest').id, '20261122-120000');
  assert.equal(pickSnapshot(all, '20261122-130000-before-rollback').id, '20261122-130000-before-rollback');
  assert.throws(() => pickSnapshot(all, 'nope'), /찾지 못했습니다/);
  assert.throws(() => pickSnapshot([], 'latest'), /스냅샷이 없습니다/);
});

test('publishedIds: active 또는 activeVersionId 가 있는 것만', () => {
  assert.deepEqual(publishedIds([
    { id: 'a', active: true },
    { id: 'b', active: false, activeVersionId: null },
    { id: 'c', activeVersionId: 'v1' },
    { active: true },
  ]), ['a', 'c']);
});

test('publishFailed', () => {
  assert.equal(publishFailed(0, 'Publishing workflow with ID: x (current version)\nRestart n8n to apply this change'), false);
  assert.equal(publishFailed(1, ''), true);
  assert.equal(publishFailed(0, 'Error publishing workflow. See log messages'), true);
  assert.equal(publishFailed(0, 'Workflow "x" not found.'), true);
});

test('providerArgs: null 이면 claude·빈 모델', () => {
  assert.deepEqual(providerArgs({ provider: null, model: null }), { provider: 'claude', model: '' });
  assert.deepEqual(providerArgs({ provider: 'opencode', model: 'google/x' }), { provider: 'opencode', model: 'google/x' });
});

test('planLines: 고른 부분만, 없는 것은 건너뜀 표시', () => {
  const l = planLines(man('s1', { images: [], n8n: { image: 'x', workflows: 0, entities: 'skipped' } }), ['repo', 'image', 'n8n-data', 'nanoclaw'], '/b/s1', {}).join('\n');
  assert.match(l, /repo/);
  assert.match(l, /이미지 없음/);
  assert.match(l, /전체 데이터 없음/);
  assert.match(l, /실행하지 않음/);
  assert.doesNotMatch(l, /provider /);
});

async function withHome<T>(fn: (home: string) => Promise<T>): Promise<T> {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-rb-'));
  const old = process.env.HOME;
  process.env.HOME = home;
  try { return await fn(home); } finally { process.env.HOME = old; }
}

async function prepare(home: string, id: string) {
  await mkdir(path.join(home, 'nanoclaw/groups/naru'), { recursive: true });
  await mkdir(path.join(home, 'nanoclaw/bin'), { recursive: true });
  await writeFile(path.join(home, 'nanoclaw/bin/ncl'), '');
  const dir = path.join(home, 'naru-backups', id);
  await mkdir(path.join(dir, 'n8n/workflows'), { recursive: true });
  await writeFile(path.join(dir, 'manifest.json'), JSON.stringify(man(id)));
  await writeFile(path.join(dir, 'group-config.json'), JSON.stringify({ provider: null, model: null }));
  await writeFile(path.join(dir, 'n8n/workflows/a.json'), JSON.stringify({ id: 'wfA', active: true }));
  await writeFile(path.join(dir, 'n8n/workflows/b.json'), JSON.stringify({ id: 'wfB', active: false }));
}

function fakeRun(calls: string[], opts: { dirty?: string; head?: string } = {}) {
  return async (cmd: string, args: string[]) => {
    const a = args.join(' ');
    calls.push(`${path.basename(cmd)} ${a}`);
    if (cmd === 'git' && a.includes('status --porcelain --untracked-files=no')) return { code: 0, stdout: opts.dirty ?? '', stderr: '' };
    if (cmd === 'git' && a.includes('rev-parse HEAD')) return { code: 0, stdout: `${opts.head ?? 'bbbbbbb2222'}\n`, stderr: '' };
    if (cmd === 'git' && a.includes('describe')) return { code: 0, stdout: 'v2026.10.0\n', stderr: '' };
    if (cmd.endsWith('/ncl')) return { code: 0, stdout: a.includes('tasks list') ? '{"ok":true,"data":[]}' : '{"ok":true,"data":{}}', stderr: '' };
    if (cmd === 'docker' && args[0] === 'cp' && args[2]?.startsWith('/')) { await mkdir(args[2], { recursive: true }); }
    return { code: 0, stdout: '', stderr: '' };
  };
}

test('rollback: dry-run 은 아무 명령도 바꾸지 않음', async () => withHome(async (home) => {
  await prepare(home, '20261122-100000-first');
  const calls: string[] = [];
  const r = await rollback(REPO, { target: 'latest', parts: DEFAULT_PARTS, dryRun: true, yes: true }, fakeRun(calls));
  assert.deepEqual(r.done, []);
  assert.deepEqual(calls, []);
}));

test('rollback: 추적 파일 변경이 있으면 스냅샷도 만들기 전에 멈춤', async () => withHome(async (home) => {
  await prepare(home, '20261122-100000-first');
  const calls: string[] = [];
  await assert.rejects(rollback(REPO, { target: 'latest', parts: ['repo'], dryRun: false, yes: true }, fakeRun(calls, { dirty: ' M docs/x.md' })), /커밋 안 된 변경/);
  assert.ok(!calls.some((c) => c.includes('reset') || c.includes('export:')));
}));

test('rollback: 확인에 yes 가 아니면 그만둠', async () => withHome(async (home) => {
  await prepare(home, '20261122-100000-first');
  const calls: string[] = [];
  const r = await rollback(REPO, { target: 'latest', parts: DEFAULT_PARTS, dryRun: false, yes: false, confirm: async () => false }, fakeRun(calls));
  assert.deepEqual(r.done, []);
  assert.ok(!calls.some((c) => c.includes('reset') || c.includes('tag naru-snap')));
}));

test('rollback: 기본 부분 — 먼저 스냅샷, reset, sync, provider, import → 게시된 것만 publish → n8n·그룹 재시작', async () => withHome(async (home) => {
  await prepare(home, '20261122-100000-first');
  const calls: string[] = [];
  const r = await rollback(REPO, { target: 'latest', parts: DEFAULT_PARTS, dryRun: false, yes: true, skipWait: true, now: new Date(2026, 10, 22, 14, 0, 0) }, fakeRun(calls));
  const idx = (s: string) => calls.findIndex((c) => c.includes(s));
  assert.ok(idx('tag naru-snap-20261122-140000-before-rollback') >= 0, '먼저 before-rollback 스냅샷');
  assert.ok(idx('tag naru-snap-20261122-140000-before-rollback') < idx('reset --hard naru-snap-20261122-100000-first'));
  assert.ok(idx('briefing.ts sync') > idx('reset --hard'));
  assert.ok(idx('service restart') > 0);
  assert.ok(idx('compose up -d') > 0);
  assert.ok(calls.some((c) => c.includes('groups config update --id ag-e2079e96-05e3-4a53-86af-6eafe9138622 --provider claude --model ')));
  assert.ok(idx('import:workflow --separate --input=/tmp/naru-rb-') > 0);
  assert.ok(calls.some((c) => c.includes('publish:workflow --id=wfA')));
  assert.ok(!calls.some((c) => c.includes('publish:workflow --id=wfB')), '게시 안 돼 있던 것은 게시하지 않음');
  assert.ok(idx('compose restart n8n') > idx('publish:workflow'));
  assert.equal(calls.filter((c) => c.includes('groups restart')).length, 1, '그룹 재시작은 한 번');
  assert.ok(!calls.some((c) => /\.env/.test(c)));
  assert.ok(r.done.some((d) => d.includes('1/1개 다시 게시')));
}));

test('lastLines: 구분선·빈 줄 빼고 마지막 줄들', async () => {
  const { lastLines } = await import('./naru/rollback.ts');
  const out = 'Publishing workflow with ID: x\n\n====================================\nError publishing workflow. See log messages for details.\nThe workflow has issues\n';
  assert.equal(lastLines(out, 2), 'Error publishing workflow. See log messages for details. / The workflow has issues');
});

test('importAndPublish: 게시가 한 번 실패하면 한 번 더, 그래도 실패하면 이유와 함께', async () => {
  const { importAndPublish } = await import('./naru/rollback.ts');
  const tries: Record<string, number> = {};
  const run = async (_cmd: string, args: string[]) => {
    const m = args.join(' ').match(/publish:workflow --id=(\w+)/);
    if (m) {
      const id = m[1]!;
      tries[id] = (tries[id] ?? 0) + 1;
      if (id === 'flaky' && tries[id] === 1) return { code: 1, stdout: 'Error publishing workflow. See log messages for details.\n', stderr: '' };
      if (id === 'broken') return { code: 1, stdout: 'Error publishing workflow.\nThe Google Calendar Trigger could not connect\n', stderr: '' };
      return { code: 0, stdout: 'Publishing workflow with ID: x (current version)\nA running n8n applies this change shortly.\n', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const r = await importAndPublish(run, '/tmp/x', ['ok', 'flaky', 'broken'], 't', 0);
  assert.deepEqual(r.failed, ['broken']);
  assert.match(r.reasons[0]!, /broken: .*could not connect/);
  assert.deepEqual(tries, { ok: 1, flaky: 2, broken: 3 }); // 바퀴마다 다시, 나아지지 않으면 멈춤
});

test('importAndPublish: 하위 워크플로가 뒤에 있어도 다음 바퀴에 부르는 쪽이 게시됨 (11/23 회사 맥)', async () => {
  const { importAndPublish } = await import('./naru/rollback.ts');
  const published = new Set<string>();
  const run = async (_cmd: string, args: string[]) => {
    const id = args.join(' ').match(/publish:workflow --id=(\w+)/)?.[1];
    if (!id) return { code: 0, stdout: '', stderr: '' };
    if (id === 'caller' && !published.has('sub')) return { code: 1, stdout: 'Cannot publish workflow: Node "Send" references workflow sub ("notify-slack") which is not published.\n', stderr: '' };
    published.add(id);
    return { code: 0, stdout: 'Publishing workflow with ID: x (current version)\n', stderr: '' };
  };
  const r = await importAndPublish(run, '/tmp/x', ['caller', 'sub'], 't', 0);
  assert.deepEqual(r.failed, []);
  assert.ok(published.has('caller'));
});
