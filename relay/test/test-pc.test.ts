// 통합 시험: 시험용 PC(scripts/naru/relay-test-pc.ts)가 진짜 중계에 붙어 두 사람 라우팅·꺼짐 안내를 보여 주는지 (R3-4)
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { TEST_PC_REPLY, pairTestPc, runTestPc, shouldReply } from '../../scripts/naru/relay-test-pc.ts';
import type { RelayConfig } from '../src/config.ts';
import { createRelay, type Relay } from '../src/server.ts';
import { APP, BOT, freePort, messageEnvelope, startFakeSlack, waitFor, type FakeSlack } from './fake-slack.ts';

const ME = { user: 'UME0001', dm: 'DME0001' };
const COLLEAGUE = { user: 'UCOL001', dm: 'DCOL001' };
let slack: FakeSlack;
let relay: Relay;
let base: string;

before(async () => {
  slack = await startFakeSlack();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const config: RelayConfig = { botToken: BOT, appToken: APP, publicUrl: base, port, dataDir: mkdtempSync(path.join(os.tmpdir(), 'relay-testpc-')), slackApiUrl: slack.apiUrl };
  relay = createRelay(config, { log: () => {}, fetchImpl: slack.fetchImpl, pcPingIntervalMs: 200 });
  await relay.listen();
  await relay.start();
  await waitFor(() => relay.socket.connected, 3000, 'slack socket');
});

after(async () => {
  await relay.stop();
  await slack.close();
});

async function code(who: { user: string; dm: string }): Promise<string> {
  const n = slack.posted(who.dm).length;
  slack.emit(messageEnvelope(who.user, who.dm, '연결'));
  const t = await slack.waitPosted(who.dm, n + 1);
  return /`([A-Z2-9]{4}-[A-Z2-9]{4})`/.exec(t.at(-1)!)![1]!;
}

test('대답할 메시지 고르기: 그 사람·그 DM·사람 메시지만', () => {
  const pair = { userId: 'U1', dmChannelId: 'D1' };
  const env = (event: Record<string, unknown>) => ({ type: 'events_api', envelope_id: 'e', payload: { event: { type: 'message', ...event } } });
  assert.equal(shouldReply(env({ user: 'U1', channel: 'D1' }), pair), true);
  assert.equal(shouldReply(env({ user: 'U1', channel: 'D1', bot_id: 'B1' }), pair), false);
  assert.equal(shouldReply(env({ user: 'U1', channel: 'D1', subtype: 'message_changed' }), pair), false);
  assert.equal(shouldReply(env({ user: 'U2', channel: 'D1' }), pair), false);
  assert.equal(shouldReply(env({ user: 'U1', channel: 'D2' }), pair), false);
  assert.equal(shouldReply({ type: 'interactive', envelope_id: 'e' } as never, pair), false);
});

test('두 사람: 각자 자기 PC로만, 시험 PC는 정해진 문구만, 끄면 꺼짐 안내', async () => {
  const logs: string[] = [];
  const log = (s: string) => logs.push(s);
  const mine = await runTestPc(base, await pairTestPc(base, await code(ME), 'my-pc'), 'my-pc', log);
  const theirs = await runTestPc(base, await pairTestPc(base, await code(COLLEAGUE), 'colleague-pc'), 'colleague-pc', log);
  await waitFor(() => logs.filter((l) => l.startsWith('✅')).length === 2 || undefined, 3000, 'hello x2');

  const nMe = slack.posted(ME.dm).length;
  const nCol = slack.posted(COLLEAGUE.dm).length;
  slack.emit(messageEnvelope(COLLEAGUE.user, COLLEAGUE.dm, '비밀 내용 123'));
  const col = await slack.waitPosted(COLLEAGUE.dm, nCol + 1);
  assert.equal(col.at(-1), TEST_PC_REPLY('colleague-pc'));
  slack.emit(messageEnvelope(ME.user, ME.dm, '내 메시지'));
  const me = await slack.waitPosted(ME.dm, nMe + 1);
  assert.equal(me.at(-1), TEST_PC_REPLY('my-pc'));
  assert.equal(theirs.received, 1, '동료 PC는 동료 메시지만');
  assert.equal(mine.received, 1, '내 PC는 내 메시지만');
  assert.ok(!logs.join('\n').includes('비밀') && !logs.join('\n').includes('내 메시지'), '내용을 출력하지 않음');
  assert.ok(!slack.posted(COLLEAGUE.dm).some((t) => t.includes('비밀')), '내용을 되풀이하지 않음');

  // 동료 시험 PC를 끄면 → 동료에게 꺼짐 안내, 나는 그대로
  theirs.close();
  await theirs.done;
  await waitFor(() => !relay.hub.isConnected(COLLEAGUE.user) || undefined, 3000, 'offline');
  const before = slack.posted(COLLEAGUE.dm).length;
  slack.emit(messageEnvelope(COLLEAGUE.user, COLLEAGUE.dm, '안녕'));
  const off = await slack.waitPosted(COLLEAGUE.dm, before + 1);
  assert.match(off.at(-1)!, /colleague-pc/);
  assert.notEqual(off.at(-1), TEST_PC_REPLY('colleague-pc'));
  mine.close();
  await mine.done;
});

test('틀린 코드는 알기 쉬운 오류', async () => {
  await assert.rejects(pairTestPc(base, 'ZZZZ-ZZZZ', 'x'), /새 코드/);
});
