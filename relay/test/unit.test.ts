// 단위 시험: 설정, 저장소, 연결 코드, 허용 목록, 파일 주소 바꾸기, 명령 인식
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { ConfigError, loadConfig } from '../src/config.ts';
import { FileProxy } from '../src/files.ts';
import { FailLimiter, NoticeThrottle, Pairing } from '../src/pairing.ts';
import { commandOf } from '../src/router.ts';
import { Store } from '../src/store.ts';
import { CODE_ALPHABET, hashToken, newPairCode, normalizeCode } from '../src/tokens.ts';
import { checkPolicy } from '../src/web-api.ts';

const baseEnv = {
  SLACK_BOT_TOKEN: 'xoxb-1-abc',
  SLACK_APP_TOKEN: 'xapp-1-abc',
  RELAY_PUBLIC_URL: 'https://34-1-2-3.sslip.io',
  RELAY_DATA_DIR: '/var/lib/naru-relay',
};

test('config: 정상 값', () => {
  const c = loadConfig(baseEnv);
  assert.equal(c.publicUrl, 'https://34-1-2-3.sslip.io');
  assert.equal(c.port, 8791);
  assert.equal(c.slackApiUrl, 'https://slack.com/api/');
});

test('config: 잘못된 값은 거부', () => {
  assert.throws(() => loadConfig({ ...baseEnv, SLACK_BOT_TOKEN: 'xapp-1' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, RELAY_PUBLIC_URL: 'http://34-1-2-3.sslip.io' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, RELAY_PUBLIC_URL: 'https://x.sslip.io/path' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, RELAY_DATA_DIR: 'data' }), ConfigError);
  assert.throws(() => loadConfig({ ...baseEnv, SLACK_TEAM_ID: 'bad' }), ConfigError);
  assert.equal(loadConfig({ ...baseEnv, RELAY_PUBLIC_URL: 'http://127.0.0.1:9000' }).publicUrl, 'http://127.0.0.1:9000');
});

test('store: 연결·찾기·재연결·해제, 파일엔 토큰 원문이 없고 권한 600', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'relay-store-'));
  const s = Store.open(dir);
  const a = s.pair('UAAAAA1', 'DAAAAA1', 'home-mac');
  assert.ok(a.botToken.startsWith('xoxb-naru-'));
  assert.ok(a.appToken.startsWith('xapp-naru-'));
  assert.equal(s.byBotToken(a.botToken)?.userId, 'UAAAAA1');
  assert.equal(s.byAppToken(a.appToken)?.userId, 'UAAAAA1');
  assert.equal(s.byBotToken(a.appToken), undefined, '앱 토큰으로 봇 자리 안 됨');
  assert.equal(s.byChannel('DAAAAA1')?.pcName, 'home-mac');
  const raw = readFileSync(s.file, 'utf8');
  assert.ok(!raw.includes(a.botToken) && !raw.includes(a.appToken));
  assert.ok(raw.includes(hashToken(a.botToken)));
  assert.equal(statSync(s.file).mode & 0o777, 0o600);

  const b = s.pair('UAAAAA1', 'DAAAAA1', 'company-mac');
  assert.equal(s.byBotToken(a.botToken), undefined, '이전 토큰 폐기');
  assert.equal(s.byBotToken(b.botToken)?.pcName, 'company-mac');

  const reopened = Store.open(dir);
  assert.equal(reopened.byBotToken(b.botToken)?.userId, 'UAAAAA1');
  assert.ok(reopened.unpair('UAAAAA1'));
  assert.equal(reopened.byBotToken(b.botToken), undefined);
  assert.equal(Store.open(dir).count(), 0);
});

test('store: 형식이 틀린 값은 거부', () => {
  const s = Store.open(mkdtempSync(path.join(os.tmpdir(), 'relay-store-')));
  assert.throws(() => s.pair('bad', 'DAAAAA1', 'pc'));
  assert.throws(() => s.pair('UAAAAA1', 'CAAAAA1', 'pc'));
  assert.throws(() => s.pair('UAAAAA1', 'DAAAAA1', 'pc name; rm'));
});

test('연결 코드: 형식, 한 번만, 10분, 사용자마다 하나', () => {
  let now = 0;
  const p = new Pairing(() => now);
  const code = p.issue('UAAAAA1', 'DAAAAA1');
  assert.match(code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  for (const ch of normalizeCode(code)) assert.ok(CODE_ALPHABET.includes(ch));
  assert.deepEqual(p.consume(code.toLowerCase().replace('-', ' ')), { userId: 'UAAAAA1', dmChannelId: 'DAAAAA1' });
  assert.equal(p.consume(code), undefined, '두 번째는 안 됨');

  const c2 = p.issue('UAAAAA1', 'DAAAAA1');
  const c3 = p.issue('UAAAAA1', 'DAAAAA1');
  assert.equal(p.consume(c2), undefined, '새 코드를 받으면 이전 코드 무효');
  now += 10 * 60 * 1000 + 1;
  assert.equal(p.consume(c3), undefined, '10분 지나면 무효');
  assert.equal(newPairCode().length, 9);
});

test('실패 제한·안내 간격', () => {
  let now = 0;
  const f = new FailLimiter(3, 1000, () => now);
  f.fail('ip');
  f.fail('ip');
  assert.equal(f.blocked('ip'), false);
  f.fail('ip');
  assert.equal(f.blocked('ip'), true);
  now += 1001;
  assert.equal(f.blocked('ip'), false);

  const n = new NoticeThrottle(1000, () => now);
  assert.equal(n.allow('u'), true);
  assert.equal(n.allow('u'), false);
  now += 1000;
  assert.equal(n.allow('u'), true);
  n.reset('u');
  assert.equal(n.allow('u'), true);
});

test('허용 목록: 그 사람 DM만', () => {
  const user = { userId: 'UAAAAA1', dmChannelId: 'DAAAAA1', pcName: 'pc', botTokenHash: '', appTokenHash: '', pairedAt: '' };
  const bot = 'UBOT00001';
  assert.equal(checkPolicy('auth.test', {}, user, bot), null);
  assert.equal(checkPolicy('chat.postMessage', { channel: 'DAAAAA1' }, user, bot), null);
  assert.equal(checkPolicy('chat.postMessage', { channel: 'UAAAAA1' }, user, bot), null);
  assert.equal(checkPolicy('chat.postMessage', { channel: 'DBBBBB2' }, user, bot), 'naru_relay_channel_not_allowed');
  assert.equal(checkPolicy('chat.postMessage', { channel: 'C0GENERAL' }, user, bot), 'naru_relay_channel_not_allowed');
  assert.equal(checkPolicy('chat.postMessage', {}, user, bot), 'naru_relay_channel_not_allowed');
  assert.equal(checkPolicy('chat.update', { channel: 'UAAAAA1' }, user, bot), 'naru_relay_channel_not_allowed', '사용자 ID는 postMessage만');
  assert.equal(checkPolicy('assistant.threads.setStatus', { channel_id: 'DAAAAA1' }, user, bot), null);
  assert.equal(checkPolicy('files.completeUploadExternal', { channel_id: 'DAAAAA1' }, user, bot), null);
  assert.equal(checkPolicy('files.completeUploadExternal', { channel_id: 'DAAAAA1', channels: 'C0GENERAL' }, user, bot), 'naru_relay_channel_not_allowed');
  assert.equal(checkPolicy('conversations.open', { users: 'UAAAAA1' }, user, bot), null);
  assert.equal(checkPolicy('conversations.open', { users: 'UAAAAA1,UBBBBB2' }, user, bot), 'naru_relay_channel_not_allowed');
  assert.equal(checkPolicy('users.info', { user: 'UAAAAA1' }, user, bot), null);
  assert.equal(checkPolicy('users.info', { user: bot }, user, bot), null);
  assert.equal(checkPolicy('users.info', { user: 'UBBBBB2' }, user, bot), 'naru_relay_user_not_allowed');
  assert.equal(checkPolicy('files.getUploadURLExternal', { length: '1000', filename: 'a.png' }, user, bot), null);
  assert.equal(checkPolicy('files.getUploadURLExternal', { length: String(11 * 1024 * 1024) }, user, bot), 'naru_relay_file_too_large');
  for (const m of ['conversations.list', 'chat.scheduleMessage', 'chat.postEphemeral', 'views.open', 'pins.add', 'users.list', 'admin.users.list', 'apps.uninstall']) {
    assert.equal(checkPolicy(m, { channel: 'DAAAAA1' }, user, bot), 'naru_relay_method_not_allowed', m);
  }
});

test('파일 주소: Slack 파일만 바꾸고, 그 사람만, 업로드는 한 번', () => {
  const fp = new FileProxy('https://relay.example');
  const out = fp.rewriteDownloads({
    files: [{ url_private: 'https://files.slack.com/files-pri/T-F/a.png', url_private_download: 'https://evil.example/x', permalink: 'https://x.slack.com/files/1' }],
  }, 'UAAAAA1');
  const f = out.files[0]!;
  assert.match(f.url_private, /^https:\/\/relay\.example\/files\/[A-Za-z0-9_-]{20,}$/);
  assert.equal(f.url_private_download, 'https://evil.example/x', '다른 호스트는 그대로(중계가 가져오지 않음)');
  const id = f.url_private.split('/').pop()!;
  assert.ok(fp.download(id, 'UAAAAA1'));
  assert.equal(fp.download(id, 'UBBBBB2'), undefined);

  const up = fp.addUpload('https://files.slack.com/upload/v1/x', 'UAAAAA1', 100).split('/').pop()!;
  assert.equal(fp.takeUpload(up, 'UBBBBB2'), undefined);
  assert.ok(fp.takeUpload(up, 'UAAAAA1'));
  assert.equal(fp.takeUpload(up, 'UAAAAA1'), undefined);
});

test('명령 인식', () => {
  assert.equal(commandOf('연결'), 'pair');
  assert.equal(commandOf('  연결 '), 'pair');
  assert.equal(commandOf('연결 해제'), 'unpair');
  assert.equal(commandOf('연결해제'), 'unpair');
  assert.equal(commandOf('연결해줘'), undefined);
  assert.equal(commandOf('회사 연결 확인'), undefined);
  assert.equal(commandOf(undefined), undefined);
});
