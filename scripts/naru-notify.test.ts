// node --test scripts/naru-notify.test.ts — 알림 받을 봇 notifyVia (로드맵 3단계 R3-5)
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { REPO_VALUES, applyProfile, renderWorkflow, toRelayNotifySlack, validateProfile } from './naru/profile.ts';
import { PATCH_MARKER, judgeNotifyVia, notifyRouteFor } from './naru/relay.ts';
import { countCredential, credentialHint, nextProfile, planLines, setNotifyVia } from './naru/notify-via.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

const REPO = path.resolve(import.meta.dirname, '..');
const NOTIFY = path.join(REPO, 'n8n/workflows/notify-slack.json');
const shared = { notifyVia: 'shared', relayUrl: 'https://34-1-2-3.sslip.io', relayDmPlatformId: 'slack:D0RELAY001', relayDestination: 'slack-mg-relay1' };

test('profile: notifyVia·relayDestination·relayUserId 형식', () => {
  assert.deepEqual(validateProfile({ notifyVia: 'shared', relayDestination: 'slack-mg-1', relayUserId: 'U0ABCDEF1' }), { notifyVia: 'shared', relayDestination: 'slack-mg-1', relayUserId: 'U0ABCDEF1' });
  assert.throws(() => validateProfile({ notifyVia: 'both' }));
  assert.throws(() => validateProfile({ relayUserId: 'slack:U0ABCDEF1' }));
});

test('applyProfile: shared 면 보낼 곳(destination)이 공용 봇 DM, personal 이면 그대로', () => {
  const base = { nanoclawDir: '~/nanoclaw', groupDir: '~/nanoclaw/groups/naru', agentGroupId: 'ag-123456', destination: 'slack-mg-17944' };
  assert.equal(applyProfile(base, validateProfile(shared)).destination, 'slack-mg-relay1');
  assert.equal(applyProfile(base, validateProfile({ ...shared, notifyVia: 'personal' })).destination, 'slack-mg-17944');
  assert.equal(applyProfile(base, validateProfile({ notifyVia: 'shared' })).destination, 'slack-mg-17944', 'relayDestination 없으면 바꾸지 않음');
  assert.equal(applyProfile(base, validateProfile({ ...shared, destination: 'slack-mg-9' })).destination, 'slack-mg-relay1');
});

test('notify-slack: shared 면 Slack 노드 → 중계 HTTP Request, 다른 것은 그대로', async () => {
  const text = await readFile(NOTIFY, 'utf8');
  const orig = JSON.parse(text);
  assert.equal(renderWorkflow(text, {}).text, text, 'profile 없으면 그대로');
  assert.equal(renderWorkflow(text, validateProfile({ ...shared, notifyVia: 'personal' })).text, text);
  const r = renderWorkflow(text, validateProfile(shared));
  const wf = JSON.parse(r.text);
  const send = wf.nodes.find((n: any) => n.name === 'Send to Naru DM');
  assert.equal(send.type, 'n8n-nodes-base.httpRequest');
  assert.equal(send.parameters.url, 'https://34-1-2-3.sslip.io/api/chat.postMessage');
  assert.equal(send.parameters.genericAuthType, 'httpBearerAuth');
  assert.deepEqual(send.credentials, { httpBearerAuth: { id: 'naruRelayBot0001', name: 'naru-relay-bot' } });
  assert.match(send.parameters.jsonBody, /channel: 'D0RELAY001', text: \$json\.text/);
  assert.ok(!wf.nodes.some((n: any) => JSON.stringify(n.credentials ?? {}).includes('naru-slack-bot')), '개인봇 토큰 자격 증명을 쓰지 않음');
  assert.match(wf.nodes.find((n: any) => n.type === 'n8n-nodes-base.stickyNote').parameters.content, /공용 봇\(shared\)/);
  assert.deepEqual(wf.connections, orig.connections, '연결은 그대로 (노드 이름이 같음)');
  assert.equal(send.id, orig.nodes.find((n: any) => n.name === 'Send to Naru DM').id);
  assert.equal(wf.id, orig.id);
  const done = wf.nodes.find((n: any) => n.name === 'Done').parameters.jsCode as string;
  // Done 코드: ok 가 아니면 오류
  const runDone = (json: unknown) => new Function('$input', done)({ all: () => [{ json }] });
  assert.deepEqual(runDone({ ok: true, ts: '1' }), [{ json: { ok: true }, pairedItem: { item: 0 } }]);
  assert.throws(() => runDone({ ok: false, error: 'naru_relay_channel_not_allowed' }), /naru_relay_channel_not_allowed/);
  assert.equal(toRelayNotifySlack(r.text, validateProfile(shared)), r.text, '두 번 바꿔도 같음');
  // 다른 워크플로는 건드리지 않음
  const other = await readFile(path.join(REPO, 'n8n/workflows/meeting-reminders.json'), 'utf8');
  assert.equal(toRelayNotifySlack(other, validateProfile(shared)), other);
  assert.throws(() => toRelayNotifySlack(text, validateProfile({ notifyVia: 'shared' })), /relay pair/);
});

test('충돌 알림 경로 파일·판정', () => {
  const p = validateProfile({ ...shared, relayUserId: 'U0SHARED1' });
  assert.deepEqual(notifyRouteFor(p), { via: 'shared', instance: 'slack-relay', platformId: 'slack:D0RELAY001', senderId: 'U0SHARED1' });
  assert.equal(notifyRouteFor(validateProfile(shared)).senderId, undefined, 'relayUserId·slackOwnerId 둘 다 없으면 naru-exec 설정 값');
  assert.equal(notifyRouteFor(validateProfile({ ...shared, slackOwnerId: 'U0OWNER01' })).senderId, 'U0OWNER01');
  const route = JSON.stringify(notifyRouteFor(p));
  assert.equal(judgeNotifyVia({}, undefined).level, 'ok');
  assert.equal(judgeNotifyVia({}, route).level, 'warn', 'personal 인데 경로 파일이 남음');
  assert.equal(judgeNotifyVia(p, route).level, 'ok');
  assert.equal(judgeNotifyVia(p, undefined).level, 'fail');
  assert.equal(judgeNotifyVia(p, '{').level, 'fail');
  assert.equal(judgeNotifyVia({ ...p, relayDmPlatformId: 'slack:D0OTHER001' }, route).level, 'fail');
  assert.equal(judgeNotifyVia({ ...p, relayDestination: undefined }, route).level, 'fail');
});

test('자격 증명 세기·안내·계획·profile 바꾸기', () => {
  assert.equal(countCredential([{ name: 'naru-relay-bot', type: 'httpBearerAuth' }, { name: 'naru-relay-bot', type: 'slackApi' }]), 1);
  assert.equal(countCredential('x'), 0);
  const h = credentialHint('/h/nanoclaw/.env');
  assert.match(h, /pbcopy/);
  assert.ok(!/cat .*\.env/.test(h), '토큰을 화면에 띄우는 명령을 안내하지 않음');
  assert.deepEqual(nextProfile({ ...shared, name: 'x' } as any, 'personal'), { relayUrl: shared.relayUrl, relayDmPlatformId: shared.relayDmPlatformId, name: 'x' });
  assert.deepEqual(nextProfile({}, 'shared', 'slack-mg-1'), { notifyVia: 'shared', relayDestination: 'slack-mg-1' });
  assert.match(planLines('shared', validateProfile(shared), 'slack-mg-relay1', 'slack-mg-17944').join('\n'), /slack-mg-17944 → slack-mg-relay1/);
  assert.match(planLines('personal', {}, undefined, 'slack-mg-17944').join('\n'), /지움/);
});

test('relay notify shared → personal: 세 곳을 함께 바꾸고 되돌림 (가짜 ncl·docker)', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-notify-home-'));
  const oldHome = process.env.HOME;
  process.env.HOME = home;
  const server = http.createServer((_q, res) => { res.writeHead(200, { 'Content-Type': 'application/json' }); res.end('{"ok":true,"slack":true}'); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const relayUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await mkdir(path.join(home, 'nanoclaw/bin'), { recursive: true });
    await mkdir(path.join(home, 'nanoclaw/src/channels'), { recursive: true });
    await writeFile(path.join(home, 'nanoclaw/bin/ncl'), '');
    await writeFile(path.join(home, 'nanoclaw/src/channels/slack.ts'), `x\n    ${PATCH_MARKER},\n`);
    await mkdir(path.join(home, '.naru'), { recursive: true });
    await writeFile(path.join(home, '.naru/profile.json'), JSON.stringify({ relayUrl, relayDmPlatformId: 'slack:D0RELAY001', relayUserId: 'U0CG6C8LUD7' }));
    const group = JSON.parse(await readFile(path.join(REPO, 'config/briefing.json'), 'utf8')).agentGroupId as string;
    const ok = (data: unknown) => ({ code: 0, stdout: JSON.stringify({ ok: true, data }), stderr: '' });
    let creds: unknown[] = [];
    const imported: string[] = [];
    const calls: string[] = [];
    const run = async (cmd: string, args: string[]) => {
      calls.push(`${path.basename(cmd)} ${args.slice(0, 3).join(' ')}`);
      if (cmd.endsWith('ncl')) {
        if (args[0] === 'messaging-groups') return ok([
          { id: 'mg-base', channel_type: 'slack', instance: 'slack', platform_id: REPO_VALUES.slackDmPlatformId, unknown_sender_policy: 'strict' },
          { id: 'mg-relay', channel_type: 'slack', instance: 'slack-relay', platform_id: 'slack:D0RELAY001', unknown_sender_policy: 'strict' },
        ]);
        if (args[0] === 'wirings') return ok([
          { id: 'w1', messaging_group_id: 'mg-base', agent_group_id: group, sender_scope: 'known', session_mode: 'shared' },
          { id: 'w2', messaging_group_id: 'mg-relay', agent_group_id: group, sender_scope: 'known', session_mode: 'shared' },
        ]);
        if (args[0] === 'destinations') return ok([{ agent_group_id: group, local_name: 'slack-mg-relay1', target_type: 'channel', target_id: 'mg-relay' }]);
        return ok({});
      }
      if (cmd === 'docker' && args[0] === 'exec' && args.includes('cat')) return { code: 0, stdout: JSON.stringify(creds), stderr: '' };
      if (cmd === 'docker' && args[0] === 'cp') imported.push(await readFile(path.join(args[1]!, 'notify-slack.json'), 'utf8'));
      return { code: 0, stdout: '', stderr: '' };
    };
    const quiet = () => {};

    // 자격 증명이 없으면 아무것도 바꾸지 않고 멈춤
    await assert.rejects(setNotifyVia(REPO, 'shared', { yes: true, snapshot: false, skipWait: true, print: quiet }, run), /naru-relay-bot/);
    assert.equal(imported.length, 0);

    creds = [{ name: 'naru-relay-bot', type: 'httpBearerAuth' }];
    const r = await setNotifyVia(REPO, 'shared', { yes: true, snapshot: false, skipWait: true, print: quiet }, run);
    assert.ok(r.done.some((d) => /relayDestination=slack-mg-relay1/.test(d)), r.done.join('\n'));
    const prof = JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8'));
    assert.equal(prof.notifyVia, 'shared');
    assert.equal(prof.relayDestination, 'slack-mg-relay1');
    const routeFile = path.join(home, '.naru/notify-route.json');
    assert.equal((await stat(routeFile)).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(await readFile(routeFile, 'utf8')), { via: 'shared', instance: 'slack-relay', platformId: 'slack:D0RELAY001', senderId: 'U0CG6C8LUD7' });
    assert.equal(JSON.parse(imported[0]!).nodes.find((n: any) => n.name === 'Send to Naru DM').type, 'n8n-nodes-base.httpRequest');
    assert.ok(calls.some((c) => c.startsWith('docker compose restart')));
    assert.ok(calls.some((c) => c === 'ncl groups restart --id'));
    assert.ok(calls.some((c) => /briefing\.ts sync/.test(c)), '지시문 sync');

    const back = await setNotifyVia(REPO, 'personal', { yes: true, snapshot: false, skipWait: true, print: quiet }, run);
    assert.ok(back.done.length > 0);
    const prof2 = JSON.parse(await readFile(path.join(home, '.naru/profile.json'), 'utf8'));
    assert.equal(prof2.notifyVia, undefined);
    assert.equal(prof2.relayDestination, undefined);
    assert.equal(prof2.relayUrl, relayUrl, '공용 봇 연결은 그대로');
    await assert.rejects(stat(routeFile));
    assert.equal(JSON.parse(imported[1]!).nodes.find((n: any) => n.name === 'Send to Naru DM').type, 'n8n-nodes-base.slack');
  } finally {
    server.close();
    process.env.HOME = oldHome;
  }
});
