// node --test scripts/naru-setup.test.ts
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Runner } from './naru/doctor.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

console.log = () => {};

const REPO = path.resolve(import.meta.dirname, '..');

async function tempHome(profile?: Record<string, unknown>) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-setup-home-'));
  process.env.HOME = home;
  if (profile) {
    await mkdir(path.join(home, '.naru'), { recursive: true });
    await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify(profile));
  }
  return home;
}

function recorder(answer: (cmd: string, args: string[]) => { code: number; stdout?: string } = () => ({ code: 1 })) {
  const calls: string[] = [];
  const run: Runner = async (cmd, args) => {
    calls.push([path.basename(cmd), ...args].join(' '));
    const a = answer(cmd, args);
    return { code: a.code, stdout: a.stdout ?? '', stderr: '' };
  };
  return { calls, run };
}

test('envKeys·fillEnv: 빈 값만 채우고 있는 값·다른 줄은 그대로, 없는 키는 끝에', async () => {
  const { envKeys, fillEnv } = await import('./naru/setup.ts');
  const src = '# 주석\nA=\nB=keep\nC=""\n';
  assert.deepEqual([...envKeys(src)], [['A', false], ['B', true], ['C', false]]);
  const r = fillEnv(src, { A: '1', B: '2', C: '3', D: '4' });
  assert.equal(r.text, '# 주석\nA=1\nB=keep\nC=3\nD=4\n');
  assert.deepEqual(r.filled, ['A', 'C', 'D']);
});

test('REQUIRED_CREDENTIALS 가 저장소 워크플로가 쓰는 자격 증명(이름·종류)과 같다', async () => {
  const { REQUIRED_CREDENTIALS } = await import('./naru/setup.ts');
  const used = new Set<string>();
  for (const f of (await readdir(path.join(REPO, 'n8n/workflows'))).filter((x) => x.endsWith('.json'))) {
    const j = JSON.parse(await readFile(path.join(REPO, 'n8n/workflows', f), 'utf8')) as { nodes: { credentials?: Record<string, { name: string }> }[] };
    for (const n of j.nodes) for (const [t, v] of Object.entries(n.credentials ?? {})) used.add(`${t}|${v.name}`);
  }
  assert.deepEqual([...used].sort(), REQUIRED_CREDENTIALS.map((c) => `${c.type}|${c.name}`).sort());
});

test('credentialGaps: 없는 것·이름이 겹치는 것', async () => {
  const { credentialGaps } = await import('./naru/setup.ts');
  const all = [
    { name: 'Google Calendar account', type: 'googleCalendarOAuth2Api', data: 'U2FsdGVk…' },
    { name: 'naru-slack-bot', type: 'slackApi' },
    { name: 'naru-exec-bearer', type: 'httpBearerAuth' },
    { name: 'naru-mcp-bearer', type: 'httpBearerAuth' },
  ];
  assert.deepEqual(credentialGaps(all), { missing: [], dup: [] });
  assert.deepEqual(credentialGaps(all.slice(1)).missing, ['Google Calendar account']);
  assert.deepEqual(credentialGaps([...all, { name: 'naru-slack-bot', type: 'slackApi' }]).dup, ['naru-slack-bot']);
  assert.deepEqual(credentialGaps([{ name: 'naru-slack-bot', type: 'httpBearerAuth' }]).missing.length, 4); // 종류가 다르면 없는 것
  assert.equal(credentialGaps('x').missing.length, 4);
});

test('idsFromList·dmCandidates·destinationFor·commitFromTag', async () => {
  const { idsFromList, dmCandidates, destinationFor, commitFromTag } = await import('./naru/setup.ts');
  assert.deepEqual(idsFromList('PUslAxRW0W5HCY4D\n\nUser settings loaded\nabcDEF1234567\n'), ['PUslAxRW0W5HCY4D', 'abcDEF1234567']);
  const mgs = [
    { id: 'm1', channel_type: 'slack', platform_id: 'slack:D0AAA', is_group: 0, unknown_sender_policy: 'strict', denied_at: null },
    { id: 'm2', channel_type: 'slack', platform_id: 'slack:C0BBB', is_group: 1 },
    { id: 'm3', channel_type: 'slack', platform_id: 'slack:D0CCC', denied_at: '2026-11-25' },
    { id: 'm4', channel_type: 'cli', platform_id: 'cli:local' },
  ];
  assert.deepEqual(dmCandidates(mgs).map((m) => m.id), ['m1']);
  const dests = [
    { agent_group_id: 'ag-1', local_name: 'slack-mg-1', target_type: 'channel', target_id: 'm1' },
    { agent_group_id: 'ag-2', local_name: 'other', target_type: 'channel', target_id: 'm1' },
  ];
  assert.equal(destinationFor(dests, 'ag-1', 'm1'), 'slack-mg-1');
  assert.equal(destinationFor(dests, 'ag-1', 'm9'), undefined);
  assert.equal(commitFromTag('v2026.11.0-beta.1-11-g9cceb160'), '9cceb160');
  assert.equal(commitFromTag('v2026.11.0'), 'v2026.11.0');
  assert.equal(commitFromTag(null), undefined);
});

test('runSetup: profile 에 name 이 없으면 (집 맥) 진행하지 않음, status 는 됨', async () => {
  const { runSetup } = await import('./naru/setup.ts');
  await tempHome();
  const { run } = recorder();
  await assert.rejects(runSetup(REPO, { statusOnly: false, yes: true }, run, () => {}), /집 맥/);
  const r = await runSetup(REPO, { statusOnly: true, yes: false }, run, () => {});
  assert.equal(r.allDone, false);
  const { steps } = await import('./naru/setup.ts');
  assert.equal(r.lines.length, steps().length);
});

test('runSetup: 처음 막힌 사람 단계에서 할 일을 보여 주고 멈춤, 아무것도 실행하지 않음', async () => {
  const { runSetup } = await import('./naru/setup.ts');
  await tempHome({ name: 'company-mac', provider: 'claude' });
  const { run, calls } = recorder();
  const r = await runSetup(REPO, { statusOnly: false, yes: true }, run, () => {});
  assert.equal(r.stoppedAt, 'preflight'); // 가짜 run 은 모든 명령이 실패 → 도구 없음
  assert.ok(r.lines.some((l) => l.includes('preflight 의 ❌')));
  assert.ok(!calls.some((c) => /^(docker compose up|git config core\.hooksPath \.githooks)/.test(c)));
});

test('useModel claude: 그룹 provider=claude·모델 비움·재시작, profile.provider 기록', async () => {
  const { useModel } = await import('./naru/model.ts');
  const home = await tempHome();
  const nc = path.join(home, 'nc');
  await mkdir(path.join(nc, 'bin'), { recursive: true });
  await writeFile(path.join(nc, 'bin/ncl'), '');
  await mkdir(path.join(home, '.naru'), { recursive: true });
  await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify({ name: 'company-mac', nanoclawDir: nc, agentGroupId: 'ag-11111111-2222-3333-4444-555555555555', provider: 'gemini' }));
  const { run, calls } = recorder(() => ({ code: 0 }));
  await useModel(REPO, 'claude', { run, snapshot: false });
  assert.ok(calls.includes('ncl groups config update --id ag-11111111-2222-3333-4444-555555555555 --provider claude --model '));
  assert.ok(calls.includes('ncl groups restart --id ag-11111111-2222-3333-4444-555555555555'));
  assert.ok(!calls.some((c) => c.startsWith('launchctl')));
  assert.equal(JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8')).provider, 'claude');
});

test('useModel: 새 PC에 agentGroupId 가 없으면 집 맥 그룹으로 바꾸지 않고 멈춤', async () => {
  const { useModel } = await import('./naru/model.ts');
  const home = await tempHome();
  const nc = path.join(home, 'nc');
  await mkdir(path.join(nc, 'bin'), { recursive: true });
  await writeFile(path.join(nc, 'bin/ncl'), '');
  await mkdir(path.join(home, '.naru'), { recursive: true });
  await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify({ name: 'company-mac', nanoclawDir: nc }));
  const { run, calls } = recorder(() => ({ code: 0 }));
  await assert.rejects(useModel(REPO, 'claude', { run, snapshot: false }), /agentGroupId/);
  assert.equal(calls.length, 0);
});

test('useModel gemini: OpenCode 없으면 설치 명령 안내, 있으면 본·보조 모델 둘 다 + 나노클로 재시작 + opencode', async () => {
  const { useModel } = await import('./naru/model.ts');
  const home = await tempHome();
  const nc = path.join(home, 'nc');
  await mkdir(path.join(nc, 'bin'), { recursive: true });
  await mkdir(path.join(nc, 'src/providers'), { recursive: true });
  await writeFile(path.join(nc, 'bin/ncl'), '');
  await mkdir(path.join(home, '.naru'), { recursive: true });
  const G = 'ag-11111111-2222-3333-4444-555555555555';
  await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify({ name: 'company-mac', nanoclawDir: nc, agentGroupId: G }));
  const { run, calls } = recorder((cmd, args) => (cmd === 'launchctl' && args[0] === 'list' ? { code: 0, stdout: '-\t0\tcom.apple.x\n123\t0\tcom.nanoclaw.abc\n' } : { code: 0 }));
  await writeFile(path.join(nc, 'src/providers/index.ts'), "import './claude.js';\n");
  await assert.rejects(useModel(REPO, 'gemini', { run, snapshot: false, geminiModel: 'google/gemini-3.8-flash' }), /provider-auth opencode/);
  await writeFile(path.join(nc, 'src/providers/index.ts'), "import './claude.js';\nimport './opencode.js';\n");
  const env = 'SLACK_BOT_TOKEN=keep-me\nOPENCODE_PROVIDER=google\nOPENCODE_BASE_URL=native\nOPENCODE_MODEL=google/gemini-3.8-flash\nOPENCODE_SMALL_MODEL=google/gemini-2.5-pro\n';
  await writeFile(path.join(nc, '.env'), env);
  await chmod(path.join(nc, '.env'), 0o600);
  await assert.rejects(useModel(REPO, 'gemini', { run, snapshot: false, geminiModel: 'gemini-3.8-flash' }), /google\/<모델 id>/);
  const done = await useModel(REPO, 'gemini', { run, snapshot: false, geminiModel: 'google/gemini-3.7-flash' });
  const after = await readFile(path.join(nc, '.env'), 'utf8');
  assert.equal(after, 'SLACK_BOT_TOKEN=keep-me\nOPENCODE_PROVIDER=google\nOPENCODE_BASE_URL=native\nOPENCODE_MODEL=google/gemini-3.7-flash\nOPENCODE_SMALL_MODEL=google/gemini-3.7-flash\n');
  assert.ok(!done.join('\n').includes('keep-me'));
  const i = calls.findIndex((c) => c.startsWith('launchctl kickstart -k gui/') && c.endsWith('/com.nanoclaw.abc'));
  const j = calls.indexOf(`ncl groups config update --id ${G} --provider opencode --model `);
  assert.ok(i >= 0 && j > i, '나노클로 재시작 뒤에 그룹을 바꿈');
  const p = JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8'));
  assert.deepEqual([p.provider, p.geminiModel], ['gemini', 'google/gemini-3.7-flash']);
});

test('opencodeEnv 는 OPENCODE_* 만 읽음, setEnvLines 는 그 줄만', async () => {
  const { opencodeEnv, setEnvLines } = await import('./naru/model.ts');
  assert.deepEqual(opencodeEnv('ANTHROPIC_API_KEY=sk\nOPENCODE_MODEL="google/x"\n'), { OPENCODE_MODEL: 'google/x' });
  const r = setEnvLines('A=1\nOPENCODE_MODEL=a\n', { OPENCODE_MODEL: 'a', OPENCODE_SMALL_MODEL: 'a' });
  assert.equal(r.text, 'A=1\nOPENCODE_MODEL=a\nOPENCODE_SMALL_MODEL=a\n');
  assert.deepEqual(r.changed, ['OPENCODE_SMALL_MODEL']);
});

test('profile: provider·geminiModel 형식 검사, expectedProvider', async () => {
  const { validateProfile, expectedProvider } = await import('./naru/profile.ts');
  assert.equal(validateProfile({ provider: 'gemini', geminiModel: 'google/gemini-3.8-flash' }).provider, 'gemini');
  assert.throws(() => validateProfile({ provider: 'gpt' }));
  assert.throws(() => validateProfile({ geminiModel: 'gemini-3.8-flash' }));
  assert.equal(expectedProvider({}), 'claude');
  assert.equal(expectedProvider({ provider: 'gemini' }), 'opencode');
});

test('envValue: 키 하나만 읽음', async () => {
  const { envValue } = await import('./naru/setup.ts');
  assert.equal(envValue('NARU_EXEC_TOKEN=x\nNARU_EXEC_REPOS_CONFIG="~/.naru/repos.json"\n', 'NARU_EXEC_REPOS_CONFIG'), '~/.naru/repos.json');
  assert.equal(envValue('A=1\n', 'B'), undefined);
});

test('naru-exec-env: profile.reposConfig 가 있으면 이미 있는 값도 바꾸고 토큰은 그대로', async () => {
  const { steps } = await import('./naru/setup.ts');
  const home = await tempHome();
  const repo = await mkdtemp(path.join(os.tmpdir(), 'naru-setup-repo-'));
  await mkdir(path.join(repo, 'naru-exec'), { recursive: true });
  const env = 'NARU_EXEC_TOKEN=keep-token\nNARU_EXEC_PORT=8790\nNARU_EXEC_REPOS_CONFIG=../config/repos.demo.json\nNARU_EXEC_NOTIFY_CONFIG=/x/n.json\n';
  await writeFile(path.join(repo, 'naru-exec/.env'), env);
  const step = steps().find((s) => s.id === 'naru-exec-env')!;
  const { run, calls } = recorder(); // launchctl print 실패 = 서비스 없음 → 재시작 안 함
  const c = { repoRoot: repo, run, home, profile: { name: 'company-mac' } as Record<string, string>, state: {}, nanoclawDir: '', ncl: '' };
  assert.equal((await step.check(c as never)).done, true); // reposConfig 없으면 시연 목록 그대로 OK
  c.profile.reposConfig = '~/.naru/repos.json';
  const before = await step.check(c as never);
  assert.equal(before.done, false);
  assert.match(before.detail ?? '', /profile 은 ~\/\.naru\/repos\.json/);
  const done = await step.apply!(c as never);
  assert.ok(!done.join('\n').includes('keep-token'));
  assert.equal(await readFile(path.join(repo, 'naru-exec/.env'), 'utf8'), env.replace('../config/repos.demo.json', '~/.naru/repos.json'));
  assert.equal((await step.check(c as never)).done, true);
  assert.ok(!calls.some((x) => x.includes('service restart')));
});

test('profile reposConfig 형식 검사', async () => {
  const { validateProfile } = await import('./naru/profile.ts');
  assert.equal(validateProfile({ reposConfig: '~/.naru/repos.json' }).reposConfig, '~/.naru/repos.json');
  assert.equal(validateProfile({ reposConfig: '/Users/me/work/repos.json' }).reposConfig, '/Users/me/work/repos.json');
  assert.throws(() => validateProfile({ reposConfig: 'repos.json' }));
  assert.throws(() => validateProfile({ reposConfig: '~/.naru/repos.yaml' }));
});

test('pickNaruDm: DM 이 여럿이면 나루 그룹에 wiring 된 것만 (destination 이 남아 있어도)', async () => {
  const { pickNaruDm } = await import('./naru/setup.ts');
  const mgs = [
    { id: 'mg-a', channel_type: 'slack', platform_id: 'slack:D0AAA', is_group: 0 },
    { id: 'mg-b', channel_type: 'slack', platform_id: 'slack:D0BBB', is_group: 0 },
  ];
  const wirings = [{ id: 'w1', messaging_group_id: 'mg-b', agent_group_id: 'ag-naru' }, { id: 'w2', messaging_group_id: 'mg-a', agent_group_id: 'ag-other' }];
  assert.deepEqual(pickNaruDm(mgs, wirings, 'ag-naru').map((m) => m.id), ['mg-b']);
  assert.equal(pickNaruDm(mgs, [], 'ag-naru').length, 0);
});

test('naruGroupCandidates: folder naru 우선, 없으면 이름 나루 (새 마법사 dm-with-unnamed)', async () => {
  const { naruGroupCandidates } = await import('./naru/setup.ts');
  const rows = [
    { id: 'ag-1', name: '나루', folder: 'dm-with-unnamed' },
    { id: 'ag-2', name: 'Terminal Agent', folder: 'ping_test' },
  ];
  assert.deepEqual(naruGroupCandidates(rows).map((g) => g.id), ['ag-1']);
  assert.deepEqual(naruGroupCandidates([...rows, { id: 'ag-3', name: 'x', folder: 'naru' }]).map((g) => g.id), ['ag-3']);
});

test('applyProfile: groupFolder 가 있으면 groupDir = nanoclawDir/groups/<folder>', async () => {
  const { applyProfile } = await import('./naru/profile.ts');
  const cfg = { nanoclawDir: '~/nanoclaw', groupDir: '~/nanoclaw/groups/naru', agentGroupId: 'ag-x', destination: 'd' };
  assert.equal(applyProfile(cfg, { groupFolder: 'dm-with-unnamed' }).groupDir, '~/nanoclaw/groups/dm-with-unnamed');
  assert.equal(applyProfile(cfg, { nanoclawDir: '/Users/f/nc', groupFolder: 'dm-x' }).groupDir, '/Users/f/nc/groups/dm-x');
  assert.equal(applyProfile(cfg, {}).groupDir, '~/nanoclaw/groups/naru');
});
