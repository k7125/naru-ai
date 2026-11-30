// naru-exec 상시 서비스 (macOS LaunchAgent, Linux·WSL2 는 systemd 사용자 유닛) — 로드맵 2단계 R2-1·2-B S-4, docs/maintenance.md
//
// node scripts/naru.ts service install [--dry-run] [--port N]
// node scripts/naru.ts service status  [--port N]
// node scripts/naru.ts service restart [--port N]
// node scripts/naru.ts service uninstall
//
// - naru-exec/.env 는 열지 않는다 (있는지만 본다). 토큰은 naru-exec가 지금처럼 직접 읽는다.
// - 떠 있는지는 토큰 없이 POST 를 보내 401 이 오는지로 본다 (= 인증을 확인하는 naru-exec가 떠 있음).

import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { UsageError, hostOs, hostPlatform } from './platform.ts';

export const LABEL = 'com.naru-ai.naru-exec';
export const DEFAULT_PORT = 8790;
const MIN_NODE = [22, 18] as const;

export { UsageError };

export interface ServiceSpec {
  label: string;
  node: string; // node 절대 경로
  repoRoot: string; // naru-ai 저장소 절대 경로
  pathEnv: string; // plist 의 PATH
  logDir: string;
}

export function xmlEscape(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

/** node 폴더를 맨 앞에, 그다음 지금 셸의 PATH(절대 경로만, 중복 제거), 끝에 기본 경로 */
export function buildPathEnv(nodePath: string, currentPath: string | undefined, exists: (p: string) => boolean = isDir): string {
  const out: string[] = [];
  const add = (p: string) => {
    if (p && path.isAbsolute(p) && !p.includes(':') && !out.includes(p) && exists(p)) out.push(p);
  };
  add(path.dirname(nodePath));
  for (const p of (currentPath ?? '').split(':')) add(p);
  for (const p of ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin']) add(p);
  return out.join(':');
}

function isDir(p: string): boolean {
  try { return statSync(p).isDirectory(); } catch { return false; }
}

export function programArgs(spec: ServiceSpec): string[] {
  const dir = path.join(spec.repoRoot, 'naru-exec');
  // = npm start (node --env-file=.env src/server.ts). npm 을 거치지 않아 종료 신호가 바로 간다
  return [spec.node, `--env-file=${path.join(dir, '.env')}`, path.join(dir, 'src', 'server.ts')];
}

export function buildPlist(spec: ServiceSpec): string {
  const s = (v: string) => `<string>${xmlEscape(v)}</string>`;
  const env: Record<string, string> = { PATH: spec.pathEnv };
  if (spec.node.includes('/.nvm/')) env.NVM_BIN = path.dirname(spec.node);
  const envXml = Object.entries(env).map(([k, v]) => `\t\t<key>${xmlEscape(k)}</key>\n\t\t${s(v)}`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- naru-ai: scripts/naru.ts service install 이 만든 파일. 직접 고치지 말고 다시 install 한다 (docs/maintenance.md) -->
<plist version="1.0">
<dict>
\t<key>Label</key>
\t${s(spec.label)}
\t<key>ProgramArguments</key>
\t<array>
${programArgs(spec).map((a) => `\t\t${s(a)}`).join('\n')}
\t</array>
\t<key>WorkingDirectory</key>
\t${s(path.join(spec.repoRoot, 'naru-exec'))}
\t<key>EnvironmentVariables</key>
\t<dict>
${envXml}
\t</dict>
\t<key>RunAtLoad</key>
\t<true/>
\t<key>KeepAlive</key>
\t<true/>
\t<key>ThrottleInterval</key>
\t<integer>30</integer>
\t<key>ProcessType</key>
\t<string>Background</string>
\t<key>StandardOutPath</key>
\t${s(path.join(spec.logDir, 'naru-exec.log'))}
\t<key>StandardErrorPath</key>
\t${s(path.join(spec.logDir, 'naru-exec.err.log'))}
</dict>
</plist>
`;
}

/** plist 에서 ProgramArguments 첫 값(node 경로)을 꺼낸다 */
export function nodeFromPlist(xml: string): string | undefined {
  const m = xml.match(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/);
  return m ? m[1]!.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&') : undefined;
}

export interface LaunchdState { loaded: boolean; state?: string; pid?: number; lastExit?: string; runs?: number }

/** `launchctl print gui/<uid>/<label>` 출력에서 필요한 줄만 */
export function parseLaunchctlPrint(out: string): LaunchdState {
  const get = (re: RegExp) => out.match(re)?.[1]?.trim();
  const pid = get(/^\s*pid = (\d+)/m);
  const runs = get(/^\s*runs = (\d+)/m);
  return {
    loaded: true,
    state: get(/^\s*state = (.+)$/m),
    pid: pid ? Number(pid) : undefined,
    lastExit: get(/^\s*last exit code = (.+)$/m),
    runs: runs ? Number(runs) : undefined,
  };
}

export function nodeVersionOk(version: string): boolean {
  const m = version.replace(/^v/, '').match(/^(\d+)\.(\d+)/);
  if (!m) return false;
  const [maj, min] = [Number(m[1]), Number(m[2])];
  return maj > MIN_NODE[0] || (maj === MIN_NODE[0] && min >= MIN_NODE[1]);
}

export type Probe = { kind: 'auth_required' } | { kind: 'unexpected'; status: number } | { kind: 'down'; reason: string };

/** 토큰 없이 POST → naru-exec 면 401. 본문·헤더에 비밀값 없음 */
export function probe(port: number, timeoutMs = 3000): Promise<Probe> {
  return new Promise((resolve) => {
    const req = http.request(
      { host: '127.0.0.1', port, method: 'POST', path: '/actions/sync_repos', headers: { 'Content-Type': 'application/json', 'Content-Length': 2 }, timeout: timeoutMs },
      (res) => {
        res.resume();
        resolve(res.statusCode === 401 ? { kind: 'auth_required' } : { kind: 'unexpected', status: res.statusCode ?? 0 });
      },
    );
    req.on('timeout', () => { req.destroy(); resolve({ kind: 'down', reason: '시간 초과' }); });
    req.on('error', (e: NodeJS.ErrnoException) => resolve({ kind: 'down', reason: e.code === 'ECONNREFUSED' ? '연결 안 됨' : (e.code ?? e.message) }));
    req.end('{}');
  });
}

export function describeProbe(p: Probe): string {
  if (p.kind === 'auth_required') return '401 (정상: naru-exec가 떠서 토큰을 확인함)';
  if (p.kind === 'unexpected') return `${p.status} (naru-exec가 아닌 것이 이 포트를 쓰는 것 같음)`;
  return p.reason;
}

function run(cmd: string, args: string[], timeoutMs = 30_000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024 }, (err, stdout, stderr) => {
      const c = (err as { code?: unknown } | null)?.code;
      resolve({ code: err ? (typeof c === 'number' ? c : 1) : 0, stdout: String(stdout), stderr: String(stderr) });
    });
  });
}

export interface Paths { plist: string; logDir: string; domain: string; target: string }

export function paths(home = os.homedir(), uid = process.getuid?.() ?? 0): Paths {
  return {
    plist: path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`),
    logDir: path.join(home, 'Library', 'Logs', 'naru-ai'),
    domain: `gui/${uid}`,
    target: `gui/${uid}/${LABEL}`,
  };
}

async function launchdState(p: Paths): Promise<LaunchdState> {
  const r = await run('launchctl', ['print', p.target]);
  return r.code === 0 ? parseLaunchctlPrint(r.stdout) : { loaded: false };
}

async function waitUp(port: number, seconds: number): Promise<Probe> {
  let last: Probe = { kind: 'down', reason: '확인 전' };
  for (let i = 0; i < seconds; i++) {
    last = await probe(port, 1500);
    if (last.kind === 'auth_required') return last;
    await new Promise((r) => setTimeout(r, 1000));
  }
  return last;
}

function requireMac() {
  if (process.platform !== 'darwin') throw new UsageError('macOS에서만 동작합니다 (--dry-run 은 어디서나 됨)');
}

function line(label: string, value: string) { console.log(`${label.padEnd(10)} ${value}`); }

export async function install(repoRoot: string, opts: { dryRun: boolean; port: number }) {
  if (hostPlatform() === 'linux') return installLinux(repoRoot, opts);
  const p = paths();
  if (!nodeVersionOk(process.version)) throw new UsageError(`Node ${MIN_NODE.join('.')} 이상이 필요합니다 (지금 ${process.version})`);
  const spec: ServiceSpec = { label: LABEL, node: process.execPath, repoRoot, pathEnv: buildPathEnv(process.execPath, process.env.PATH), logDir: p.logDir };
  const xml = buildPlist(spec);
  if (opts.dryRun) {
    console.log(`# ${p.plist} 에 쓸 내용 (--dry-run: 아무것도 바꾸지 않음)\n`);
    console.log(xml);
    return;
  }
  requireMac();
  if (!existsSync(path.join(repoRoot, 'naru-exec', '.env'))) {
    throw new UsageError('naru-exec/.env 가 없습니다. naru-exec/README.md "실행"대로 먼저 만들어 주세요');
  }
  const before = await launchdState(p);
  if (!before.loaded) {
    const pr = await probe(opts.port);
    if (pr.kind !== 'down') {
      throw new UsageError(`포트 ${opts.port}에 이미 무언가 떠 있습니다: ${describeProbe(pr)}\n  터미널에서 돌던 npm start가 있으면 그 창에서 Ctrl+C로 끄고 다시 실행하세요`);
    }
  }
  await mkdir(p.logDir, { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(p.plist), { recursive: true });
  const tmp = `${p.plist}.tmp-${process.pid}`;
  await writeFile(tmp, xml, { mode: 0o644 });
  await rename(tmp, p.plist);
  line('plist', `작성: ${p.plist}`);
  if (before.loaded) {
    await run('launchctl', ['bootout', p.target]);
    line('launchd', '기존 등록을 내리고 다시 올림');
    await new Promise((r) => setTimeout(r, 1500));
  }
  const b = await run('launchctl', ['bootstrap', p.domain, p.plist]);
  if (b.code !== 0) throw new UsageError(`launchctl bootstrap 실패 (code ${b.code}): ${b.stderr.trim()}`);
  line('launchd', `bootstrap ${p.domain} 완료`);
  const up = await waitUp(opts.port, 10);
  line('응답', describeProbe(up));
  if (up.kind !== 'auth_required') {
    console.log(`\n뜨지 않았습니다. 오류 로그를 보세요: tail -n 20 ${path.join(p.logDir, 'naru-exec.err.log')}`);
    process.exitCode = 1;
  }
}

export async function status(opts: { port: number }) {
  if (hostPlatform() === 'linux') return statusLinux(opts);
  requireMac();
  const p = paths();
  const st = await launchdState(p);
  if (!st.loaded) line('launchd', '등록 안 됨');
  else line('launchd', `${st.state ?? '?'}${st.pid ? ` (pid ${st.pid})` : ''}${st.lastExit ? `, 마지막 종료 코드 ${st.lastExit}` : ''}${st.runs ? `, 실행 ${st.runs}번` : ''}`);
  if (existsSync(p.plist)) {
    const node = nodeFromPlist(await readFile(p.plist, 'utf8'));
    if (node) line('node', existsSync(node) ? node : `${node} — 없음! Node를 바꿨으면 service install 을 다시 하세요`);
  } else {
    line('plist', '없음');
  }
  const pr = await probe(opts.port);
  line('응답', `127.0.0.1:${opts.port} → ${describeProbe(pr)}`);
  line('로그', path.join(p.logDir, 'naru-exec.log'));
  if (st.loaded && pr.kind !== 'auth_required') process.exitCode = 1;
}

export async function restart(opts: { port: number }) {
  if (hostPlatform() === 'linux') return restartLinux(opts);
  requireMac();
  const p = paths();
  const st = await launchdState(p);
  if (!st.loaded) throw new UsageError('등록되어 있지 않습니다. service install 을 먼저 하세요');
  const r = await run('launchctl', ['kickstart', '-k', p.target]);
  if (r.code !== 0) throw new UsageError(`launchctl kickstart 실패 (code ${r.code}): ${r.stderr.trim()}`);
  line('launchd', 'kickstart -k 완료');
  const up = await waitUp(opts.port, 10);
  line('응답', describeProbe(up));
  if (up.kind !== 'auth_required') process.exitCode = 1;
}

export async function uninstall() {
  if (hostPlatform() === 'linux') return uninstallLinux();
  requireMac();
  const p = paths();
  const st = await launchdState(p);
  if (st.loaded) {
    const r = await run('launchctl', ['bootout', p.target]);
    line('launchd', r.code === 0 ? 'bootout 완료' : `bootout 실패 (code ${r.code}): ${r.stderr.trim()}`);
  } else {
    line('launchd', '등록 안 됨');
  }
  if (existsSync(p.plist)) { await unlink(p.plist); line('plist', `지움: ${p.plist}`); }
  line('로그', `남겨 둠: ${p.logDir}`);
  console.log('\n예전처럼 쓰려면: cd naru-exec && npm start');
}

// ---------- Linux·WSL2: systemd 사용자 유닛 (S-4, 실제 Windows PC 확인 전) ----------
//
// ~/.config/systemd/user/naru-ai-naru-exec.service, systemctl --user, 로그 ~/.local/state/naru-ai/
// 맥 plist 와 같은 명령(node --env-file=.env src/server.ts)·같은 재시작 간격(30초)·같은 로그 파일 이름.

export const SYSTEMD_UNIT = 'naru-ai-naru-exec.service';
const SHOW_PROPS = 'LoadState,ActiveState,SubState,MainPID,NRestarts,Result,ExecMainStatus';

export interface LinuxPaths { unit: string; logDir: string }

export function linuxPaths(home = os.homedir(), env: NodeJS.ProcessEnv = process.env): LinuxPaths {
  const state = env.XDG_STATE_HOME && path.isAbsolute(env.XDG_STATE_HOME) ? env.XDG_STATE_HOME : path.join(home, '.local', 'state');
  return { unit: path.join(home, '.config', 'systemd', 'user', SYSTEMD_UNIT), logDir: path.join(state, 'naru-ai') };
}

/** systemd 유닛 값 따옴표 (공백·따옴표·역슬래시, % 지정자는 %% 로) */
export function systemdQuote(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
}

export function buildSystemdUnit(spec: ServiceSpec): string {
  const env: Record<string, string> = { PATH: spec.pathEnv };
  if (spec.node.includes('/.nvm/')) env.NVM_BIN = path.dirname(spec.node);
  return `# naru-ai: scripts/naru.ts service install 이 만든 파일. 직접 고치지 말고 다시 install 한다 (docs/maintenance.md)
[Unit]
Description=naru-ai naru-exec (호스트 작업 실행기, 127.0.0.1)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=${systemdQuote(path.join(spec.repoRoot, 'naru-exec'))}
ExecStart=${programArgs(spec).map(systemdQuote).join(' ')}
${Object.entries(env).map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`).join('\n')}
Restart=always
RestartSec=30
StandardOutput=append:${path.join(spec.logDir, 'naru-exec.log')}
StandardError=append:${path.join(spec.logDir, 'naru-exec.err.log')}

[Install]
WantedBy=default.target
`;
}

/** 유닛에서 ExecStart 첫 값(node 경로)을 꺼낸다 */
export function nodeFromUnit(text: string): string | undefined {
  const m = text.match(/^ExecStart="((?:[^"\\]|\\.)*)"/m);
  return m ? m[1]!.replace(/\\(.)/g, '$1').replace(/%%/g, '%') : undefined;
}

export interface SystemdState { loaded: boolean; active?: string; sub?: string; pid?: number; restarts?: number; result?: string; exitStatus?: string }

/** `systemctl --user show <unit> -p …` 출력 (KEY=값 줄). 없는 유닛도 code 0 + LoadState=not-found */
export function parseSystemctlShow(out: string): SystemdState {
  const kv = new Map(out.split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i).trim(), l.slice(i + 1).trim()] as const; }).filter(([k]) => k));
  const num = (k: string) => { const v = kv.get(k); return v && /^\d+$/.test(v) && v !== '0' ? Number(v) : undefined; };
  return {
    loaded: kv.get('LoadState') === 'loaded',
    active: kv.get('ActiveState') || undefined,
    sub: kv.get('SubState') || undefined,
    pid: num('MainPID'),
    restarts: num('NRestarts'),
    result: kv.get('Result') || undefined,
    exitStatus: kv.get('ExecMainStatus') || undefined,
  };
}

export type CmdRunner = (cmd: string, args: string[], opts?: { timeoutMs?: number; cwd?: string }) => Promise<{ code: number; stdout: string; stderr: string }>;

export async function systemdState(unit: string, r: CmdRunner = (c, a) => run(c, a)): Promise<SystemdState> {
  const x = await r('systemctl', ['--user', 'show', unit, '-p', SHOW_PROPS]);
  return x.code === 0 ? parseSystemctlShow(x.stdout) : { loaded: false };
}

/** systemctl --user 가 안 되면(WSL 에 systemd 꺼짐 등) 알아보기 쉬운 오류로 */
function systemdHint(stderr: string): string {
  if (/Failed to connect to bus|System has not been booted with systemd|No medium found/i.test(stderr)) {
    return hostOs() === 'wsl'
      ? 'systemd 가 꺼져 있습니다. /etc/wsl.conf 에 [boot] systemd=true 를 넣고 Windows 에서 wsl --shutdown 뒤 다시 여세요 (scripts/bootstrap-wsl.sh 가 해 줌)'
      : 'systemd 사용자 세션이 없습니다 (systemctl --user). 로그인 세션에서 실행하세요';
  }
  return stderr.trim();
}

/** 서비스 관리 방식 하나로 보기 — doctor·setup·install·uninstall 이 같이 쓴다 (맥은 예전 값 그대로) */
export interface ExecService { manager: 'launchd' | 'systemd'; file: string; logDir: string; target: string }

export function execService(platform: NodeJS.Platform = hostPlatform(), home = os.homedir()): ExecService {
  if (platform === 'linux') { const l = linuxPaths(home); return { manager: 'systemd', file: l.unit, logDir: l.logDir, target: SYSTEMD_UNIT }; }
  const p = paths(home);
  return { manager: 'launchd', file: p.plist, logDir: p.logDir, target: p.target };
}

/** 등록돼 있는지 (맥: launchctl print, 리눅스: LoadState=loaded) */
export async function execServiceLoaded(r: CmdRunner, platform: NodeJS.Platform = hostPlatform()): Promise<boolean> {
  if (platform === 'linux') return (await systemdState(SYSTEMD_UNIT, r)).loaded;
  return (await r('launchctl', ['print', paths().target])).code === 0;
}

/** 다시 띄우기 (맥: launchctl kickstart -k, 리눅스: systemctl --user restart) */
export async function execServiceRestart(r: CmdRunner, platform: NodeJS.Platform = hostPlatform()) {
  if (platform === 'linux') return r('systemctl', ['--user', 'restart', SYSTEMD_UNIT]);
  return r('launchctl', ['kickstart', '-k', paths().target]);
}

async function mustSystemctl(args: string[], what: string) {
  const r = await run('systemctl', ['--user', ...args]);
  if (r.code !== 0) throw new UsageError(`${what} 실패 (code ${r.code}): ${systemdHint(r.stderr)}`);
}

/** 로그아웃해도(WSL 창을 닫아도) 사용자 서비스가 남도록 linger. 못 켜도 설치는 계속 */
async function ensureLinger(): Promise<string> {
  const user = os.userInfo().username;
  const s = await run('loginctl', ['show-user', user, '-p', 'Linger']);
  if (/Linger=yes/.test(s.stdout)) return 'linger 켜져 있음';
  const e = await run('loginctl', ['enable-linger', user]);
  return e.code === 0 ? 'linger 켬 (로그아웃해도 유지)' : `⚠️ linger 를 못 켬 (${e.stderr.trim() || e.code}) — sudo loginctl enable-linger ${user}`;
}

export async function installLinux(repoRoot: string, opts: { dryRun: boolean; port: number }) {
  const l = linuxPaths();
  if (!nodeVersionOk(process.version)) throw new UsageError(`Node ${MIN_NODE.join('.')} 이상이 필요합니다 (지금 ${process.version})`);
  const spec: ServiceSpec = { label: SYSTEMD_UNIT, node: process.execPath, repoRoot, pathEnv: buildPathEnv(process.execPath, process.env.PATH), logDir: l.logDir };
  const unit = buildSystemdUnit(spec);
  if (opts.dryRun) {
    console.log(`# ${l.unit} 에 쓸 내용 (--dry-run: 아무것도 바꾸지 않음)\n`);
    console.log(unit);
    return;
  }
  if (!existsSync(path.join(repoRoot, 'naru-exec', '.env'))) {
    throw new UsageError('naru-exec/.env 가 없습니다. naru-exec/README.md "실행"대로 먼저 만들어 주세요');
  }
  const before = await systemdState(SYSTEMD_UNIT);
  if (!before.loaded || before.active !== 'active') {
    const pr = await probe(opts.port);
    if (pr.kind !== 'down') {
      throw new UsageError(`포트 ${opts.port}에 이미 무언가 떠 있습니다: ${describeProbe(pr)}\n  터미널에서 돌던 npm start가 있으면 그 창에서 Ctrl+C로 끄고 다시 실행하세요`);
    }
  }
  await mkdir(l.logDir, { recursive: true, mode: 0o700 });
  await mkdir(path.dirname(l.unit), { recursive: true });
  const tmp = `${l.unit}.tmp-${process.pid}`;
  await writeFile(tmp, unit, { mode: 0o644 });
  await rename(tmp, l.unit);
  line('unit', `작성: ${l.unit}`);
  await mustSystemctl(['daemon-reload'], 'systemctl --user daemon-reload');
  await mustSystemctl(['enable', SYSTEMD_UNIT], 'systemctl --user enable');
  await mustSystemctl(['restart', SYSTEMD_UNIT], 'systemctl --user restart');
  line('systemd', `enable + restart ${SYSTEMD_UNIT} 완료`);
  line('linger', await ensureLinger());
  const up = await waitUp(opts.port, 10);
  line('응답', describeProbe(up));
  if (up.kind !== 'auth_required') {
    console.log(`\n뜨지 않았습니다. 오류 로그를 보세요: tail -n 20 ${path.join(l.logDir, 'naru-exec.err.log')}  (또는 journalctl --user -u ${SYSTEMD_UNIT} -n 20)`);
    process.exitCode = 1;
  }
}

export async function statusLinux(opts: { port: number }) {
  const l = linuxPaths();
  const st = await systemdState(SYSTEMD_UNIT);
  if (!st.loaded) line('systemd', '등록 안 됨');
  else line('systemd', `${st.active ?? '?'}/${st.sub ?? '?'}${st.pid ? ` (pid ${st.pid})` : ''}${st.exitStatus && st.exitStatus !== '0' ? `, 마지막 종료 코드 ${st.exitStatus}` : ''}${st.restarts ? `, 재시작 ${st.restarts}번` : ''}`);
  if (existsSync(l.unit)) {
    const node = nodeFromUnit(await readFile(l.unit, 'utf8'));
    if (node) line('node', existsSync(node) ? node : `${node} — 없음! Node를 바꿨으면 service install 을 다시 하세요`);
  } else {
    line('unit', '없음');
  }
  const pr = await probe(opts.port);
  line('응답', `127.0.0.1:${opts.port} → ${describeProbe(pr)}`);
  line('로그', path.join(l.logDir, 'naru-exec.log'));
  if (st.loaded && pr.kind !== 'auth_required') process.exitCode = 1;
}

export async function restartLinux(opts: { port: number }) {
  const st = await systemdState(SYSTEMD_UNIT);
  if (!st.loaded) throw new UsageError('등록되어 있지 않습니다. service install 을 먼저 하세요');
  await mustSystemctl(['restart', SYSTEMD_UNIT], 'systemctl --user restart');
  line('systemd', 'restart 완료');
  const up = await waitUp(opts.port, 10);
  line('응답', describeProbe(up));
  if (up.kind !== 'auth_required') process.exitCode = 1;
}

export async function uninstallLinux() {
  const l = linuxPaths();
  const st = await systemdState(SYSTEMD_UNIT);
  if (st.loaded) {
    const r = await run('systemctl', ['--user', 'disable', '--now', SYSTEMD_UNIT]);
    line('systemd', r.code === 0 ? 'disable --now 완료' : `disable 실패 (code ${r.code}): ${systemdHint(r.stderr)}`);
  } else {
    line('systemd', '등록 안 됨');
  }
  if (existsSync(l.unit)) { await unlink(l.unit); line('unit', `지움: ${l.unit}`); }
  await run('systemctl', ['--user', 'daemon-reload']);
  line('로그', `남겨 둠: ${l.logDir}`);
  console.log('\n예전처럼 쓰려면: cd naru-exec && npm start');
}

export function parsePort(v: string | undefined): number {
  const n = Number(v);
  if (!v || !Number.isInteger(n) || n < 1 || n > 65535) throw new UsageError(`--port 값이 잘못됐습니다: ${v ?? '(없음)'}`);
  return n;
}

export async function serviceMain(repoRoot: string, args: string[]): Promise<void> {
  const [sub, ...rest] = args;
  let port = DEFAULT_PORT;
  let dryRun = false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--port') port = parsePort(rest[++i]);
    else if (a === '--dry-run') dryRun = true;
    else throw new UsageError(`알 수 없는 옵션: ${a}`);
  }
  if (dryRun && sub !== 'install') throw new UsageError('--dry-run 은 install 에만 씁니다');
  switch (sub) {
    case 'install': return install(repoRoot, { dryRun, port });
    case 'status': return status({ port });
    case 'restart': return restart({ port });
    case 'uninstall': return uninstall();
    default: throw new UsageError('사용법: node scripts/naru.ts service <install [--dry-run] | status | restart | uninstall> [--port N]');
  }
}
