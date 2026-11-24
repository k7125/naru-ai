// 통합 시험: 가짜 Slack ↔ 중계 ↔ "PC" 둘 (나노클로 Slack 어댑터가 쓰는 @slack/socket-mode·@slack/web-api 그대로)
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { SocketModeClient } from '@slack/socket-mode';
import { LogLevel, WebClient } from '@slack/web-api';
import WebSocket from 'ws';
import type { RelayConfig } from '../src/config.ts';
import { createRelay, type Relay } from '../src/server.ts';
import { APP, BOT, TEAM, actionEnvelope, freePort, messageEnvelope, startFakeSlack, waitFor, type FakeSlack } from './fake-slack.ts';

const A = { user: 'UAAAAA1', dm: 'DAAAAA1' };
const B = { user: 'UBBBBB2', dm: 'DBBBBB2' };
const C = { user: 'UCCCCC3', dm: 'DCCCCC3' };

interface Pc {
  sm: SocketModeClient;
  web: WebClient;
  events: { type: string; body: Record<string, unknown> }[];
  botToken: string;
  appToken: string;
}

let slack: FakeSlack;
let relay: Relay;
let base: string;
let logs: Record<string, unknown>[] = [];
const pcs: Pc[] = [];

async function pair(who: { user: string; dm: string }, pcName: string): Promise<{ botToken: string; appToken: string; apiUrl: string }> {
  const before = slack.posted(who.dm).length;
  slack.emit(messageEnvelope(who.user, who.dm, '연결'));
  const texts = await slack.waitPosted(who.dm, before + 1);
  const code = /`([A-Z2-9]{4}-[A-Z2-9]{4})`/.exec(texts.at(-1)!)?.[1];
  assert.ok(code, '연결 코드 문구');
  const res = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, pcName }) });
  assert.equal(res.status, 200);
  const j = (await res.json()) as { ok: boolean; botToken: string; appToken: string; apiUrl: string; userId: string; dmChannelId: string; teamId: string };
  assert.equal(j.userId, who.user);
  assert.equal(j.dmChannelId, who.dm);
  assert.equal(j.teamId, TEAM);
  await slack.waitPosted(who.dm, before + 2); // "연결됐어요"
  return j;
}

async function startPc(tokens: { botToken: string; appToken: string; apiUrl: string }): Promise<Pc> {
  const events: Pc['events'] = [];
  const sm = new SocketModeClient({ appToken: tokens.appToken, logLevel: LogLevel.ERROR, clientOptions: { slackApiUrl: tokens.apiUrl } });
  sm.on('slack_event', async ({ ack, type, body }: { ack: () => Promise<void>; type: string; body: Record<string, unknown> }) => {
    await ack();
    events.push({ type, body });
  });
  sm.on('error', () => {});
  await sm.start();
  const web = new WebClient(tokens.botToken, { slackApiUrl: tokens.apiUrl, logLevel: LogLevel.ERROR, retryConfig: { retries: 0 } });
  const pc = { sm, web, events, botToken: tokens.botToken, appToken: tokens.appToken };
  pcs.push(pc);
  return pc;
}

function eventText(e: { body: Record<string, unknown> }): unknown {
  return (e.body.event as Record<string, unknown> | undefined)?.text;
}

let pcA: Pc;
let pcB: Pc;

before(async () => {
  slack = await startFakeSlack();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const config: RelayConfig = {
    botToken: BOT,
    appToken: APP,
    publicUrl: base,
    port,
    dataDir: mkdtempSync(path.join(os.tmpdir(), 'relay-it-')),
    slackApiUrl: slack.apiUrl,
  };
  relay = createRelay(config, { log: (e) => logs.push(e), fetchImpl: slack.fetchImpl, pcPingIntervalMs: 200 });
  await relay.listen();
  await relay.start();
  await waitFor(() => relay.socket.connected, 3000, 'slack socket');
});

after(async () => {
  for (const pc of pcs) await pc.sm.disconnect().catch(() => {});
  await relay.stop();
  await slack.close();
});

test('시작: auth.test 후 Slack 소켓 연결, healthz', async () => {
  const r = (await (await fetch(`${base}/healthz`)).json()) as { ok: boolean; slack: boolean };
  assert.deepEqual(r, { ok: true, slack: true });
  assert.ok(slack.calls.some((c) => c.method === 'auth.test' && c.token === BOT));
  assert.ok(slack.calls.some((c) => c.method === 'apps.connections.open' && c.token === APP));
});

test('등록 안 한 사람: 설치 안내는 1시간에 한 번, PC로 안 감', async () => {
  slack.emit(messageEnvelope(C.user, C.dm, '안녕'));
  const t = await slack.waitPosted(C.dm, 1);
  assert.match(t[0]!, /연결된 PC 나루가 없어요/);
  slack.emit(messageEnvelope(C.user, C.dm, '안녕 2'));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(slack.posted(C.dm).length, 1);
});

test('두 사람 연결 → 사람마다 자기 PC로만 전달 (Slack에는 바로 ack)', async () => {
  pcA = await startPc(await pair(A, 'home-mac'));
  pcB = await startPc(await pair(B, 'company-mac'));
  assert.equal(relay.hub.connectedCount(), 2);

  const env = messageEnvelope(A.user, A.dm, '오늘 일정 알려줘');
  slack.emit(env);
  await waitFor(() => pcA.events.find((e) => eventText(e) === '오늘 일정 알려줘'), 3000, 'A가 받음');
  await waitFor(() => slack.acks.includes(String(env.envelope_id)), 3000, 'Slack ack');
  slack.emit(messageEnvelope(B.user, B.dm, '회사 일정'));
  await waitFor(() => pcB.events.find((e) => eventText(e) === '회사 일정'), 3000, 'B가 받음');
  await new Promise((r) => setTimeout(r, 100));
  assert.ok(!pcA.events.some((e) => eventText(e) === '회사 일정'), 'A에게 B 메시지가 가면 안 됨');
  assert.ok(!pcB.events.some((e) => eventText(e) === '오늘 일정 알려줘'), 'B에게 A 메시지가 가면 안 됨');
  assert.equal(pcA.events[0]!.type, 'events_api');
});

test('PC 대답: 자기 DM은 진짜 Bot Token으로 Slack에, 남의 DM·채널은 거부', async () => {
  const r = await pcA.web.chat.postMessage({ channel: A.dm, text: '오늘 일정은 3개예요' });
  assert.equal(r.ok, true);
  const call = slack.calls.findLast((c) => c.method === 'chat.postMessage' && c.params.text === '오늘 일정은 3개예요');
  assert.ok(call);
  assert.equal(call.token, BOT, 'Slack에는 진짜 토큰');
  assert.equal(call.params.token, undefined, '본문에 PC 토큰이 남지 않음');

  await assert.rejects(pcA.web.chat.postMessage({ channel: B.dm, text: 'x' }), /naru_relay_channel_not_allowed/);
  await assert.rejects(pcA.web.chat.postMessage({ channel: 'C0GENERAL', text: 'x' }), /naru_relay_channel_not_allowed/);
  await assert.rejects(pcA.web.conversations.list(), /naru_relay_method_not_allowed/);
  await assert.rejects(pcA.web.users.info({ user: B.user }), /naru_relay_user_not_allowed/);
  assert.ok(!slack.calls.some((c) => c.params.channel === B.dm && c.params.text === 'x'), '거부된 것은 Slack에 안 감');

  const auth = await pcA.web.auth.test();
  assert.equal(auth.user_id, 'UBOT00001');
  const open = await pcA.web.conversations.open({ users: A.user });
  assert.equal(open.ok, true);
});

test('토큰: 앱 토큰은 API에 못 쓰고, 가짜 토큰은 invalid_auth', async () => {
  const wrong = new WebClient(pcA.appToken, { slackApiUrl: `${base}/api/`, logLevel: LogLevel.ERROR, retryConfig: { retries: 0 } });
  await assert.rejects(wrong.chat.postMessage({ channel: A.dm, text: 'x' }), /invalid_auth/);
  const fake = new WebClient('xoxb-naru-nottherealone', { slackApiUrl: `${base}/api/`, logLevel: LogLevel.ERROR, retryConfig: { retries: 0 } });
  await assert.rejects(fake.auth.test(), /invalid_auth/);
  // 틀린 ticket, 한 번 쓴 ticket은 WebSocket 연결 거부
  const tryWs = (url: string) => new Promise<string>((resolve) => {
    const ws = new WebSocket(url);
    ws.on('open', () => { ws.on('close', () => resolve('open')); ws.close(); });
    ws.on('unexpected-response', (_req, res) => resolve(String(res.statusCode)));
    ws.on('error', () => resolve('error'));
  });
  assert.equal(await tryWs(`${base.replace('http', 'ws')}/socket?ticket=guess`), '401');
  const opened = await new WebClient(pcA.appToken, { slackApiUrl: `${base}/api/`, logLevel: LogLevel.ERROR, retryConfig: { retries: 0 } }).apps.connections.open();
  const once = String(opened.url);
  assert.equal(await tryWs(once), 'open');
  assert.equal(await tryWs(once), '401', 'ticket은 한 번만');
  // 위에서 연 연결이 A의 기존 연결을 대신했으므로 A PC가 다시 붙을 때까지 기다린다
  await waitFor(() => relay.hub.isConnected(A.user), 15000, 'A 다시 연결');
});

test('파일: 차트 올리기(업로드 주소를 중계로) → 그 DM에 공유, 올라온 파일은 중계로 내려받기', async () => {
  const r = (await pcA.web.files.uploadV2({ channel_id: A.dm, file: Buffer.from('PNG-chart-bytes'), filename: 'chart.png' })) as { ok: boolean; files: { files?: { url_private?: string }[] }[] };
  assert.equal(r.ok, true);
  const up = slack.uploads.at(-1)!;
  assert.equal(up.token, BOT, '업로드도 진짜 토큰');
  assert.ok(up.body.includes(Buffer.from('PNG-chart-bytes')), '파일 바이트가 그대로');
  const complete = slack.calls.findLast((c) => c.method === 'files.completeUploadExternal')!;
  assert.equal(complete.params.channel_id, A.dm);
  const url = r.files[0]?.files?.[0]?.url_private;
  assert.ok(url && url.startsWith(`${base}/files/`), `파일 주소가 중계로 바뀜: ${url}`);

  const dl = await fetch(url, { headers: { Authorization: `Bearer ${pcA.botToken}` } });
  assert.equal(dl.status, 200);
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), slack.fileBytes);
  const other = await fetch(url, { headers: { Authorization: `Bearer ${pcB.botToken}` } });
  assert.equal(other.status, 404, '다른 사람은 못 받음');

  await assert.rejects(pcA.web.files.uploadV2({ channel_id: B.dm, file: Buffer.from('x'), filename: 'x.png' }), /naru_relay_channel_not_allowed/);
});

test('사용자가 올린 파일 이벤트: 주소가 중계로 바뀌어 전달', async () => {
  slack.emit(messageEnvelope(A.user, A.dm, '이 사진 봐줘', {
    subtype: 'file_share',
    files: [{ id: 'F0FILE002', url_private: 'https://files.slack.com/files-pri/T0TEST01-F0FILE002/menu.png', url_private_download: 'https://files.slack.com/files-pri/T0TEST01-F0FILE002/download/menu.png' }],
  }));
  const e = await waitFor(() => pcA.events.find((x) => eventText(x) === '이 사진 봐줘'), 3000, '파일 이벤트');
  const f = ((e.body.event as Record<string, unknown>).files as { url_private: string; url_private_download: string }[])[0]!;
  assert.ok(f.url_private.startsWith(`${base}/files/`));
  assert.ok(f.url_private_download.startsWith(`${base}/files/`));
  assert.ok(!JSON.stringify(e.body).includes('files.slack.com'), 'Slack 파일 주소가 남지 않음');
});

test('버튼 클릭: 그 사람 PC로, response_url 지움', async () => {
  slack.emit(actionEnvelope(B.user, B.dm, 'move_yes'));
  const e = await waitFor(() => pcB.events.find((x) => x.type === 'interactive'), 3000, '버튼');
  assert.equal(e.body.response_url, undefined);
  assert.equal((e.body.user as { id: string }).id, B.user);
  assert.ok(!pcA.events.some((x) => x.type === 'interactive'));
  // 남의 DM에서 온 것처럼 꾸민 클릭은 버림
  slack.emit(actionEnvelope(A.user, B.dm, 'spoof'));
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(!pcA.events.some((x) => (x.body.actions as { action_id: string }[] | undefined)?.[0]?.action_id === 'spoof'));
});

test('다른 워크스페이스·채널 이벤트는 버림', async () => {
  slack.emit(messageEnvelope(A.user, A.dm, '다른 팀', {}, 'T0OTHER99'));
  slack.emit(messageEnvelope(A.user, 'C0GENERAL', '채널 글'));
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(!pcA.events.some((e) => ['다른 팀', '채널 글'].includes(String(eventText(e)))));
});

test('PC가 꺼짐: 꺼짐 안내(1시간에 한 번), 메시지는 쌓지 않음 → 다시 켜면 다시 받음', async () => {
  await pcB.sm.disconnect();
  await waitFor(() => !relay.hub.isConnected(B.user), 3000, 'B 끊김');
  const n = slack.posted(B.dm).length;
  slack.emit(messageEnvelope(B.user, B.dm, '켜져 있어?'));
  const t = await slack.waitPosted(B.dm, n + 1);
  assert.match(t.at(-1)!, /company-mac.*꺼져 있거나/);
  slack.emit(messageEnvelope(B.user, B.dm, '또 보냄'));
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(slack.posted(B.dm).length, n + 1, '안내는 한 번만');

  const again = await startPc({ botToken: pcB.botToken, appToken: pcB.appToken, apiUrl: `${base}/api/` });
  slack.emit(messageEnvelope(B.user, B.dm, '다시 켰어'));
  await waitFor(() => again.events.find((e) => eventText(e) === '다시 켰어'), 3000, '다시 받음');
  assert.ok(!again.events.some((e) => eventText(e) === '켜져 있어?'), '꺼져 있던 동안의 메시지는 없음');
});

test('연결 코드: 틀리면 400, PC 이름 형식 검사, 10번 틀리면 429', async () => {
  const bad = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.9' }, body: JSON.stringify({ code: 'AAAA-AAAA', pcName: 'pc' }) });
  assert.equal(bad.status, 400);
  const name = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: 'AAAA-AAAA', pcName: 'bad name!' }) });
  assert.equal(((await name.json()) as { error: string }).error, 'invalid_pc_name');
  for (let i = 0; i < 9; i++) {
    await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.9' }, body: JSON.stringify({ code: 'AAAA-AAAA', pcName: 'pc' }) });
  }
  const blocked = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '10.0.0.9' }, body: JSON.stringify({ code: 'AAAA-AAAA', pcName: 'pc' }) });
  assert.equal(blocked.status, 429);
});

test('`연결 해제`: 토큰 폐기·연결 끊김, 이후 그 사람은 설치 안내', async () => {
  const n = slack.posted(A.dm).length;
  slack.emit(messageEnvelope(A.user, A.dm, '연결 해제'));
  const t = await slack.waitPosted(A.dm, n + 1);
  assert.match(t.at(-1)!, /연결을 해제했어요/);
  await waitFor(() => !relay.hub.isConnected(A.user), 3000, 'A 끊김');
  await assert.rejects(pcA.web.chat.postMessage({ channel: A.dm, text: 'x' }), /invalid_auth/);
  assert.ok(!pcA.events.some((e) => eventText(e) === '연결 해제'), '명령은 PC로 안 감');
  slack.emit(messageEnvelope(A.user, A.dm, '아직 있어?'));
  const t2 = await slack.waitPosted(A.dm, n + 2);
  assert.match(t2.at(-1)!, /연결된 PC 나루가 없어요/);
});

test('Slack 소켓이 끊기면 중계가 다시 연결', async () => {
  const before = slack.calls.filter((c) => c.method === 'apps.connections.open' && c.token === APP).length;
  slack.emit({ type: 'disconnect', reason: 'refresh_requested' });
  await waitFor(() => slack.calls.filter((c) => c.method === 'apps.connections.open' && c.token === APP).length > before && relay.socket.connected && slack.socketCount() >= 1, 5000, '다시 연결');
  slack.emit(messageEnvelope(C.user, C.dm, '다시 연결 뒤'));
  await new Promise((r) => setTimeout(r, 150));
  assert.ok(logs.some((l) => l.kind === 'slack_socket' && l.state === 'reconnect'));
});

test('PC에서 해제(/unpair)와 로그에 메시지 내용 없음', async () => {
  const res = await fetch(`${base}/unpair`, { method: 'POST', headers: { Authorization: `Bearer ${pcB.botToken}` } });
  assert.equal(res.status, 200);
  assert.equal(relay.store.get(B.user), undefined);
  const all = JSON.stringify(logs);
  for (const secret of ['오늘 일정 알려줘', '오늘 일정은 3개예요', '회사 일정', 'PNG-chart-bytes', pcA.botToken, pcB.appToken, BOT, APP]) {
    assert.ok(!all.includes(secret), `로그에 남으면 안 됨: ${secret.slice(0, 12)}`);
  }
});
