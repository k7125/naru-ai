// naru-exec 상시 서비스 (macOS LaunchAgent) — 로드맵 2단계 R2-1, docs/maintenance.md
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

export const LABEL = 'com.naru-ai.naru-exec';
export const DEFAULT_PORT = 8790;
const MIN_NODE = [22, 18] as const;

export class UsageError extends Error {}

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
