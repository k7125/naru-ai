// node --test scripts/naru-install.test.ts   (동료 설치 naru.ts install, 11/27)
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import type { Runner } from './naru/doctor.ts';
import type { IO } from './naru/prompt.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

console.log = () => {};

const REPO = path.resolve(import.meta.dirname, '..');

async function tempHome(profile?: Record<string, unknown>) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-install-home-'));
  process.env.HOME = home;
  if (profile) {
    await mkdir(path.join(home, '.naru'), { recursive: true });
    await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify(profile));
  }
  return home;
}

function recorder(answer: (cmd: string, args: string[]) => { code: number; stdout?: string; stderr?: string } = () => ({ code: 1 })) {
  const calls: string[] = [];
  const run: Runner = async (cmd, args) => {
    calls.push([path.basename(cmd), ...args].join(' '));
    const a = answer(cmd, args);
    return { code: a.code, stdout: a.stdout ?? '', stderr: a.stderr ?? '' };
  };
  return { calls, run };
}

function scriptedIO(answers: string[]): IO & { printed: string[]; asked: string[] } {
  const printed: string[] = [];
  const asked: string[] = [];
  const next = async (q: string) => { asked.push(q); if (!answers.length) throw new Error(`답이 모자람: ${q}`); return answers.shift()!; };
  return { printed, asked, print: (s) => printed.push(s), ask: next, secret: next };
}

const ncl = (data: unknown) => JSON.stringify({ ok: true, data });

test('defaultPcName·repoNameOf·updateLocalOf·parsePicks', async () => {
  const { defaultPcName, repoNameOf, updateLocalOf, parsePicks } = await import('./naru/install.ts');
  assert.equal(defaultPcName('Hong-MacBook-Pro.local'), 'hong-macbook-pro');
  assert.equal(defaultPcName('홍길동의 MacBook'), 'macbook');
  assert.equal(defaultPcName('...'), 'my-mac');
  assert.equal(repoNameOf('TBN-CMS_Api'), 'tbn-cms_api');
  assert.equal(repoNameOf('.hidden'), 'hidden');
  assert.deepEqual(updateLocalOf(['feature/x', 'dev', 'main', 'hotfix', 'stage']), ['main', 'dev', 'stage']); // feature 브랜치는 안 넣음, 순서 고정
  assert.equal(repoNameOf('ncms/ncms-admin-api'), 'ncms-admin-api');
  assert.deepEqual(parsePicks('', 3), [0, 1, 2]);
  assert.deepEqual(parsePicks('3,1', 3), [0, 2]);
  assert.deepEqual(parsePicks('1-2 3', 4), [0, 1, 2]);
  assert.equal(typeof parsePicks('5', 3), 'string');
  assert.equal(typeof parsePicks('x', 3), 'string');
});

test('reposConfigFor: naru-exec 설정 검사를 통과하고, 커밋 제목은 기본으로 안 보냄, 이름 겹치면 번호', async () => {
  const { reposConfigFor } = await import('./naru/install.ts');
  const { loadConfig } = await import('../naru-exec/src/config.ts');
  const root = await mkdtemp(path.join(os.tmpdir(), 'naru-work-'));
  for (const d of ['Api', 'api', 'web']) {
    await mkdir(path.join(root, d));
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: path.join(root, d) });
    execFileSync('git', ['remote', 'add', 'origin', 'git@bitbucket.org:corp/x.git'], { cwd: path.join(root, d) });
  }
  const cfg = reposConfigFor(root, [{ dir: 'Api', branches: ['main', 'dev'] }, { dir: 'api', branches: ['main'] }, { dir: 'web', branches: ['main'] }], false) as { repos: Record<string, { commitSubjects?: boolean; default: boolean }> };
  assert.deepEqual(Object.keys(cfg.repos), ['api', 'api-2', 'web']);
  assert.ok(Object.values(cfg.repos).every((r) => r.commitSubjects === false && r.default === true));
  const file = path.join(root, 'repos.json');
  await writeFile(file, JSON.stringify(cfg));
  const loaded = await loadConfig(file, { gitEnv: process.env });
  const repos = (loaded as unknown as { repos: unknown }).repos;
  assert.equal(Array.isArray(repos) ? repos.length : repos instanceof Map ? repos.size : Object.keys(repos as object).length, 3);
  const withSubjects = reposConfigFor(root, [{ dir: 'web', branches: ['main'] }], true) as { repos: Record<string, Record<string, unknown>> };
  assert.equal('commitSubjects' in withSubjects.repos.web!, false);
  assert.equal('localFiles' in withSubjects.repos.web!, false);
  // 12/11 로컬 파일 허용 → naru-exec 설정 검사도 통과
  const local = reposConfigFor(root, [{ dir: 'web', branches: ['main'] }], false, true) as { repos: Record<string, Record<string, unknown>> };
  assert.equal(local.repos.web!.localFiles, 'ignore-untracked');
  await writeFile(file, JSON.stringify(local));
  const loaded2 = await loadConfig(file, { gitEnv: process.env });
  assert.equal([...(loaded2.repos as Map<string, { localFiles: string }>).values()][0]!.localFiles, 'ignore-untracked');
});

test('looksInstalled: n8n·naru-exec·나노클로 중 하나라도 있으면 (집 맥 보호)', async () => {
  const { looksInstalled } = await import('./naru/install.ts');
  assert.equal(looksInstalled({ n8nContainer: false, execAgent: false, nanoclawService: false }), false);
  assert.equal(looksInstalled({ n8nContainer: false, execAgent: false, nanoclawService: true }), true);
});

test('n8n-api: 비밀번호 규칙·쿠키·자격 증명 파일', async () => {
  const m = await import('./naru/n8n-api.ts');
  assert.equal(m.passwordProblem('short1A'), '8~64자');
  assert.match(m.passwordProblem('longpassword') ?? '', /숫자/);
  assert.match(m.passwordProblem('longpassword1') ?? '', /대문자/);
  assert.equal(m.passwordProblem('Longpassword1'), undefined);
  assert.equal(m.emailProblem('a@b.co'), undefined);
  assert.ok(m.emailProblem('ab.co'));
  assert.equal(m.authCookie(['rl=1; Path=/', 'n8n-auth=eyJ.x.y; Path=/; HttpOnly; Secure']), 'n8n-auth=eyJ.x.y');
  assert.equal(m.authCookie(['x=1']), undefined);
  assert.equal(m.clientIdProblem('12345-abc123.apps.googleusercontent.com'), undefined);
  assert.ok(m.clientIdProblem('GOCSPX-xxx'));
  const f = JSON.parse(m.credentialFile([m.bearer('naru-exec-bearer', 'tok'), m.slackBot('xoxb-1'), m.googleCalendar('1-a.apps.googleusercontent.com', 'sec')]));
  assert.deepEqual(f.map((x: { name: string; type: string }) => `${x.name}|${x.type}`), ['naru-exec-bearer|httpBearerAuth', 'naru-slack-bot|slackApi', 'Google Calendar account|googleCalendarOAuth2Api']);
  assert.deepEqual(f[0].data, { token: 'tok' });
  assert.deepEqual(f[1].data, { accessToken: 'xoxb-1' });
  assert.throws(() => m.credentialFile([m.bearer('naru-mcp-bearer', '')]), /비어/);
});

test('n8n-api: 공용 봇 자격 증명 id 가 notify-slack 을 바꿀 때 넣는 id 와 같다', async () => {
  const { CREDENTIAL_IDS } = await import('./naru/n8n-api.ts');
  const { toRelayNotifySlack } = await import('./naru/profile.ts');
  const wf = await readFile(path.join(REPO, 'n8n/workflows/notify-slack.json'), 'utf8');
  const out = JSON.parse(toRelayNotifySlack(wf, { relayUrl: 'https://1-2-3-4.sslip.io', relayDmPlatformId: 'slack:D0ABCDEFG', notifyVia: 'shared' }));
  const send = out.nodes.find((n: { name: string }) => n.name === 'Send to Naru DM');
  assert.equal(send.credentials.httpBearerAuth.id, CREDENTIAL_IDS['naru-relay-bot']);
});

test('importCredentials: 값은 표준 입력으로만, 명령줄에는 파일 이름만, 끝나면 지움', async () => {
  const { importCredentials, bearer } = await import('./naru/n8n-api.ts');
  const piped: string[] = [];
  const { calls, run } = recorder(() => ({ code: 0 }));
  await importCredentials(run, [bearer('naru-mcp-bearer', 'SECRET-TOKEN-VALUE')], async (_c, _f, text) => { piped.push(text); return 0; });
  assert.match(piped[0]!, /SECRET-TOKEN-VALUE/);
  assert.ok(calls.every((c) => !c.includes('SECRET-TOKEN-VALUE')));
  assert.match(calls[0]!, /^docker exec naru-n8n n8n import:credentials --input=\/tmp\/naru-cred-[0-9a-f]{12}\.json$/);
  assert.match(calls[1]!, /^docker exec naru-n8n rm -f \/tmp\/naru-cred-/);
});

test('onecli: JSON 출력 읽기 (배열·hint 로 감싼 것), 에이전트 id, MCP 있는지', async () => {
  const o = await import('./naru/onecli.ts');
  const rows = [{ id: 'agt1', identifier: 'ag-123-abc', name: '나루' }];
  assert.deepEqual(o.jsonRows(JSON.stringify(rows)), rows);
  assert.deepEqual(o.jsonRows(JSON.stringify({ hint: 'x', data: rows })), rows);
  assert.deepEqual(o.jsonRows('not json'), []);
  assert.equal(o.agentIdFor(rows, 'ag-123-abc'), 'agt1');
  assert.equal(o.agentIdFor(rows, 'ag-999'), undefined);
  assert.equal(o.jsonObject(JSON.stringify({ hint: 'h', id: 's1' }))?.id, 's1');
  assert.equal(o.groupHasMcp({ mcpServers: { n8n: { url: 'http://host.docker.internal:5678/mcp/naru' } } }), true);
  assert.equal(o.groupHasMcp({}), false);
});

test('connectMcp: 예전 n8n-mcp 비밀값이 남아 있으면 지우고 새로 만들어 붙인다 (다시 설치한 PC, 11/28)', async () => {
  const { connectMcp } = await import('./naru/onecli.ts');
  const { calls, run } = recorder((_cmd, args) => {
    const a = args.join(' ');
    if (a.startsWith('secrets list')) return { code: 0, stdout: JSON.stringify([{ id: 'old1', name: 'n8n-mcp' }]) };
    if (a.startsWith('secrets create')) return { code: 0, stdout: JSON.stringify({ id: 'new1' }) };
    if (a.startsWith('agents list')) return { code: 0, stdout: JSON.stringify([{ id: 'agt1', identifier: 'ag-1-x' }]) };
    if (a.startsWith('groups config get')) return { code: 0, stdout: ncl({ mcpServers: { n8n: { url: 'http://host.docker.internal:5678/mcp/naru' } } }) };
    return { code: 0 };
  });
  await connectMcp(run, { ncl: '/n/bin/ncl', groupId: 'ag-1-x', groupName: '나루', mcpToken: 'T' });
  const i = (p: string) => calls.findIndex((c) => c.startsWith(p));
  assert.ok(i('onecli secrets delete --id old1') >= 0 && i('onecli secrets delete') < i('onecli secrets create'));
  assert.ok(calls.includes('onecli agents grants attach-secret --id agt1 --secret-id new1'));
  assert.ok(!calls.some((c) => c.includes('add-mcp-server'))); // MCP 서버는 이미 있음
});

test('connectMcp: 비밀값 만들기 → 에이전트 없으면 만들기 → 붙이기 → MCP 서버 → 재시작, 토큰은 명령줄에 안 나옴', async () => {
  const { connectMcp } = await import('./naru/onecli.ts');
  let agents: unknown[] = [];
  const { calls, run } = recorder((cmd, args) => {
    const a = args.join(' ');
    if (a.startsWith('secrets list')) return { code: 0, stdout: '[]' };
    if (a.startsWith('secrets create')) return { code: 0, stdout: JSON.stringify({ id: 'sec1', name: 'n8n-mcp' }) };
    if (a.startsWith('agents list')) return { code: 0, stdout: JSON.stringify(agents) };
    if (a.startsWith('agents create')) { agents = [{ id: 'agt9', identifier: 'ag-1-x', name: '나루' }]; return { code: 0, stdout: '{}' }; }
    if (a.startsWith('groups config get')) return { code: 0, stdout: ncl({ mcpServers: {} }) };
    return { code: 0 };
  });
  const done = await connectMcp(run, { ncl: '/n/bin/ncl', groupId: 'ag-1-x', groupName: '나루', mcpToken: 'TOPSECRET' });
  assert.ok(calls.every((c) => !c.includes('TOPSECRET')));
  assert.ok(calls.some((c) => c === 'onecli agents grants attach-secret --id agt9 --secret-id sec1'));
  assert.ok(calls.some((c) => c === 'ncl groups config add-mcp-server --id ag-1-x --name n8n --url http://host.docker.internal:5678/mcp/naru'));
  assert.equal(calls.at(-1), 'ncl groups restart --id ag-1-x');
  assert.ok(done.some((d) => /에이전트 만듦/.test(d)));
  const sc = calls.find((c) => c.startsWith('onecli secrets create'))!;
  assert.match(sc, /--path-pattern \/mcp\/naru --header-name Authorization --value-format Bearer \{value\} --file \S+\/token$/);
});

test('requiredCredentials: 공용 봇만이면 naru-slack-bot 대신 naru-relay-bot', async () => {
  const { requiredCredentials, credentialGaps } = await import('./naru/setup.ts');
  assert.deepEqual(requiredCredentials({}).map((c) => c.name).sort(), ['Google Calendar account', 'naru-exec-bearer', 'naru-mcp-bearer', 'naru-slack-bot']);
  const shared = requiredCredentials({ slackMode: 'shared' });
  assert.deepEqual(shared.map((c) => c.name).sort(), ['Google Calendar account', 'naru-exec-bearer', 'naru-mcp-bearer', 'naru-relay-bot']);
  assert.deepEqual(credentialGaps([{ name: 'naru-relay-bot', type: 'httpBearerAuth' }], shared).missing.length, 3);
});

test('setup 단계: 공용 봇만이면 Slack 앱·개인 DM 단계는 해당 없음, 공용 봇 단계는 반대', async () => {
  const { steps } = await import('./naru/setup.ts');
  const all = steps();
  const ids = all.map((s) => s.id);
  for (const id of ['relay-pair', 'relay-owner', 'relay-dm', 'seed-meetings']) assert.ok(ids.includes(id), id);
  // 순서: 그룹 → 공용 봇 → 모델·알림 설정 / 자격 증명 → 워크플로 → MCP → 브리핑 → 시드
  const at = (id: string) => ids.indexOf(id);
  assert.ok(at('nanoclaw') < at('cjk-fonts') && at('cjk-fonts') < at('naru-group'));
  assert.ok(at('naru-group') < at('relay-pair') && at('relay-pair') < at('relay-owner') && at('relay-owner') < at('relay-dm') && at('relay-dm') < at('notify-config'));
  assert.ok(at('relay-dm') < at('workflows') && at('n8n-credentials') < at('workflows') && at('workflows') < at('seed-meetings'));
  const c = { profile: { slackMode: 'shared' } } as never;
  const p = { profile: {} } as never;
  const applies = (id: string, ctx: never) => all.find((s) => s.id === id)!.applies?.(ctx) ?? true;
  assert.equal(applies('slack-app', c), false);
  assert.equal(applies('slack-dm', c), false);
  assert.equal(applies('relay-pair', c), true);
  assert.equal(applies('slack-app', p), true);
  assert.equal(applies('relay-dm', p), false);
  // 사람 단계는 모두 install 에서 대신 할 수 있다 (preflight·slack-app 은 안내만)
  for (const s of all.filter((x) => x.kind === 'manual' && !['preflight', 'slack-app'].includes(x.id))) assert.ok(s.ask, `${s.id} 에 ask 가 없음`);
});

test('SEED_MEETINGS_ID 는 seed-meetings 워크플로 id, 수동 실행 전용(게시 안 함)', async () => {
  const { SEED_MEETINGS_ID, WIZARD_SKIP_SHARED } = await import('./naru/setup.ts');
  const wf = JSON.parse(await readFile(path.join(REPO, 'n8n/workflows/seed-meetings.json'), 'utf8'));
  assert.equal(wf.id, SEED_MEETINGS_ID);
  assert.equal(wf.active, false);
  assert.ok(wf.nodes.some((n: { type: string }) => n.type === 'n8n-nodes-base.manualTrigger'));
  assert.deepEqual(WIZARD_SKIP_SHARED.split(','), ['channel', 'slack-reminder', 'cli-agent', 'first-chat']);
});

test('config/install.json: 형식', async () => {
  const j = JSON.parse(await readFile(path.join(REPO, 'config/install.json'), 'utf8'));
  const { normalizeRelayUrl } = await import('./naru/relay.ts');
  assert.equal(normalizeRelayUrl(j.relayUrl), j.relayUrl);
  assert.match(j.nanoclaw.repo, /^https:\/\/github\.com\/k7125\/naru-nanoclaw\.git$/);
  assert.match(j.nanoclaw.sharedRef, /^naru-shared-v\d+$/);
  assert.match(j.geminiModel, /^google\//);
});

test('relay-dm ask: 대화방 strict·known 연결 → profile 보낼 곳·알림을 공용 봇으로, notify-route.json', async () => {
  const home = await tempHome({ name: 'colleague-mac', provider: 'claude', slackMode: 'shared', agentGroupId: 'ag-77-abcdef', relayUrl: 'https://1-2-3-4.sslip.io', relayDmPlatformId: 'slack:D0RELAY01', relayUserId: 'U0COLL001', slackOwnerId: 'U0COLL001' });
  const nc = path.join(home, 'nanoclaw');
  await mkdir(path.join(nc, 'bin'), { recursive: true });
  await writeFile(path.join(nc, 'bin/ncl'), '');
  let wired = false;
  const { calls, run } = recorder((_cmd, args) => {
    const a = args.join(' ');
    if (a.startsWith('messaging-groups list')) return { code: 0, stdout: ncl([{ id: 'mg-r', channel_type: 'slack', instance: 'slack-relay', platform_id: 'slack:D0RELAY01', unknown_sender_policy: 'request_approval' }]) };
    if (a.startsWith('wirings list')) return { code: 0, stdout: ncl(wired ? [{ id: 'w1', messaging_group_id: 'mg-r', agent_group_id: 'ag-77-abcdef', sender_scope: 'known' }] : []) };
    if (a.startsWith('wirings create')) { wired = true; return { code: 0, stdout: ncl({}) }; }
    if (a.startsWith('destinations list')) return { code: 0, stdout: ncl([{ agent_group_id: 'ag-77-abcdef', local_name: 'slack-relay-dm', target_type: 'channel', target_id: 'mg-r' }]) };
    return { code: 0, stdout: ncl({}) };
  });
  const { steps, buildCtx } = await import('./naru/setup.ts');
  const c = await buildCtx(REPO, run, { io: scriptedIO([]) });
  const step = steps().find((s) => s.id === 'relay-dm')!;
  const out = await step.ask!(c as never);
  assert.ok(calls.includes('ncl messaging-groups update --id mg-r --unknown-sender-policy strict'));
  assert.ok(calls.includes('ncl wirings create --messaging-group-id mg-r --agent-group-id ag-77-abcdef --sender-scope known'));
  const p = JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8'));
  assert.equal(p.slackDmPlatformId, 'slack:D0RELAY01');
  assert.equal(p.destination, 'slack-relay-dm');
  assert.equal(p.notifyVia, 'shared');
  assert.equal(p.relayDestination, 'slack-relay-dm');
  const route = JSON.parse(await readFile(path.join(home, '.naru/notify-route.json'), 'utf8'));
  assert.deepEqual(route, { via: 'shared', instance: 'slack-relay', platformId: 'slack:D0RELAY01', senderId: 'U0COLL001' });
  assert.ok(out.some((l) => /공용 봇 DM/.test(l)));
});

test('n8n-owner ask: 소유자가 이미 있으면 묻지 않고 기록만', async () => {
  await tempHome({ name: 'colleague-mac', provider: 'claude', slackMode: 'shared' });
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ data: { userManagement: { showSetupOnFirstLoad: false } } }), { status: 200 })) as typeof fetch;
  try {
    const { steps, buildCtx } = await import('./naru/setup.ts');
    const io = scriptedIO([]);
    const c = await buildCtx(REPO, recorder().run, { io });
    const out = await steps().find((s) => s.id === 'n8n-owner')!.ask!(c as never);
    assert.deepEqual(out, ['n8n 소유자 이미 있음']);
    assert.equal(io.asked.length, 0);
    assert.ok(c.state['n8n-owner']);
  } finally { globalThis.fetch = realFetch; }
});

test('n8n-owner ask: 새로 만들 때 비밀번호 두 번, 소유자 → 데이터 테이블, 비밀번호는 출력 안 함', async () => {
  await tempHome({ name: 'colleague-mac', provider: 'claude', slackMode: 'shared' });
  const realFetch = globalThis.fetch;
  const seen: { url: string; method: string; body?: string; cookie?: string }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const h = (init.headers ?? {}) as Record<string, string>;
    seen.push({ url: String(url), method: init.method ?? 'GET', body: init.body as string | undefined, cookie: h.Cookie });
    const u = String(url);
    if (u.endsWith('/rest/settings')) return new Response(JSON.stringify({ data: { userManagement: { showSetupOnFirstLoad: true } } }), { status: 200 });
    if (u.endsWith('/rest/owner/setup')) return new Response('{"data":{}}', { status: 200, headers: { 'Set-Cookie': 'n8n-auth=COOKIE1; Path=/; HttpOnly' } });
    if (u.endsWith('/rest/projects/personal')) return new Response('{"data":{"id":"prj1"}}', { status: 200 });
    if (u.endsWith('/rest/projects/prj1/data-tables') && (init.method ?? 'GET') === 'GET') return new Response('{"data":{"count":0,"data":[]}}', { status: 200 });
    if (u.endsWith('/rest/projects/prj1/data-tables')) return new Response('{"data":{"id":"dt1"}}', { status: 200 });
    return new Response('{}', { status: 404 });
  }) as typeof fetch;
  try {
    const { steps, buildCtx } = await import('./naru/setup.ts');
    const io = scriptedIO(['me@corp.com', 'Secret123', 'Secret123']);
    const c = await buildCtx(REPO, recorder().run, { io });
    const out = await steps().find((s) => s.id === 'n8n-owner')!.ask!(c as never);
    assert.deepEqual(out, ['n8n 소유자 me@corp.com', '데이터 테이블 naru_conflicts (열 key)']);
    const create = seen.find((x) => x.method === 'POST' && x.url.endsWith('/data-tables'))!;
    assert.equal(create.cookie, 'n8n-auth=COOKIE1');
    assert.deepEqual(JSON.parse(create.body!), { name: 'naru_conflicts', columns: [{ name: 'key', type: 'string' }] });
    assert.ok(io.printed.every((l) => !l.includes('Secret123')));
    assert.ok(c.state['n8n-datatable']);
  } finally { globalThis.fetch = realFetch; }
});

test('uninstall --keep-profile: profile·repos·인증서만 남기고, profile 에서 그룹·DM·공용 봇 값을 뺀다', async () => {
  const home = await tempHome({ name: 'colleague-mac', provider: 'gemini', slackMode: 'shared', calendarId: 'abc@group.calendar.google.com', agentGroupId: 'ag-1-abcdef', destination: 'x', relayDmPlatformId: 'slack:D0AAAAAAA', relayUserId: 'U0AAAAAAA', notifyVia: 'shared', relayDestination: 'x', relayUrl: 'https://1-2-3-4.sslip.io', reposConfig: '~/.naru/repos.json' });
  for (const f of ['repos.json', 'corp-ca.pem', 'setup-state.json', 'notify-route.json', 'naru-notify.json', 'relay.env']) await writeFile(path.join(home, '.naru', f), '{}');
  const { buildPlan, execute } = await import('./naru/uninstall.ts');
  const inv = { home, repoRoot: REPO, profile: { slackMode: 'shared' }, nanoclawDir: path.join(home, 'nanoclaw'), exec: { loaded: false, target: 'x' }, n8n: { container: false, volumes: [] }, nanoclaw: {}, snapImages: [], naruDir: path.join(home, '.naru') };
  const plan = buildPlan(inv as never, { all: true, keepProfile: true });
  assert.ok(plan.actions.some((a) => a.kind === 'naru-dir-keep'));
  assert.ok(!plan.actions.some((a) => a.kind === 'rm-path' && a.path === inv.naruDir));
  assert.match(plan.manual[0]!, /연결 해제/);
  const r = await execute(plan, inv as never, recorder(() => ({ code: 0 })).run, async () => 0, () => {});
  assert.equal(r.failed, 0);
  assert.deepEqual((await readdir(path.join(home, '.naru'))).sort(), ['corp-ca.pem', 'profile.json', 'repos.json']);
  const p = JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8'));
  assert.deepEqual(Object.keys(p).sort(), ['calendarId', 'name', 'provider', 'relayUrl', 'reposConfig', 'slackMode']);
  assert.ok(!existsSync(path.join(home, '.naru/relay.env')));
});

test('profile slackMode 형식', async () => {
  const { validateProfile } = await import('./naru/profile.ts');
  assert.equal(validateProfile({ slackMode: 'shared' }).slackMode, 'shared');
  assert.throws(() => validateProfile({ slackMode: 'both' }));
});

test('askProfile: 질문 순서대로 profile·repos.json 을 쓴다 (공용 봇·Gemini·업무 레포)', async () => {
  const home = await tempHome();
  const work = path.join(home, 'work');
  const branchOf: Record<string, string> = { 'cms-api': 'main', notes: 'feature/x', 'ncms/ncms-admin-api': 'stage', 'ncms/ncms-admin-ui': 'develop', 'node_modules/pkg': 'main' };
  for (const d of Object.keys(branchOf)) {
    await mkdir(path.join(work, d), { recursive: true });
    execFileSync('git', ['init', '-q', '-b', branchOf[d]!], { cwd: path.join(work, d) });
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'init'], { cwd: path.join(work, d) });
    execFileSync('git', ['remote', 'add', 'origin', 'git@bitbucket.org:corp/x.git'], { cwd: path.join(work, d) });
  }
  const { askProfile } = await import('./naru/install.ts');
  const { loadInstallConfig } = await import('./naru/setup.ts');
  const inst = await loadInstallConfig(REPO);
  // 이름(기본) · Slack 1 · 모델 2 · 템플릿 2 · 레포 1 · 폴더 · 번호(전부) · 커밋 제목 n · 로컬 파일 허용(기본 y, 12/11)
  const io = scriptedIO(['colleague-mac', '1', '2', '2', '1', work, '', 'n', '']);
  const p = await askProfile(io, REPO, {}, inst);
  assert.deepEqual(p, { name: 'colleague-mac', slackMode: 'shared', relayUrl: inst.relayUrl, provider: 'gemini', geminiModel: inst.geminiModel, briefingTemplate: 'developer', reposConfig: '~/.naru/repos.json' });
  const repos = JSON.parse(await readFile(path.join(home, '.naru/repos.json'), 'utf8'));
  // feature 브랜치만 있는 레포·node_modules 는 안 나옴, 폴더 안 레포(ncms/…)·stage 브랜치는 나옴 (11/28)
  assert.deepEqual(Object.keys(repos.repos), ['cms-api', 'ncms-admin-api', 'ncms-admin-ui']);
  assert.equal(repos.repos['ncms-admin-api'].dir, 'ncms/ncms-admin-api');
  assert.deepEqual(repos.repos['ncms-admin-api'].updateLocal, ['stage']);
  assert.equal(repos.root, '~/work');
  assert.equal(repos.repos['cms-api'].commitSubjects, false);
  assert.equal(repos.repos['cms-api'].localFiles, 'ignore-untracked');
  assert.deepEqual(JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8')), p);
});

test('relay-pair ask: 회사 인증서가 있는데 이 프로세스에 NODE_EXTRA_CA_CERTS 가 없으면 다시 시작 요청 (중계 HTTPS 가 막히지 않게)', async () => {
  await tempHome({ name: 'colleague-mac', provider: 'claude', slackMode: 'shared', caCert: '~/.naru/corp-ca.pem' });
  const before = process.env.NODE_EXTRA_CA_CERTS;
  delete process.env.NODE_EXTRA_CA_CERTS;
  try {
    const { steps, buildCtx, NeedCaRestart } = await import('./naru/setup.ts');
    const c = await buildCtx(REPO, recorder().run, { io: scriptedIO([]) });
    await assert.rejects(steps().find((s) => s.id === 'relay-pair')!.ask!(c as never), NeedCaRestart);
  } finally { if (before !== undefined) process.env.NODE_EXTRA_CA_CERTS = before; }
});

test('cjk-fonts: 이미지에 한글 글꼴이 없으면 .env 에 INSTALL_CJK_FONTS=true → build.sh → 그룹 재시작 (11/28)', async () => {
  const home = await tempHome({ name: 'colleague-mac', provider: 'gemini', slackMode: 'shared', agentGroupId: 'ag-9-abcdef' });
  const nc = path.join(home, 'nanoclaw');
  await mkdir(path.join(nc, 'bin'), { recursive: true });
  await writeFile(path.join(nc, 'bin/ncl'), '');
  await writeFile(path.join(nc, '.env'), 'ONECLI_URL=http://x\nINSTALL_CJK_FONTS=false\n');
  let built = false;
  const { calls, run } = recorder((cmd, args) => {
    const a = args.join(' ');
    if (cmd === 'docker' && a.startsWith('image ls')) return { code: 0, stdout: 'nanoclaw-agent-ab12:latest|img1\nnanoclaw-agent-ab12:naru-snap-x|img0\n' };
    if (cmd === 'docker' && a.startsWith('run --rm')) return { code: 0, stdout: built ? 'Noto Sans CJK KR,Noto Sans CJK KR Regular\n' : '' };
    if (cmd === 'bash' && a.endsWith('container/build.sh')) { built = true; return { code: 0 }; }
    return { code: 0 };
  });
  const { steps, buildCtx } = await import('./naru/setup.ts');
  const c = await buildCtx(REPO, run);
  const step = steps().find((s) => s.id === 'cjk-fonts')!;
  assert.equal((await step.check(c)).done, false);
  assert.ok(calls.some((x) => x === 'docker run --rm --network none --entrypoint fc-list nanoclaw-agent-ab12:latest :lang=ko family'));
  const out = await step.apply!(c);
  assert.deepEqual(out, ['INSTALL_CJK_FONTS=true', '에이전트 이미지 다시 빌드 (한글 글꼴)', '나루 그룹 재시작']);
  assert.equal(await readFile(path.join(nc, '.env'), 'utf8'), 'ONECLI_URL=http://x\nINSTALL_CJK_FONTS=true\n');
  assert.ok(calls.includes('ncl groups restart --id ag-9-abcdef'));
  const again = await step.check(c);
  assert.equal(again.done, true);
  assert.match(again.detail ?? '', /^Noto Sans CJK KR/);
});

test('브리핑 템플릿 고르기 설명이 템플릿 파일 내용과 맞음 (12/1)', async () => {
  const { BRIEFING_TEMPLATE_CHOICES } = await import('./naru/install.ts');
  const { readFileSync } = await import('node:fs');
  for (const c of BRIEFING_TEMPLATE_CHOICES) {
    const t = JSON.parse(readFileSync(new URL(`../naru/briefing/templates/${c.value}.json`, import.meta.url), 'utf8')) as { items: { key: string; rest?: boolean; general?: number; it?: number }[] };
    const keys = t.items.map((i) => i.key);
    const label = c.label;
    // 셋 다 공통이라고 적은 것
    for (const k of ['weather', 'events', 'mails', 'suggestion']) assert.ok(keys.includes(k), `${c.value}: ${k}`);
    const has = (k: string) => keys.includes(k);
    assert.equal(/소스 동기화 결과/.test(label), has('sync'), `${c.value}: sync`);
    assert.equal(/점심 메뉴\(/.test(label), has('menu'), `${c.value}: menu`);
    const mails = t.items.find((i) => i.key === 'mails')!;
    assert.equal(/\+ .*나머지 메일 요약/.test(label), mails.rest === true, `${c.value}: rest`);
    const news = t.items.find((i) => i.key === 'news')!;
    const g = news.general ?? 0, it = news.it ?? 0;
    if (it === 0) assert.match(label, new RegExp(`헤드라인 ${g}개`));
    else { assert.match(label, new RegExp(`IT 뉴스 ${it}개`)); assert.match(label, new RegExp(`일반( 뉴스)? ${g}개`)); }
  }
});

test('diskReady: 맥 공간이 모자라면 질문 전에 멈추고 할 일을 보여 줌 (12/1)', async () => {
  const { diskReady } = await import('./naru/install.ts');
  const out: string[] = [];
  const io = { print: (s: string) => out.push(s), ask: async () => '' };
  const dfLine = (kb: number) => `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 500000000 1 ${kb} 99% /System/Volumes/Data\n`;
  const mk = (macKb: number, dockerKb: number): Runner => async (cmd, args) => {
    if (cmd === 'df') return { code: 0, stdout: dfLine(macKb), stderr: '' };
    if (cmd === 'docker' && args[0] === 'info') return { code: 0, stdout: '29.0.0', stderr: '' };
    if (cmd === 'docker' && args[0] === 'run') return { code: 0, stdout: dfLine(dockerKb), stderr: '' };
    return { code: 1, stdout: '', stderr: '' };
  };
  assert.equal(await diskReady(mk(8 * 1024 * 1024, 50 * 1024 * 1024), io), false);
  assert.match(out.join('\n'), /❌ 디스크: 남은 공간 8\.0GB/);
  assert.match(out.join('\n'), /다시 쳐 주세요/);
  out.length = 0;
  assert.equal(await diskReady(mk(60 * 1024 * 1024, 5 * 1024 * 1024), io), false);
  assert.match(out.join('\n'), /Docker 디스크.*Disk usage limit/s);
  out.length = 0;
  assert.equal(await diskReady(mk(60 * 1024 * 1024, 60 * 1024 * 1024), io), true);
  assert.equal(out.length, 0);
});
