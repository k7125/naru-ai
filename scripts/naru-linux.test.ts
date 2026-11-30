// node --test scripts/naru-linux.test.ts — 리눅스·WSL2 분기 (로드맵 2-B S-4)
// 맥 분기는 다른 시험 파일들이 NARU_PLATFORM=darwin 으로 그대로 본다. 여기서는 리눅스 분기와, 맥에서 부르는 명령이 예전과 같은지만 본다.
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { clipboardCmd, hostOs, installHint, requireHost } from './naru/platform.ts';
import {
  SYSTEMD_UNIT, buildSystemdUnit, execService, execServiceLoaded, execServiceRestart, linuxPaths, nodeFromUnit, parseSystemctlShow, paths, systemdQuote,
} from './naru/service.ts';
import {
  type Runner, findNanoclawService, findNanoclawUnit, judgeN8nToExec, judgeSystemd, nanoclawRestartHint, restartNanoclawService,
} from './naru/doctor.ts';
import { judgeDockerFlavor, judgeRepoLocation, judgeSystemdHost, judgeWslNetworking } from './naru/preflight.ts';
import { CONTAINER_CA_PATH, applyCa, caAgentExists, caDropInFile, caEnvdFile, caGaps, caState, removeCa, renderDropIn, renderEnvd, renderOverride } from './naru/corp-ca.ts';
import { buildPlan, describe as describeAction, execute } from './naru/uninstall.ts';

process.env.NARU_PLATFORM = 'linux';
console.log = () => {};

const recorder = (answer: (cmd: string, args: string[]) => { code?: number; stdout?: string; stderr?: string } = () => ({})) => {
  const calls: string[] = [];
  const run: Runner = async (cmd, args) => {
    calls.push([cmd, ...args].join(' '));
    const a = answer(cmd, args);
    return { code: a.code ?? 0, stdout: a.stdout ?? '', stderr: a.stderr ?? '' };
  };
  return { run, calls };
};

// ---------- platform ----------

test('hostOs: /proc/version 에 microsoft 가 있으면 WSL', () => {
  assert.equal(hostOs('linux', 'Linux version 6.6.36.6-microsoft-standard-WSL2 (gcc ...)'), 'wsl');
  assert.equal(hostOs('linux', 'Linux version 6.8.0-49-generic (buildd@lcy02)'), 'linux');
  assert.equal(hostOs('darwin'), 'macos');
  assert.equal(hostOs('win32'), 'other');
});

test('requireHost: macOS·Linux 만, Windows 는 WSL2 안내', () => {
  assert.equal(requireHost('darwin'), 'darwin');
  assert.equal(requireHost('linux'), 'linux');
  assert.throws(() => requireHost('win32'), /WSL2/);
  assert.throws(() => requireHost('freebsd'), /macOS 또는 Linux/);
});

test('clipboardCmd·installHint: 맥은 예전 그대로(pbcopy·brew)', () => {
  assert.equal(clipboardCmd('macos'), 'pbcopy');
  assert.equal(clipboardCmd('wsl'), 'clip.exe');
  assert.equal(clipboardCmd('linux'), 'xclip -selection clipboard');
  assert.equal(installHint('gitleaks', 'macos'), 'brew install gitleaks');
  assert.equal(installHint('jq', 'wsl'), 'sudo apt install -y jq');
});

// ---------- naru-exec systemd 유닛 ----------

const spec = {
  label: SYSTEMD_UNIT,
  node: '/home/me/.nvm/versions/node/v22.23.5/bin/node',
  repoRoot: '/home/me/naru-ai',
  pathEnv: '/home/me/.nvm/versions/node/v22.23.5/bin:/usr/bin:/bin',
  logDir: '/home/me/.local/state/naru-ai',
};

test('buildSystemdUnit: 맥 plist 와 같은 명령·재시작 30초·로그 파일, 비밀값 자리 없음', () => {
  const u = buildSystemdUnit(spec);
  assert.match(u, /^ExecStart="\/home\/me\/\.nvm\/versions\/node\/v22\.23\.5\/bin\/node" "--env-file=\/home\/me\/naru-ai\/naru-exec\/\.env" "\/home\/me\/naru-ai\/naru-exec\/src\/server\.ts"$/m);
  assert.match(u, /^WorkingDirectory="\/home\/me\/naru-ai\/naru-exec"$/m);
  assert.match(u, /^Restart=always$/m);
  assert.match(u, /^RestartSec=30$/m);
  assert.match(u, /^StandardOutput=append:\/home\/me\/\.local\/state\/naru-ai\/naru-exec\.log$/m);
  assert.match(u, /^StandardError=append:\/home\/me\/\.local\/state\/naru-ai\/naru-exec\.err\.log$/m);
  assert.match(u, /^Environment="NVM_BIN=\/home\/me\/\.nvm\/versions\/node\/v22\.23\.5\/bin"$/m);
  assert.match(u, /^WantedBy=default\.target$/m);
  assert.doesNotMatch(u, /TOKEN/);
  assert.equal(nodeFromUnit(u), spec.node);
});

test('systemdQuote·nodeFromUnit: 공백·따옴표·% 가 있어도 되돌아옴', () => {
  assert.equal(systemdQuote('a b"c\\d%e'), '"a b\\"c\\\\d%%e"');
  const odd = '/home/me/my "node" 100%/node';
  assert.equal(nodeFromUnit(buildSystemdUnit({ ...spec, node: odd })), odd);
});

test('parseSystemctlShow: 없는 유닛은 code 0 이어도 loaded=false', () => {
  assert.deepEqual(parseSystemctlShow('LoadState=not-found\nActiveState=inactive\nSubState=dead\nMainPID=0\nNRestarts=0\n'), {
    loaded: false, active: 'inactive', sub: 'dead', pid: undefined, restarts: undefined, result: undefined, exitStatus: undefined,
  });
  const st = parseSystemctlShow('LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=4321\nNRestarts=2\nResult=success\nExecMainStatus=0\n');
  assert.equal(st.loaded, true);
  assert.equal(st.pid, 4321);
  assert.equal(st.restarts, 2);
});

test('linuxPaths: ~/.config/systemd/user, 로그는 XDG_STATE_HOME 또는 ~/.local/state', () => {
  assert.deepEqual(linuxPaths('/home/me', {}), { unit: `/home/me/.config/systemd/user/${SYSTEMD_UNIT}`, logDir: '/home/me/.local/state/naru-ai' });
  assert.equal(linuxPaths('/home/me', { XDG_STATE_HOME: '/x/state' }).logDir, '/x/state/naru-ai');
  assert.equal(linuxPaths('/home/me', { XDG_STATE_HOME: 'relative' }).logDir, '/home/me/.local/state/naru-ai');
});

test('execService: 맥은 예전 paths() 값 그대로, 리눅스는 유닛', () => {
  const mac = execService('darwin', '/Users/me');
  const p = paths('/Users/me');
  assert.deepEqual(mac, { manager: 'launchd', file: p.plist, logDir: p.logDir, target: p.target });
  assert.equal(execService('linux', '/home/me').manager, 'systemd');
  assert.equal(execService('linux', '/home/me').target, SYSTEMD_UNIT);
});

test('execServiceLoaded·Restart: 맥은 launchctl print·kickstart -k 그대로, 리눅스는 systemctl --user', async () => {
  const m = recorder((cmd) => ({ code: cmd === 'launchctl' ? 0 : 1 }));
  assert.equal(await execServiceLoaded(m.run, 'darwin'), true);
  await execServiceRestart(m.run, 'darwin');
  assert.deepEqual(m.calls, [`launchctl print ${paths().target}`, `launchctl kickstart -k ${paths().target}`]);

  const l = recorder((cmd, args) => (args[1] === 'show' ? { stdout: 'LoadState=loaded\nActiveState=active\n' } : {}));
  assert.equal(await execServiceLoaded(l.run, 'linux'), true);
  await execServiceRestart(l.run, 'linux');
  assert.match(l.calls[0]!, new RegExp(`^systemctl --user show ${SYSTEMD_UNIT.replace('.', '\\.')} -p `));
  assert.equal(l.calls[1], `systemctl --user restart ${SYSTEMD_UNIT}`);
  const none = recorder(() => ({ stdout: 'LoadState=not-found\n' }));
  assert.equal(await execServiceLoaded(none.run, 'linux'), false);
});

// ---------- 나노클로 서비스 ----------

test('findNanoclawUnit: list-unit-files 에서 nanoclaw*.service', () => {
  assert.equal(findNanoclawUnit('nanoclaw-v2-ab12cd34.service enabled enabled\n'), 'nanoclaw-v2-ab12cd34.service');
  assert.equal(findNanoclawUnit('naru-ai-naru-exec.service enabled enabled\n'), undefined);
  assert.equal(findNanoclawUnit(''), undefined);
});

test('findNanoclawService·restartNanoclawService: 맥은 launchctl list·kickstart, 리눅스는 systemctl --user', async () => {
  const m = recorder(() => ({ stdout: '-\t0\tcom.apple.x\n123\t0\tcom.nanoclaw-v2-ab\n' }));
  assert.equal(await findNanoclawService(m.run, 'darwin'), 'com.nanoclaw-v2-ab');
  await restartNanoclawService(m.run, 'com.nanoclaw-v2-ab', { uid: '501' }, 'darwin');
  assert.deepEqual(m.calls, ['launchctl list', 'launchctl kickstart -k gui/501/com.nanoclaw-v2-ab']);

  const l = recorder(() => ({ stdout: 'nanoclaw-v2-ab.service enabled enabled\n' }));
  assert.equal(await findNanoclawService(l.run, 'linux'), 'nanoclaw-v2-ab.service');
  await restartNanoclawService(l.run, 'nanoclaw-v2-ab.service', {}, 'linux');
  assert.deepEqual(l.calls, ["systemctl --user list-unit-files --no-legend --plain nanoclaw*", 'systemctl --user restart nanoclaw-v2-ab.service']);
});

test('nanoclawRestartHint: 맥은 예전 안내 문구 그대로', () => {
  assert.equal(nanoclawRestartHint(undefined, 'darwin'), "launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk '/com\\.nanoclaw/{print $3; exit}')");
  assert.equal(nanoclawRestartHint('com.nanoclaw-v2-x', 'darwin'), 'launchctl kickstart -k gui/$(id -u)/com.nanoclaw-v2-x');
  assert.equal(nanoclawRestartHint('nanoclaw-v2-x.service', 'linux'), 'systemctl --user restart nanoclaw-v2-x.service');
  assert.match(nanoclawRestartHint(undefined, 'linux'), /^systemctl --user restart \$\(systemctl --user list-unit-files/);
});

test('judgeSystemd: 없음·멈춤·정상', () => {
  assert.equal(judgeSystemd('x', 'LoadState=not-found\n', 0, 'h').level, 'fail');
  const dead = judgeSystemd('x', 'LoadState=loaded\nActiveState=failed\nSubState=failed\nExecMainStatus=1\n', 0, 'h');
  assert.equal(dead.level, 'fail');
  assert.match(dead.detail, /failed\/failed, 마지막 종료 코드 1/);
  assert.deepEqual(judgeSystemd('x', 'LoadState=loaded\nActiveState=active\nSubState=running\nMainPID=99\n', 0, 'h'), { level: 'ok', label: 'x', detail: 'running (pid 99)' });
});

test('judgeN8nToExec: 401 이면 정상, 연결 실패는 이유와 함께', () => {
  assert.equal(judgeN8nToExec('STATUS 401\n', 0).level, 'ok');
  const f = judgeN8nToExec('ERR ECONNREFUSED\n', 3);
  assert.equal(f.level, 'fail');
  assert.match(f.detail, /ECONNREFUSED/);
  assert.match(judgeN8nToExec('STATUS 502\n', 0).detail, /HTTP 502/);
});

// ---------- preflight (리눅스·WSL2) ----------

test('preflight 판정: systemd·WSL 네트워크·Docker 종류·저장소 위치', () => {
  assert.equal(judgeSystemdHost('systemd\n', true, 'wsl').level, 'ok');
  const init = judgeSystemdHost('init\n', false, 'wsl');
  assert.equal(init.level, 'fail');
  assert.match(init.hint!, /wsl\.conf/);
  assert.equal(judgeSystemdHost('systemd', false, 'linux').level, 'fail');

  assert.equal(judgeWslNetworking('mirrored\n', 0).level, 'ok');
  assert.equal(judgeWslNetworking('nat\n', 0).level, 'warn');
  assert.equal(judgeWslNetworking('', 127).level, 'warn');

  assert.equal(judgeDockerFlavor('Docker Desktop', 'wsl').level, 'ok');
  assert.equal(judgeDockerFlavor('Ubuntu 24.04.1 LTS', 'wsl').level, 'warn');

  assert.equal(judgeRepoLocation('/home/me/naru-ai').level, 'ok');
  assert.equal(judgeRepoLocation('/mnt/c/Users/me/naru-ai').level, 'fail');
});

// ---------- 회사 인증서 (리눅스) ----------

test('corp-ca 리눅스: environment.d·세션·나노클로 drop-in·override 를 채우고, 다 되면 빈 목록, 걷기도 됨', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-ca-linux-'));
  const repo = await mkdtemp(path.join(os.tmpdir(), 'naru-ca-linux-repo-'));
  const pem = path.join(home, '.naru/corp-ca.pem');
  await mkdir(path.dirname(pem), { recursive: true });
  await writeFile(pem, '-----BEGIN CERTIFICATE-----\nx\n-----END CERTIFICATE-----\n');
  let sessionPem = '';
  let n8nUp = false;
  const { run, calls } = recorder((cmd, args) => {
    if (cmd === 'systemctl' && args[1] === 'list-unit-files') return { stdout: 'nanoclaw-v2-ab.service enabled enabled\n' };
    if (cmd === 'systemctl' && args[1] === 'show-environment') return { stdout: `PATH=/usr/bin\n${sessionPem ? `NODE_EXTRA_CA_CERTS=${sessionPem}\n` : ''}` };
    if (cmd === 'systemctl' && args[1] === 'set-environment') { sessionPem = args[2]!.split('=')[1]!; return {}; }
    if (cmd === 'docker' && args[0] === 'inspect') return n8nUp ? { stdout: `NODE_EXTRA_CA_CERTS=${CONTAINER_CA_PATH}\n` } : { stdout: 'TZ=Asia/Seoul\n' };
    if (cmd === 'docker' && args[0] === 'compose') { n8nUp = true; return {}; }
    return {};
  });
  const before = caGaps(await caState(run, repo, pem, home), pem);
  assert.equal(before.length, 5); // environment.d·세션·drop-in·override·n8n
  assert.ok(before.some((g) => g.includes('environment.d')));
  assert.ok(before.some((g) => g.includes('drop-in')));

  const done = await applyCa(run, repo, pem, home);
  assert.equal(done.length, 4);
  assert.equal(await readFile(caEnvdFile(home), 'utf8'), renderEnvd(pem));
  assert.equal(await readFile(caDropInFile('nanoclaw-v2-ab.service', home), 'utf8'), renderDropIn(pem));
  assert.equal(await readFile(path.join(repo, 'docker-compose.override.yml'), 'utf8'), renderOverride(pem));
  assert.ok(calls.includes(`systemctl --user set-environment NODE_EXTRA_CA_CERTS=${pem}`));
  assert.ok(calls.includes('systemctl --user restart nanoclaw-v2-ab.service'));
  assert.ok(!calls.some((c) => c.startsWith('launchctl') || c.includes('PlistBuddy')));
  assert.deepEqual(caGaps(await caState(run, repo, pem, home), pem), []);
  assert.equal(caAgentExists(home, 'linux'), true);

  const removed = await removeCa(run, repo, home);
  assert.equal(removed.length, 3);
  assert.equal(existsSync(caEnvdFile(home)), false);
  assert.equal(existsSync(caDropInFile('nanoclaw-v2-ab.service', home)), false);
  assert.ok(calls.includes('systemctl --user unset-environment NODE_EXTRA_CA_CERTS'));
});

test('renderDropIn: systemd 따옴표 (경로에 공백·% 가 있어도)', () => {
  assert.equal(renderDropIn('/home/a b/100%.pem').split('\n').at(-2), 'Environment="NODE_EXTRA_CA_CERTS=/home/a b/100%%.pem"');
});

// ---------- uninstall (리눅스) ----------

test('uninstall 리눅스: systemctl --user disable --now → 유닛 파일 지움 → daemon-reload', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'naru-uninst-linux-'));
  const unit = path.join(home, '.config/systemd/user', SYSTEMD_UNIT);
  await mkdir(path.dirname(unit), { recursive: true });
  await writeFile(unit, '[Unit]\n');
  const inv = {
    home, repoRoot: path.join(home, 'naru-ai'), profile: { name: 'win-pc' }, nanoclawDir: path.join(home, 'nanoclaw'),
    exec: { loaded: true, plist: unit, target: SYSTEMD_UNIT, manager: 'systemd' as const },
    n8n: { container: false, volumes: [] }, nanoclaw: {}, snapImages: [],
  };
  const plan = buildPlan(inv, { all: false });
  assert.match(describeAction(plan.actions[0]!), /systemctl --user disable --now.*유닛 파일/);
  const { run, calls } = recorder();
  const r = await execute(plan, inv, run, async () => 0, () => {});
  assert.equal(r.failed, 0);
  assert.deepEqual(calls, [`systemctl --user disable --now ${SYSTEMD_UNIT}`, 'systemctl --user daemon-reload']);
  assert.equal(existsSync(unit), false);
});
