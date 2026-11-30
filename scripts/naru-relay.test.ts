// node --test scripts/naru-relay.test.ts — 공용 봇 PC 쪽 (로드맵 3단계 R3-2)
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, stat } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  PATCH_FILE, PATCH_MARKER, RELAY_INSTANCE, baseDmWiring, findRelayMg, judgePatch, judgeRelayMg,
  normalizeRelayUrl, pcNameFrom, relayEnvText, validatePairResponse, wiringCommand, type NclMgRow, type NclWiringRow,
} from './naru/relay.ts';
import { dmCandidates } from './naru/setup.ts';
import { validateProfile } from './naru/profile.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

const REPO = path.resolve(import.meta.dirname, '..');
const RELAY = 'https://34-1-2-3.sslip.io';
const goodResp = {
  ok: true, userId: 'U0CG6C8LUD7', dmChannelId: 'D0RELAY001', teamId: 'T0TEAM001', apiUrl: `${RELAY}/api/`,
  botToken: `xoxb-naru-${'a'.repeat(43)}`, appToken: `xapp-naru-${'b'.repeat(43)}`,
};

test('패치 파일: slack.ts 인스턴스별 API 주소 (기본 앱은 그대로)', async () => {
  const patch = await readFile(path.join(REPO, PATCH_FILE), 'utf8');
  assert.ok(patch.includes('+++ b/src/channels/slack.ts'));
  assert.ok(patch.includes(`+    ${PATCH_MARKER},`), '표시 줄이 패치에 있음 (doctor가 이 줄로 확인)');
  assert.ok(patch.includes('+  const env = readEnvFile([keys.botToken, keys.signingSecret, keys.appToken, keys.apiUrl]);'));
  assert.ok(patch.includes('+    ...(env[keys.apiUrl] ? { apiUrl: env[keys.apiUrl] } : {}),'), '값이 없으면 apiUrl 을 넘기지 않음');
  const added = patch.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  const removed = patch.split('\n').filter((l) => l.startsWith('-') && !l.startsWith('---'));
  assert.equal(added.length, 4);
  assert.equal(removed.length, 1);
  assert.equal(judgePatch(`x\n    ${PATCH_MARKER},\n`).level, 'ok');
  assert.equal(judgePatch('const keys = {};').level, 'fail');
  assert.equal(judgePatch(undefined).level, 'fail');
});

test('PC 이름·중계 주소', () => {
  assert.equal(pcNameFrom(undefined, 'YOUNGui-MacBookPro.local'), 'YOUNGui-MacBookPro');
  assert.equal(pcNameFrom(undefined, 'MacBook Air (2)'), 'MacBook-Air-2');
  assert.equal(pcNameFrom('company-mac', 'x'), 'company-mac');
  assert.equal(pcNameFrom(undefined, 'Youngbae의 MacBook'), 'Youngbae-MacBook');
  assert.throws(() => pcNameFrom(undefined, '맥북'), /--name/, '영문이 하나도 없으면 --name 으로');
  assert.equal(normalizeRelayUrl('https://34-1-2-3.sslip.io/'), RELAY);
  assert.throws(() => normalizeRelayUrl('http://34-1-2-3.sslip.io'));
  assert.throws(() => normalizeRelayUrl('https://x.sslip.io/api'));
  assert.equal(normalizeRelayUrl('http://127.0.0.1:9000'), 'http://127.0.0.1:9000');
});

test('profile: relayUrl·relayDmPlatformId 형식', () => {
  assert.deepEqual(validateProfile({ relayUrl: RELAY, relayDmPlatformId: 'slack:D0RELAY001' }), { relayUrl: RELAY, relayDmPlatformId: 'slack:D0RELAY001' });
  assert.throws(() => validateProfile({ relayUrl: 'http://x.sslip.io' }));
  assert.throws(() => validateProfile({ relayUrl: `${RELAY}/path` }));
  assert.throws(() => validateProfile({ relayDmPlatformId: 'slack:C0CHANNEL1' }));
});

test('중계 응답 검사: 모양이 틀리면 쓰지 않음', () => {
  assert.equal(validatePairResponse(goodResp, RELAY).dmChannelId, 'D0RELAY001');
  assert.throws(() => validatePairResponse({ ...goodResp, apiUrl: 'https://evil.example/api/' }, RELAY), /apiUrl/);
  assert.throws(() => validatePairResponse({ ...goodResp, botToken: 'xoxb-1\nSLACK_BOT_TOKEN=evil' }, RELAY), /botToken/);
  assert.throws(() => validatePairResponse({ ...goodResp, appToken: 'xoxb-naru-x' }, RELAY), /appToken/);
  assert.throws(() => validatePairResponse({ ...goodResp, dmChannelId: 'C0CHANNEL1' }, RELAY), /dmChannelId/);
  assert.throws(() => validatePairResponse({ ok: false }, RELAY));
});

test('relay.env 내용: 인스턴스 relay 네 줄', () => {
  const t = relayEnvText(validatePairResponse(goodResp, RELAY), 'home-mac', new Date('2026-11-24T02:00:00Z'));
  const lines = t.split('\n').filter((l) => l && !l.startsWith('#'));
  assert.deepEqual(lines.map((l) => l.split('=')[0]), ['SLACK_INSTANCES', 'SLACK_API_URL_RELAY', 'SLACK_BOT_TOKEN_RELAY', 'SLACK_APP_TOKEN_RELAY']);
  assert.ok(lines.includes('SLACK_INSTANCES=relay'));
  assert.ok(lines.includes(`SLACK_API_URL_RELAY=${RELAY}/api/`));
});

const mgs: NclMgRow[] = [
  { id: 'mg-base', channel_type: 'slack', platform_id: 'slack:D0CGZL9TWLS', instance: 'slack', unknown_sender_policy: 'strict' },
  { id: 'mg-denied', channel_type: 'slack', platform_id: 'slack:D0CHU78BFGQ', instance: 'slack', unknown_sender_policy: 'decline_notify', denied_at: '2026-11-17' },
  { id: 'mg-relay', channel_type: 'slack', platform_id: 'slack:D0RELAY001', instance: RELAY_INSTANCE, unknown_sender_policy: 'decline_notify' },
  { id: 'mg-cli', channel_type: 'cli', platform_id: 'local', instance: 'cli', unknown_sender_policy: 'strict' },
];
const AG = 'ag-1794444144687-abcdef';
const baseWiring: NclWiringRow = { id: 'w1', messaging_group_id: 'mg-base', agent_group_id: AG, engage_mode: 'pattern', engage_pattern: '.', sender_scope: 'known', session_mode: 'shared', threads: null };

test('setup DM 후보: 공용 봇 DM은 빼고 기본 앱 DM만 (DM이 2개로 멈추지 않게)', () => {
  assert.deepEqual(dmCandidates(mgs).map((m) => m.id), ['mg-base']);
  assert.deepEqual(dmCandidates([{ id: 'old', channel_type: 'slack', platform_id: 'slack:D0OLDROW01' }]).map((m) => m.id), ['old'], 'instance 칸이 없던 행은 기본 앱');
});

test('공용 봇 DM 찾기·연결 명령: 기본 DM 연결과 같은 설정 + known', () => {
  assert.equal(findRelayMg(mgs, 'slack:D0RELAY001')?.id, 'mg-relay');
  assert.equal(findRelayMg(mgs, undefined)?.id, 'mg-relay', '하나뿐이면 그것');
  assert.equal(findRelayMg(mgs.filter((m) => m.instance !== RELAY_INSTANCE), undefined), undefined);
  assert.equal(baseDmWiring(mgs, [baseWiring], AG)?.id, 'w1');
  const cmd = wiringCommand('/u/nanoclaw/bin/ncl', 'mg-relay', AG, baseWiring);
  assert.equal(cmd, `/u/nanoclaw/bin/ncl wirings create --messaging-group-id mg-relay --agent-group-id ${AG} --sender-scope known --engage-mode pattern --engage-pattern '.' --session-mode shared`);
  assert.match(wiringCommand('ncl', 'mg-relay', AG, { ...baseWiring, session_mode: 'per-thread', threads: 1 }), /--session-mode per-thread --threads true$/);
  assert.equal(wiringCommand('ncl', 'mg-relay', AG, undefined), `ncl wirings create --messaging-group-id mg-relay --agent-group-id ${AG} --sender-scope known`);
});

test('공용 봇 DM 판정: strict 아님·연결 없음 → 명령 안내, 다 되면 ok', () => {
  const relayMg = mgs[2]!;
  const c1 = judgeRelayMg(relayMg, [baseWiring], AG, 'ncl', baseWiring);
  assert.equal(c1[0]!.level, 'fail');
  assert.equal(c1[0]!.hint, 'ncl messaging-groups update --id mg-relay --unknown-sender-policy strict');
  assert.equal(c1[1]!.level, 'fail');
  assert.match(c1[1]!.hint!, /^ncl wirings create --messaging-group-id mg-relay/);
  const wired: NclWiringRow = { id: 'w2', messaging_group_id: 'mg-relay', agent_group_id: AG, sender_scope: 'known', session_mode: 'shared' };
  const c2 = judgeRelayMg({ ...relayMg, unknown_sender_policy: 'strict' }, [baseWiring, wired], AG, 'ncl', baseWiring);
  assert.deepEqual(c2.map((c) => c.level), ['ok', 'ok']);
  const c3 = judgeRelayMg({ ...relayMg, unknown_sender_policy: 'strict' }, [{ ...wired, sender_scope: 'all' }], AG, 'ncl', baseWiring);
  assert.equal(c3[1]!.hint, 'ncl wirings update --id w2 --sender-scope known');
  assert.equal(judgeRelayMg(undefined, [], AG, 'ncl', undefined)[0]!.level, 'warn');
});

function runNaru(args: string[], home: string): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join(REPO, 'scripts/naru.ts'), ...args], { cwd: REPO, env: { ...process.env, HOME: home } }, (err, stdout, stderr) => {
      resolve({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr });
    });
  });
}

test('relay pair: 중계에 코드 보내기 → relay.env(600)에만 토큰, 화면엔 안 나옴, profile 채움', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-relay-home-'));
  let got: { code?: string; pcName?: string } = {};
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      got = JSON.parse(body) as typeof got;
      res.writeHead(got.code === 'ABCD-EFGH' ? 200 : 400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(got.code === 'ABCD-EFGH' ? { ...goodResp, apiUrl: `${base}/api/` } : { ok: false, error: 'invalid_code' }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const bad = await runNaru(['relay', 'pair', 'WXYZ-WXYZ', '--url', base, '--name', 'home-mac'], home);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /코드가 틀렸거나 지났습니다/);

    const r = await runNaru(['relay', 'pair', 'ABCD-EFGH', '--url', base, '--name', 'home-mac'], home);
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(got, { code: 'ABCD-EFGH', pcName: 'home-mac' });
    assert.ok(!r.stdout.includes(goodResp.botToken) && !r.stdout.includes(goodResp.appToken), '토큰을 출력하지 않음');
    assert.match(r.stdout, /\{ echo; cat .*relay\.env; \} >> .*nanoclaw\/\.env && rm .*relay\.env/);
    const envFile = path.join(home, '.naru/relay.env');
    assert.equal((await stat(envFile)).mode & 0o777, 0o600);
    const env = await readFile(envFile, 'utf8');
    assert.ok(env.includes(`SLACK_BOT_TOKEN_RELAY=${goodResp.botToken}`));
    assert.ok(env.includes(`SLACK_API_URL_RELAY=${base}/api/`));
    const prof = JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8')) as Record<string, string>;
    assert.deepEqual(prof, { relayUrl: base, relayDmPlatformId: 'slack:D0RELAY001', relayUserId: 'U0CG6C8LUD7' });
    assert.equal(prof.name, undefined, 'name 을 넣지 않음 (집 맥이 새 PC로 보이면 안 됨)');
  } finally {
    server.close();
  }
});

test('relay unpair: 순서만 보여 주고 아무것도 바꾸지 않음', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-relay-home-'));
  const r = await runNaru(['relay', 'unpair'], home);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /`연결 해제`/);
  assert.match(r.stdout, /\*_RELAY 줄 지우기/);
});
