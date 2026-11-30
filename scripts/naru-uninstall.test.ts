// node --test scripts/naru-uninstall.test.ts
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Runner } from './naru/doctor.ts';
import { type Inventory, buildPlan, describe, execute, render, safeToDelete } from './naru/uninstall.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

console.log = () => {};

function inv(over: Partial<Inventory> = {}): Inventory {
  const home = '/Users/me';
  return {
    home, repoRoot: `${home}/naru-ai`, profile: { name: 'company-mac' }, nanoclawDir: `${home}/nanoclaw`,
    exec: { loaded: true, plist: `${home}/Library/LaunchAgents/com.naru-ai.naru-exec.plist`, target: 'gui/501/com.naru-ai.naru-exec' },
    logDir: `${home}/Library/Logs/naru-ai`,
    n8n: { container: true, volumes: ['naru-ai_n8n_data'] },
    nanoclaw: { script: `${home}/nanoclaw/nanoclaw.sh` },
    snapImages: ['nanoclaw-agent-v2-ad32:naru-snap-20261123-100000'],
    naruDir: `${home}/.naru`, backups: `${home}/naru-backups`, demoRoot: `${home}/naru-demo-repos`,
    ...over,
  };
}

test('safeToDelete: 홈 밖·홈 자체·저장소·나노클로·업무 레포(안·위)는 안 됨', () => {
  const i = inv({ workRoot: '/Users/me/work' });
  assert.equal(safeToDelete('/Users/me/.naru', i), true);
  assert.equal(safeToDelete('/Users/me', i), false);
  assert.equal(safeToDelete('/etc/x', i), false);
  assert.equal(safeToDelete('/Users/me/naru-ai/data', i), false);
  assert.equal(safeToDelete('/Users/me/nanoclaw', i), false);
  assert.equal(safeToDelete('/Users/me/work/tbncm-api', i), false);
  assert.equal(safeToDelete('/Users/me/work', i), false);
  assert.equal(safeToDelete('/Users/me/../me/.naru', i), true);
});

test('buildPlan: 기본은 데이터 볼륨·백업·시연 레포를 남기고, ~/.naru 는 맨 마지막', () => {
  const p = buildPlan(inv(), { all: false });
  assert.deepEqual(p.actions.map((a) => a.kind), ['exec-service', 'n8n-down', 'nanoclaw-uninstall', 'rmi', 'rm-path', 'rm-path']);
  const down = p.actions.find((a) => a.kind === 'n8n-down');
  assert.equal(down && down.kind === 'n8n-down' && down.volumes, false);
  const rms = p.actions.filter((a) => a.kind === 'rm-path').map((a) => a.kind === 'rm-path' && a.path);
  assert.deepEqual(rms, ['/Users/me/Library/Logs/naru-ai', '/Users/me/.naru']);
  assert.ok(p.kept.some((k) => k.includes('naru-ai_n8n_data')));
  assert.ok(p.kept.some((k) => k.includes('naru-backups')));
  assert.ok(p.manual.some((m) => m.includes('철회하지 않는다')));
  assert.ok(p.leftover.at(-1)!.includes('rm -rf /Users/me/naru-ai'));
});

test('buildPlan --all: 볼륨·이미지·백업·시연 레포까지, 업무 레포는 남김', () => {
  const p = buildPlan(inv({ workRoot: '/Users/me/work' }), { all: true });
  const down = p.actions.find((a) => a.kind === 'n8n-down');
  assert.ok(down && down.kind === 'n8n-down' && down.volumes && down.images);
  const rms = p.actions.filter((a) => a.kind === 'rm-path').map((a) => a.kind === 'rm-path' && a.path);
  assert.deepEqual(rms, ['/Users/me/Library/Logs/naru-ai', '/Users/me/naru-backups', '/Users/me/naru-demo-repos', '/Users/me/.naru']);
  assert.ok(p.kept.some((k) => k.includes('/Users/me/work') && k.includes('업무 레포')));
  assert.match(describe(down!), /-v --rmi all/);
  assert.match(render(p, true)[0]!, /미리 보기/);
});

test('buildPlan: 아무것도 없으면 할 일 없음', () => {
  const p = buildPlan(inv({ exec: { loaded: false, target: 't' }, logDir: undefined, n8n: { container: false, volumes: [] }, nanoclaw: {}, snapImages: [], naruDir: undefined, backups: undefined, demoRoot: undefined }), { all: true });
  assert.equal(p.actions.length, 0);
});

test('execute: 순서대로, 나노클로는 대화형으로, 경로는 실제로 지움', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-uninst-'));
  const naru = path.join(home, '.naru');
  const logs = path.join(home, 'Library/Logs/naru-ai');
  await mkdir(naru, { recursive: true });
  await mkdir(logs, { recursive: true });
  await writeFile(path.join(naru, 'profile.json'), '{}');
  const plist = path.join(home, 'x.plist');
  await writeFile(plist, '');
  const i = inv({ home, repoRoot: path.join(home, 'naru-ai'), nanoclawDir: path.join(home, 'nanoclaw'), exec: { loaded: true, plist, target: 'gui/1/x' }, logDir: logs, naruDir: naru, backups: undefined, demoRoot: undefined, nanoclaw: { script: path.join(home, 'nanoclaw/nanoclaw.sh') } });
  const plan = buildPlan(i, { all: false });
  const calls: string[] = [];
  const run: Runner = async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' }; };
  const inter: string[] = [];
  const r = await execute(plan, i, run, async (cmd, args, cwd) => { inter.push(`${cwd}: ${cmd} ${args.join(' ')}`); return 0; }, () => {});
  assert.equal(r.failed, 0);
  assert.deepEqual(calls, ['launchctl bootout gui/1/x', 'docker compose down', 'docker rmi nanoclaw-agent-v2-ad32:naru-snap-20261123-100000']);
  assert.deepEqual(inter, [`${path.join(home, 'nanoclaw')}: bash ${path.join(home, 'nanoclaw/nanoclaw.sh')} --uninstall`]);
  assert.equal(existsSync(plist), false);
  assert.equal(existsSync(logs), false);
  assert.equal(existsSync(naru), false);
});

test('execute: 실패는 세고 다음으로 넘어감', async () => {
  const i = inv({ exec: { loaded: true, target: 'gui/1/x' }, logDir: undefined, naruDir: undefined, backups: undefined, demoRoot: undefined, snapImages: [] });
  const plan = buildPlan(i, { all: false });
  const run: Runner = async (cmd) => ({ code: cmd === 'docker' ? 1 : 0, stdout: '', stderr: 'boom' });
  const r = await execute(plan, i, run, async () => 130, () => {});
  assert.equal(r.failed, 2); // compose down 실패, 나노클로 제거기 취소(130)
});
