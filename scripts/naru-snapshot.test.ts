// node --test scripts/naru-snapshot.test.ts
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { agentImages, describeManifest, listSnapshots, porcelainFiles, snapshot, snapshotId, stamp, untrackedFiles } from './naru/snapshot.ts';

// 명령이 찍는 안내문이 node --test 의 자식 프로세스 통신(stdout)과 섞이면 가끔 'Unable to deserialize cloned data' 로 파일째 실패한다 → 시험 중에는 끈다
console.log = () => {};

const REPO = path.resolve(import.meta.dirname, '..');

test('stamp·snapshotId', () => {
  const d = new Date(2026, 10, 22, 17, 5, 9);
  assert.equal(stamp(d), '20261122-170509');
  assert.equal(snapshotId(d), '20261122-170509');
  assert.equal(snapshotId(d, 'before-update'), '20261122-170509-before-update');
  assert.throws(() => snapshotId(d, 'Bad Name'));
  assert.throws(() => snapshotId(d, '../x'));
  assert.throws(() => snapshotId(d, ''));
});

test('agentImages: 나노클로 에이전트 이미지만, 백업 태그·<none> 제외', () => {
  const out = [
    'nanoclaw-agent-v2-ad32e9f1:latest|sha256:aaa',
    'nanoclaw-agent-v2-ad32e9f1:before-opencode|sha256:bbb',
    'nanoclaw-agent-v2-ad32e9f1:naru-snap-20261122-170509|sha256:aaa',
    'nanoclaw-agent-v2-ad32e9f1:ag-e2079e96|sha256:ccc',
    'nanoclaw-agent-v2-ad32e9f1:<none>|sha256:ddd',
    'docker.n8n.io/n8nio/n8n:2.47.3|sha256:eee',
    'localhost:5000/nanoclaw-agent:x|sha256:fff',
  ].join('\n');
  assert.deepEqual(agentImages(out).map((i) => i.ref), ['nanoclaw-agent-v2-ad32e9f1:latest', 'nanoclaw-agent-v2-ad32e9f1:ag-e2079e96']);
});

test('porcelainFiles·untrackedFiles', () => {
  const out = ' M docs/a.md\n?? new.txt\nR  old -> new\n';
  assert.deepEqual(porcelainFiles(out), ['docs/a.md', 'new.txt', 'old -> new']);
  assert.deepEqual(untrackedFiles(out), ['new.txt']);
});

test('snapshot: 가짜 명령으로 전체 흐름, 폴더 권한 700, manifest', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-home-'));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  try {
    await mkdir(path.join(home, 'nanoclaw/groups/naru'), { recursive: true });
    await mkdir(path.join(home, 'nanoclaw/bin'), { recursive: true });
    await writeFile(path.join(home, 'nanoclaw/bin/ncl'), '');
    const calls: string[] = [];
    const run = async (cmd: string, args: string[]) => {
      const a = args.join(' ');
      calls.push(`${path.basename(cmd)} ${a}`);
      if (cmd === 'git' && a.includes('rev-parse HEAD')) return { code: 0, stdout: 'abc1234def\n', stderr: '' };
      if (cmd === 'git' && a.includes('--abbrev-ref')) return { code: 0, stdout: 'main\n', stderr: '' };
      if (cmd === 'git' && a.includes('describe')) return { code: 0, stdout: 'v2026.10.0\n', stderr: '' };
      if (cmd === 'git' && a.includes(`${REPO} status`)) return { code: 0, stdout: ' M docs/x.md\n?? tmp.txt\n', stderr: '' };
      if (cmd === 'git' && a.includes('status')) return { code: 0, stdout: '', stderr: '' };
      if (cmd === 'git' && a.includes('diff')) return { code: 0, stdout: 'diff --git a/docs/x.md b/docs/x.md\n', stderr: '' };
      if (cmd === 'docker' && args[0] === 'image') return { code: 0, stdout: 'nanoclaw-agent-v2-x:latest|sha256:1\n', stderr: '' };
      if (cmd === 'docker' && args[0] === 'inspect') return { code: 0, stdout: 'docker.n8n.io/n8nio/n8n:2.47.3\n', stderr: '' };
      if (cmd === 'docker' && args[0] === 'cp') {
        const dest = args[2]!;
        await mkdir(dest, { recursive: true });
        if (dest.endsWith('workflows')) { await writeFile(path.join(dest, 'a.json'), '{}'); await writeFile(path.join(dest, 'b.json'), '{}'); }
        return { code: 0, stdout: '', stderr: '' };
      }
      if (cmd.endsWith('/ncl')) return { code: 0, stdout: a.includes('config') ? '{"ok":true,"data":{"provider":null}}' : '{"ok":true,"data":[{"series_id":"morning-briefing-ab12"}]}', stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    };
    const { dir, manifest } = await snapshot(REPO, { name: 'test', n8nData: true, now: new Date(2026, 10, 22, 17, 5, 9) }, run);
    assert.equal(path.basename(dir), '20261122-170509-test');
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
    assert.equal((await stat(path.join(home, 'naru-backups'))).mode & 0o777, 0o700);
    assert.equal(manifest.naruAi.tag, 'naru-snap-20261122-170509-test');
    assert.equal(manifest.naruAi.diff, true);
    assert.equal(manifest.n8n.workflows, 2);
    assert.equal(manifest.n8n.entities, true);
    assert.deepEqual(manifest.images.map((i) => i.backup), ['nanoclaw-agent-v2-x:naru-snap-20261122-170509-test']);
    assert.equal(manifest.group.tasks, 1);
    assert.match(manifest.problems.join('\n'), /추적 안 되는 파일 1개.*tmp\.txt/);
    assert.ok(calls.some((c) => c.includes('export:workflow --backup')));
    assert.ok(calls.some((c) => c.includes('export:entities')));
    assert.ok(calls.some((c) => c.startsWith('docker exec naru-n8n rm -rf /tmp/naru-snap-')));
    assert.ok(!calls.some((c) => /\.env/.test(c)), '.env 를 건드리는 명령이 없어야 함');
    const saved = JSON.parse(await readFile(path.join(dir, 'manifest.json'), 'utf8'));
    assert.equal(saved.id, manifest.id);
    assert.match(describeManifest(manifest), /워크플로 2개/);
    assert.equal((await listSnapshots()).length, 1);
    await assert.rejects(snapshot(REPO, { name: 'test', n8nData: true, now: new Date(2026, 10, 22, 17, 5, 9) }, run), /이미 있습니다/);
    const quick = await snapshot(REPO, { n8nData: false, now: new Date(2026, 10, 22, 18, 0, 0) }, run);
    assert.equal(quick.manifest.n8n.entities, 'skipped');
  } finally {
    process.env.HOME = oldHome;
  }
});
