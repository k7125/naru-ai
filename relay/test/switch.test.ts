// 시험: VM 워크스페이스 바꾸기 스크립트(deploy/switch.sh) — systemd·curl 은 가짜로 (R3-7)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

const SCRIPT = path.resolve(import.meta.dirname, '../deploy/switch.sh');
const BOT = 'xoxb-1111-2222-realbottoken';
const APP = 'xapp-fake-for-test-only';

function setup() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'relay-switch-'));
  const etc = path.join(root, 'etc');
  const data = path.join(root, 'data');
  const bin = path.join(root, 'bin');
  const state = path.join(root, 'state');
  for (const d of [etc, data, bin]) mkdirSync(d, { recursive: true });
  const stub = (name: string, body: string) => { writeFileSync(path.join(bin, name), `#!/usr/bin/env bash\n${body}\n`); chmodSync(path.join(bin, name), 0o755); };
  // 가짜 systemctl: start 때 active.env 의 토큰이 "bad" 면 Slack 에 못 붙은 것으로
  stub('systemctl', `echo "systemctl $*" >> "${state}.log"
case "$1" in
  start) if grep -q 'xoxb-bad' "${etc}/active.env" 2>/dev/null; then echo down > "${state}"; else echo "up $(basename "$(readlink "${etc}/active.env")" .env)" > "${state}"; fi ;;
  stop) echo stopped > "${state}" ;;
  is-active) if grep -q '^up' "${state}" 2>/dev/null; then echo active; exit 0; else echo inactive; exit 3; fi ;;
esac`);
  stub('journalctl', `n=$(awk '{print $2}' "${state}" 2>/dev/null); [ -n "$n" ] && echo '{"t":"x","kind":"start","team":"T_'"$n"'","bot":"U0BOT","paired":0}'; exit 0`);
  stub('curl', `grep -q '^up' "${state}" 2>/dev/null && echo '{"ok":true,"slack":true}' && exit 0; exit 22`);
  stub('install', `d=""; while [ $# -gt 0 ]; do case "$1" in -d) shift;; -m|-o|-g) shift 2;; *) d="$1"; shift;; esac; done; mkdir -p "$d"`);
  stub('chown', 'exit 0');
  const run = (...args: string[]) => {
    const r = spawnSync('bash', [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, NARU_RELAY_TEST: '1', NARU_RELAY_ETC: etc, NARU_RELAY_DATA: data, NARU_RELAY_NODE: process.execPath, NARU_RELAY_HEALTHZ: 'http://x/healthz', NARU_RELAY_SLEEP: '0', NARU_RELAY_WAIT: '3' } });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };
  return { root, etc, data, run };
}

test('init: 지금 토큰·연결 기록을 묶음으로 옮기고 relay.env 에는 공통 값만', () => {
  const t = setup();
  writeFileSync(path.join(t.etc, 'relay.env'), 'SLACK_BOT_TOKEN=\nSLACK_APP_TOKEN=\nRELAY_PUBLIC_URL=https://1-2-3-4.sslip.io\nRELAY_DATA_DIR=/var/lib/naru-relay\n');
  assert.notEqual(t.run('init', 'naru-dev').code, 0, '토큰이 없으면 거부');
  writeFileSync(path.join(t.etc, 'relay.env'), `SLACK_BOT_TOKEN=${BOT}\nSLACK_APP_TOKEN=${APP}\nSLACK_TEAM_ID=\nRELAY_PUBLIC_URL=https://1-2-3-4.sslip.io\nRELAY_PORT=8791\nRELAY_DATA_DIR=/var/lib/naru-relay\n`);
  writeFileSync(path.join(t.data, 'users.json'), JSON.stringify({ version: 1, users: { U1: {}, U2: {} } }));
  assert.equal(t.run('init', 'Bad Name').code !== 0, true);
  const r = t.run('init', 'naru-dev');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /연결된 PC 2/);
  assert.ok(!r.out.includes(BOT) && !r.out.includes(APP), '토큰 출력 안 함');
  const ws = readFileSync(path.join(t.etc, 'workspaces/naru-dev.env'), 'utf8');
  assert.match(ws, new RegExp(`SLACK_BOT_TOKEN=${BOT}`));
  assert.match(ws, /RELAY_DATA_DIR=.*workspaces\/naru-dev$/m);
  assert.equal(lstatSync(path.join(t.etc, 'workspaces/naru-dev.env')).mode & 0o777, 0o600);
  const base = readFileSync(path.join(t.etc, 'relay.env'), 'utf8');
  assert.ok(!/SLACK_|RELAY_DATA_DIR/.test(base), base);
  assert.match(base, /RELAY_PUBLIC_URL=/);
  assert.equal(readlinkSync(path.join(t.etc, 'active.env')), 'workspaces/naru-dev.env');
  assert.ok(existsSync(path.join(t.data, 'workspaces/naru-dev/users.json')));
  assert.ok(!existsSync(path.join(t.data, 'users.json')));
  assert.notEqual(t.run('init', 'other').code, 0, '두 번은 안 됨');
});

test('add → use: 토큰 없으면 거부, 있으면 바꿈, 못 붙으면 되돌림, status 는 토큰을 안 보여 줌', () => {
  const t = setup();
  writeFileSync(path.join(t.etc, 'relay.env'), `SLACK_BOT_TOKEN=${BOT}\nSLACK_APP_TOKEN=${APP}\nRELAY_PUBLIC_URL=https://1-2-3-4.sslip.io\nRELAY_DATA_DIR=/var/lib/naru-relay\n`);
  assert.equal(t.run('init', 'naru-dev').code, 0);
  let r = t.run('add', 'corp');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /sudoedit .*workspaces\/corp\.env/);
  assert.notEqual(t.run('add', 'corp').code, 0, '이미 있음');
  r = t.run('use', 'corp');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /비었거나/);
  assert.equal(readlinkSync(path.join(t.etc, 'active.env')), 'workspaces/naru-dev.env', '그대로');

  const corp = path.join(t.etc, 'workspaces/corp.env');
  writeFileSync(corp, readFileSync(corp, 'utf8').replace('SLACK_BOT_TOKEN=', 'SLACK_BOT_TOKEN=xoxb-9999-corp').replace('SLACK_APP_TOKEN=', 'SLACK_APP_TOKEN=xapp-1-A9-corp'));
  r = t.run('use', 'corp');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /'naru-dev' → 'corp'/);
  assert.match(r.out, /T_corp/);
  assert.equal(readlinkSync(path.join(t.etc, 'active.env')), 'workspaces/corp.env');
  assert.match(t.run('use', 'corp').out, /이미 'corp'/);

  r = t.run('status');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /\* corp/);
  assert.match(r.out, / {2}naru-dev/);
  assert.ok(!r.out.includes(BOT) && !r.out.includes('xoxb-9999-corp'), '토큰 출력 안 함');

  // 못 붙는 토큰 → 되돌림
  writeFileSync(path.join(t.etc, 'workspaces/naru-dev.env'), readFileSync(path.join(t.etc, 'workspaces/naru-dev.env'), 'utf8').replace(BOT, 'xoxb-bad-1'));
  r = t.run('use', 'naru-dev');
  assert.notEqual(r.code, 0);
  assert.match(r.out, /되돌/);
  assert.equal(readlinkSync(path.join(t.etc, 'active.env')), 'workspaces/corp.env');
});
