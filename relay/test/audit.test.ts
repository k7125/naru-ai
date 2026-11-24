// 통합 시험: PC 쪽 점검(scripts/naru/relay-audit.ts)이 진짜 중계에서 기대대로 나오는지 (R3-6)
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { auditRelay, auditSummary, relayTokensFromEnv } from '../../scripts/naru/relay-audit.ts';
import type { RelayConfig } from '../src/config.ts';
import { createRelay, type Relay } from '../src/server.ts';
import { APP, BOT, freePort, messageEnvelope, startFakeSlack, waitFor, type FakeSlack } from './fake-slack.ts';

const A = { user: 'UAAAAA1', dm: 'DAAAAA1' };
let slack: FakeSlack;
let relay: Relay;
let base: string;

before(async () => {
  slack = await startFakeSlack();
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  const config: RelayConfig = { botToken: BOT, appToken: APP, publicUrl: base, port, dataDir: mkdtempSync(path.join(os.tmpdir(), 'relay-audit-')), slackApiUrl: slack.apiUrl };
  relay = createRelay(config, { log: () => {}, fetchImpl: slack.fetchImpl, pcPingIntervalMs: 200 });
  await relay.listen();
  await relay.start();
  await waitFor(() => relay.socket.connected, 3000, 'slack socket');
});

after(async () => {
  await relay.stop();
  await slack.close();
});

async function pair(): Promise<{ botToken: string; appToken: string }> {
  const n = slack.posted(A.dm).length;
  slack.emit(messageEnvelope(A.user, A.dm, '연결'));
  const t = await slack.waitPosted(A.dm, n + 1);
  const code = /`([A-Z2-9]{4}-[A-Z2-9]{4})`/.exec(t.at(-1)!)![1];
  const res = await fetch(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, pcName: 'audit-pc' }) });
  return (await res.json()) as { botToken: string; appToken: string };
}

test('.env 에서 공용 봇 토큰 두 줄만 (뒤의 것)', () => {
  const t = relayTokensFromEnv('SLACK_BOT_TOKEN=xoxb-real\nSLACK_BOT_TOKEN_RELAY=xoxb-naru-old\n# c\nSLACK_BOT_TOKEN_RELAY="xoxb-naru-new"\nSLACK_APP_TOKEN_RELAY=xapp-naru-a\n');
  assert.deepEqual(t, { bot: 'xoxb-naru-new', app: 'xapp-naru-a' });
  assert.deepEqual(relayTokensFromEnv(''), {});
});

test('연결된 PC: 막혀야 하는 요청이 전부 막히고 Slack 까지 가지 않음', async () => {
  const tok = await pair();
  const before = slack.calls.length;
  const checks = await auditRelay(base, { bot: tok.botToken, app: tok.appToken }, { ownDm: A.dm });
  const fails = checks.filter((c) => c.level !== 'ok' && c.level !== 'info');
  assert.deepEqual(fails, [], auditSummary(checks));
  assert.ok(checks.some((c) => c.label === 'PC 토큰' && c.level === 'ok'));
  assert.ok(checks.length >= 20, `점검 ${checks.length}개`);
  const forwarded = slack.calls.slice(before).map((c) => c.method);
  assert.deepEqual(forwarded.filter((m) => m !== 'auth.test'), [], `Slack 에 간 것: ${forwarded.join(',')}`);
  const text = auditSummary(checks);
  assert.ok(!text.includes(tok.botToken) && !text.includes(tok.appToken), '토큰을 출력하지 않음');

  // 연결 해제 → 같은 토큰이 폐기됨
  relay.router.unpair(A.user);
  const after = await auditRelay(base, { bot: tok.botToken, app: tok.appToken }, { ownDm: A.dm });
  assert.ok(after.some((c) => c.label === 'PC 토큰' && /폐기됨/.test(c.detail)), auditSummary(after));
  assert.ok(after.some((c) => c.label === '폐기된 앱 토큰으로 소켓 주소' && c.level === 'ok'));
  assert.ok(!after.some((c) => c.level === 'fail'), auditSummary(after));
});

test('토큰이 없으면 기본 점검만', async () => {
  const checks = await auditRelay(base, {});
  assert.ok(checks.some((c) => c.label === 'PC 토큰' && c.level === 'info'));
  assert.ok(!checks.some((c) => c.level === 'fail'), auditSummary(checks));
});
