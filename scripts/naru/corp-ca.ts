// 회사 HTTPS 검사(TLS 가로채기) 망에서 나루가 바깥에 닿게 하기 (11/23 회사 맥, docs/setup.md)
//
// 회사 보안 장비가 HTTPS 를 회사 루트 인증서로 다시 서명한다. curl 은 맥 키체인을 봐서 통과하지만
// Node(나노클로 서비스·마법사)와 컨테이너(n8n)는 키체인을 보지 않아 SELF_SIGNED_CERT_IN_CHAIN 으로 실패한다.
//
// 하는 일 (profile.caCert 가 있을 때)
// 1. 키체인 인증서를 pem 으로 (~/.naru/corp-ca.pem) — 공개 인증서라 비밀값 아님
// 2. 로그인할 때 launchctl setenv NODE_EXTRA_CA_CERTS <pem> 하는 LaunchAgent (com.naru-ai.ca-env) — 재부팅해도 유지
// 3. 나노클로 서비스 plist 에도 같은 값 (로그인 직후 순서 문제 대비, 나노클로 setup 이 plist 를 다시 쓰면 다시 넣음)
// 4. n8n: docker-compose.override.yml(커밋 안 함)로 pem 을 읽기 전용 마운트 + NODE_EXTRA_CA_CERTS
// 인증서 검사를 끄는 방법(NODE_TLS_REJECT_UNAUTHORIZED=0)은 쓰지 않는다.
//
// Linux·WSL2 (S-4, 실제 Windows PC 확인 전): 1 은 WSL 이면 Windows 인증서 저장소(루트)를, 그냥 리눅스면 시스템 묶음을 pem 으로,
// 2 는 ~/.config/environment.d/naru-ca.conf + systemctl --user set-environment, 3 은 나노클로 유닛 drop-in(naru-ca.conf), 4 는 같음.

import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Runner } from './doctor.ts';
import { hostOs, hostPlatform } from './platform.ts';
import { systemdQuote } from './service.ts';

export const CA_LABEL = 'com.naru-ai.ca-env';
export const CONTAINER_CA_PATH = '/etc/naru/corp-ca.pem';
export const caAgentPlist = (home = os.homedir()) => path.join(home, 'Library', 'LaunchAgents', `${CA_LABEL}.plist`);
export const defaultPemPath = (home = os.homedir()) => path.join(home, '.naru', 'corp-ca.pem');
export const overrideFile = (repoRoot: string) => path.join(repoRoot, 'docker-compose.override.yml');

// 12/2: api.anthropic.com 은 회사 유선망에서 막혀(차단 응답의 길이가 맞지 않아 UND_ERR_RES_CONTENT_LENGTH_MISMATCH)
// 인증서가 맞아도 시험이 실패했다 → 나루가 실제로 쓰는 slack.com(+ setup 이 주면 중계 서버)으로 보고,
// TLS 를 지난 뒤의 HTTP 수준 오류(응답 길이·본문 등)는 "인증서는 통과"로 본다.
export const PROBE_URLS = ['https://slack.com/api/api.test'];
export const PROBE_JS = [
  'const cert=/CERT|SELF_SIGNED|UNABLE_TO_|DEPTH_ZERO|ERR_TLS|SSL/i;',
  'const conn=/ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|UND_ERR_CONNECT_TIMEOUT|TimeoutError|AbortError/i;',
  '(async()=>{for(const u of process.argv.slice(1)){try{const r=await fetch(u,{signal:AbortSignal.timeout(10000)});await r.arrayBuffer().catch(()=>{})}catch(e){const c=[e.cause?.code,e.code,e.name,e.cause?.message,e.message].filter(Boolean).join(" ");',
  'if(cert.test(c)||conn.test(c)){console.log("ERR "+c);process.exit(3)}}}console.log("OK")})()',
].join('');

/** Node 로 바깥 HTTPS 시험. pem 을 주면 그 인증서를 더해서, 안 주면 지금 셸 값도 빼고 */
export async function probeNodeTls(run: Runner, pem?: string, urls: string[] = PROBE_URLS): Promise<{ ok: boolean; code?: string }> {
  const args = pem
    ? ['-u', 'NODE_EXTRA_CA_CERTS', `NODE_EXTRA_CA_CERTS=${pem}`, process.execPath, '-e', PROBE_JS, ...urls]
    : ['-u', 'NODE_EXTRA_CA_CERTS', process.execPath, '-e', PROBE_JS, ...urls];
  const r = await run('env', args, { timeoutMs: 20_000 + 10_000 * urls.length });
  if (r.code === 0 && /^OK/m.test(r.stdout)) return { ok: true };
  return { ok: false, code: r.stdout.match(/^ERR (.+)$/m)?.[1] ?? (r.stderr.trim().split('\n').pop() || `exit ${r.code}`) };
}

export const isInterception = (code: string | undefined) => !!code && /SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_GET_ISSUER_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE|CERT_UNTRUSTED/.test(code);

export function countCerts(pem: string): number {
  return (pem.match(/-----BEGIN CERTIFICATE-----/g) ?? []).length;
}

export function renderCaAgent(pem: string): string {
  const x = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${CA_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
        <string>/bin/launchctl</string>
        <string>setenv</string>
        <string>NODE_EXTRA_CA_CERTS</string>
        <string>${x(pem)}</string>
    </array>
    <key>RunAtLoad</key>
    <true/>
</dict>
</plist>
`;
}

export function renderOverride(pem: string): string {
  return `# setup 이 만든 파일 (커밋 안 함, docs/setup.md "회사 맥 설치 중 만난 것")
# 회사 HTTPS 검사 망: n8n 이 구글·Slack·날씨·뉴스에 닿도록 회사 루트 인증서를 읽기 전용으로 넣는다
services:
  n8n:
    volumes:
      - ${JSON.stringify(`${pem}:${CONTAINER_CA_PATH}:ro`)}
    environment:
      NODE_EXTRA_CA_CERTS: ${CONTAINER_CA_PATH}
`;
}

/** 키체인(시스템 + 로그인)의 인증서를 pem 하나로 */
export async function exportKeychainPem(run: Runner, dest: string, home = os.homedir()): Promise<number> {
  const parts: string[] = [];
  for (const kc of ['/Library/Keychains/System.keychain', path.join(home, 'Library/Keychains/login.keychain-db')]) {
    if (!existsSync(kc)) continue;
    const r = await run('security', ['find-certificate', '-a', '-p', kc], { timeoutMs: 30_000 });
    if (r.code === 0) parts.push(r.stdout.trim());
  }
  const text = `${parts.filter(Boolean).join('\n')}\n`;
  await writeFile(dest, text, { mode: 0o644 });
  return countCerts(text);
}

// ---------- Linux·WSL2 ----------

export const caEnvdFile = (home = os.homedir()) => path.join(home, '.config', 'environment.d', 'naru-ca.conf');
export const caDropInFile = (unit: string, home = os.homedir()) => path.join(home, '.config', 'systemd', 'user', `${unit}.d`, 'naru-ca.conf');

export function renderEnvd(pem: string): string {
  return `# naru-ai setup 이 만든 파일 (corp-ca 단계). 로그인한 사용자 서비스(systemd --user)에 회사 루트 인증서\nNODE_EXTRA_CA_CERTS=${pem}\n`;
}

export function renderDropIn(pem: string): string {
  return `# naru-ai setup 이 만든 파일 (corp-ca 단계). 나노클로 서비스에 회사 루트 인증서\n[Service]\nEnvironment=${systemdQuote(`NODE_EXTRA_CA_CERTS=${pem}`)}\n`;
}

/** Windows 인증서 저장소(로컬 컴퓨터·현재 사용자 루트)를 pem 으로 내보내는 PowerShell 한 줄 — 회사 루트 인증서는 보통 그룹 정책으로 여기 들어 있음 */
export const WINDOWS_ROOT_PS = "$c=@(Get-ChildItem Cert:\\LocalMachine\\Root)+@(Get-ChildItem Cert:\\CurrentUser\\Root); foreach($x in $c){ '-----BEGIN CERTIFICATE-----'; [Convert]::ToBase64String($x.RawData,'InsertLineBreaks'); '-----END CERTIFICATE-----' }";

/** 키체인(맥) / Windows 저장소(WSL) / 시스템 묶음(리눅스)의 인증서를 pem 하나로. 몇 개인지 돌려준다 */
export async function exportSystemPem(run: Runner, dest: string, home = os.homedir(), platform: NodeJS.Platform = hostPlatform()): Promise<number> {
  if (platform !== 'linux') return exportKeychainPem(run, dest, home);
  let text = '';
  if (hostOs(platform) === 'wsl') {
    const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_ROOT_PS], { timeoutMs: 60_000 });
    if (r.code === 0) text = r.stdout.replace(/\r/g, '').trim();
  }
  if (!countCerts(text)) {
    const bundle = '/etc/ssl/certs/ca-certificates.crt';
    if (existsSync(bundle)) text = (await readFile(bundle, 'utf8')).trim();
  }
  text = `${text}\n`;
  await writeFile(dest, text, { mode: 0o644 });
  return countCerts(text);
}

async function nanoclawUnit(run: Runner): Promise<string | undefined> {
  const r = await run('systemctl', ['--user', 'list-unit-files', '--no-legend', '--plain', 'nanoclaw*']);
  return r.stdout.split('\n').map((l) => l.trim().split(/\s+/)[0]).find((u): u is string => !!u && /^nanoclaw[\w.@-]*\.service$/.test(u));
}

async function caStateLinux(run: Runner, repoRoot: string, pem: string, home: string): Promise<CaState> {
  const pemCerts = existsSync(pem) ? countCerts(await readFile(pem, 'utf8')) : 0;
  const envd = caEnvdFile(home);
  const agentInstalled = existsSync(envd) && (await readFile(envd, 'utf8')) === renderEnvd(pem);
  const envOut = (await run('systemctl', ['--user', 'show-environment'])).stdout;
  const sessionEnv = envOut.split('\n').find((l) => l.startsWith('NODE_EXTRA_CA_CERTS='))?.slice('NODE_EXTRA_CA_CERTS='.length).trim() || undefined;
  const unit = await nanoclawUnit(run);
  const nanoclawPlist = unit ? caDropInFile(unit, home) : undefined;
  const nanoclawEnv = nanoclawPlist && existsSync(nanoclawPlist) && (await readFile(nanoclawPlist, 'utf8')) === renderDropIn(pem) ? pem : undefined;
  const of = overrideFile(repoRoot);
  const overrideOk = existsSync(of) && (await readFile(of, 'utf8')) === renderOverride(pem);
  const ins = await run('docker', ['inspect', 'naru-n8n', '--format', '{{range .Config.Env}}{{println .}}{{end}}']);
  const n8nEnv = ins.code === 0 ? ins.stdout.split('\n').find((l) => l.startsWith('NODE_EXTRA_CA_CERTS='))?.slice('NODE_EXTRA_CA_CERTS='.length) : undefined;
  return { manager: 'systemd', pemCerts, agentInstalled, sessionEnv, nanoclawPlist, nanoclawEnv, overrideOk, n8nEnv };
}

async function applyCaLinux(run: Runner, repoRoot: string, pem: string, home: string): Promise<string[]> {
  const out: string[] = [];
  const s = await caStateLinux(run, repoRoot, pem, home);
  if (!s.agentInstalled) {
    await mkdir(path.dirname(caEnvdFile(home)), { recursive: true });
    await writeFile(caEnvdFile(home), renderEnvd(pem), { mode: 0o644 });
    out.push(`${caEnvdFile(home)} (로그인할 때 사용자 서비스에 NODE_EXTRA_CA_CERTS)`);
  }
  if (s.sessionEnv !== pem) {
    const r = await run('systemctl', ['--user', 'set-environment', `NODE_EXTRA_CA_CERTS=${pem}`]);
    out.push(r.code === 0 ? '지금 사용자 세션(systemd --user)에 NODE_EXTRA_CA_CERTS' : `⚠️ systemctl --user set-environment 실패: ${r.stderr.trim()}`);
  }
  if (s.nanoclawPlist && s.nanoclawEnv !== pem) {
    const unit = path.basename(path.dirname(s.nanoclawPlist)).replace(/\.d$/, '');
    await mkdir(path.dirname(s.nanoclawPlist), { recursive: true });
    await writeFile(s.nanoclawPlist, renderDropIn(pem), { mode: 0o644 });
    await run('systemctl', ['--user', 'daemon-reload']);
    const r = await run('systemctl', ['--user', 'restart', unit], { timeoutMs: 60_000 });
    out.push(r.code === 0 ? `나노클로 유닛 drop-in 에 넣고 다시 띄움 (${unit})` : `⚠️ 나노클로 다시 띄우기 실패: ${r.stderr.trim()} — systemctl --user restart ${unit}`);
  }
  if (!s.overrideOk || s.n8nEnv !== CONTAINER_CA_PATH) {
    await writeFile(overrideFile(repoRoot), renderOverride(pem), { mode: 0o644 });
    const u = await run('docker', ['compose', 'up', '-d'], { cwd: repoRoot, timeoutMs: 600_000 });
    out.push(u.code === 0 ? 'docker-compose.override.yml → n8n 다시 띄움 (인증서 읽기 전용 마운트)' : `⚠️ docker compose up -d 실패: ${(u.stderr || u.stdout).trim().split('\n').pop()}`);
  }
  return out;
}

async function removeCaLinux(run: Runner, repoRoot: string, home: string): Promise<string[]> {
  const out: string[] = [];
  if (existsSync(caEnvdFile(home))) { await rm(caEnvdFile(home), { force: true }); out.push(`${caEnvdFile(home)} 지움`); }
  await run('systemctl', ['--user', 'unset-environment', 'NODE_EXTRA_CA_CERTS']);
  const unit = await nanoclawUnit(run);
  if (unit && existsSync(caDropInFile(unit, home))) {
    await rm(caDropInFile(unit, home), { force: true });
    await run('systemctl', ['--user', 'daemon-reload']);
    out.push(`나노클로 유닛 drop-in 지움 (${unit})`);
  }
  if (existsSync(overrideFile(repoRoot))) {
    await rm(overrideFile(repoRoot), { force: true });
    out.push('docker-compose.override.yml 지움');
  }
  return out;
}

/** uninstall 이 "회사 인증서 설정이 있나" 볼 때 (맥: LaunchAgent plist, 리눅스: environment.d 파일) */
export function caAgentExists(home = os.homedir(), platform: NodeJS.Platform = hostPlatform()): boolean {
  return existsSync(platform === 'linux' ? caEnvdFile(home) : caAgentPlist(home));
}

export interface CaState {
  /** 리눅스면 'systemd' (agentInstalled = environment.d 파일, nanoclawPlist = 나노클로 유닛 drop-in) */
  manager?: 'launchd' | 'systemd';
  pemCerts: number;
  agentInstalled: boolean;
  sessionEnv?: string;
  nanoclawPlist?: string;
  nanoclawEnv?: string;
  overrideOk: boolean;
  n8nEnv?: string;
}

export async function caState(run: Runner, repoRoot: string, pem: string, home = os.homedir()): Promise<CaState> {
  if (hostPlatform() === 'linux') return caStateLinux(run, repoRoot, pem, home);
  const pemCerts = existsSync(pem) ? countCerts(await readFile(pem, 'utf8')) : 0;
  const uid = process.getuid?.() ?? 0;
  const agentInstalled = existsSync(caAgentPlist(home)) && (await run('launchctl', ['print', `gui/${uid}/${CA_LABEL}`])).code === 0;
  const sessionEnv = (await run('launchctl', ['getenv', 'NODE_EXTRA_CA_CERTS'])).stdout.trim() || undefined;
  const label = (await run('launchctl', ['list'])).stdout.split('\n').map((l) => l.trim().split(/\s+/)[2]).find((l) => !!l && /^com\.nanoclaw/.test(l));
  const nanoclawPlist = label ? path.join(home, 'Library', 'LaunchAgents', `${label}.plist`) : undefined;
  let nanoclawEnv: string | undefined;
  if (nanoclawPlist && existsSync(nanoclawPlist)) {
    const r = await run('/usr/libexec/PlistBuddy', ['-c', 'Print :EnvironmentVariables:NODE_EXTRA_CA_CERTS', nanoclawPlist]);
    nanoclawEnv = r.code === 0 ? r.stdout.trim() : undefined;
  }
  const of = overrideFile(repoRoot);
  const overrideOk = existsSync(of) && (await readFile(of, 'utf8')) === renderOverride(pem);
  const ins = await run('docker', ['inspect', 'naru-n8n', '--format', '{{range .Config.Env}}{{println .}}{{end}}']);
  const n8nEnv = ins.code === 0 ? ins.stdout.split('\n').find((l) => l.startsWith('NODE_EXTRA_CA_CERTS='))?.slice('NODE_EXTRA_CA_CERTS='.length) : undefined;
  return { pemCerts, agentInstalled, sessionEnv, nanoclawPlist, nanoclawEnv, overrideOk, n8nEnv };
}

/** 빠진 것 목록 (비어 있으면 다 됨) */
export function caGaps(s: CaState, pem: string): string[] {
  const gaps: string[] = [];
  if (!s.pemCerts) gaps.push(`인증서 파일 없음·비어 있음 (${pem})`);
  const sd = s.manager === 'systemd';
  if (!s.agentInstalled) gaps.push(sd ? '로그인 때 넣는 environment.d 파일 없음·다름' : '로그인 때 넣는 LaunchAgent 없음');
  if (s.sessionEnv !== pem) gaps.push(sd ? '지금 사용자 세션(systemd --user) NODE_EXTRA_CA_CERTS 다름' : '지금 세션 NODE_EXTRA_CA_CERTS 다름');
  if (s.nanoclawPlist && s.nanoclawEnv !== pem) gaps.push(sd ? '나노클로 유닛 drop-in 에 없음' : '나노클로 서비스 plist 에 없음');
  if (!s.overrideOk) gaps.push('docker-compose.override.yml 없음·다름');
  if (s.n8nEnv !== CONTAINER_CA_PATH) gaps.push('n8n 컨테이너에 아직 없음 (다시 띄워야 함)');
  return gaps;
}

/** 빠진 것을 채운다. 한 일 목록을 돌려준다 */
export async function applyCa(run: Runner, repoRoot: string, pem: string, home = os.homedir(), pauseMs = 2000): Promise<string[]> {
  if (hostPlatform() === 'linux') return applyCaLinux(run, repoRoot, pem, home);
  const out: string[] = [];
  const uid = process.getuid?.() ?? 0;
  const s = await caState(run, repoRoot, pem, home);

  const plist = caAgentPlist(home);
  const want = renderCaAgent(pem);
  if (!existsSync(plist) || (await readFile(plist, 'utf8')) !== want || !s.agentInstalled) {
    await writeFile(plist, want, { mode: 0o644 });
    await run('launchctl', ['bootout', `gui/${uid}/${CA_LABEL}`]);
    const b = await run('launchctl', ['bootstrap', `gui/${uid}`, plist]);
    out.push(b.code === 0 ? `LaunchAgent ${CA_LABEL} (로그인할 때 NODE_EXTRA_CA_CERTS)` : `⚠️ LaunchAgent 등록 실패: ${b.stderr.trim()}`);
  }
  if (s.sessionEnv !== pem) {
    await run('launchctl', ['setenv', 'NODE_EXTRA_CA_CERTS', pem]);
    out.push('지금 세션에 NODE_EXTRA_CA_CERTS');
  }
  if (s.nanoclawPlist && s.nanoclawEnv !== pem) {
    await run('/usr/libexec/PlistBuddy', ['-c', 'Delete :EnvironmentVariables:NODE_EXTRA_CA_CERTS', s.nanoclawPlist]);
    const a = await run('/usr/libexec/PlistBuddy', ['-c', `Add :EnvironmentVariables:NODE_EXTRA_CA_CERTS string ${pem}`, s.nanoclawPlist]);
    if (a.code === 0) {
      const label = path.basename(s.nanoclawPlist, '.plist');
      await run('launchctl', ['bootout', `gui/${uid}/${label}`]);
      await new Promise((r) => setTimeout(r, pauseMs));
      const b = await run('launchctl', ['bootstrap', `gui/${uid}`, s.nanoclawPlist]);
      out.push(b.code === 0 ? `나노클로 서비스 plist 에 넣고 다시 띄움 (${label})` : `⚠️ 나노클로 서비스 다시 띄우기 실패: ${b.stderr.trim()} — launchctl bootstrap gui/${uid} ${s.nanoclawPlist}`);
    } else {
      out.push(`⚠️ 나노클로 plist 수정 실패: ${a.stderr.trim()}`);
    }
  }
  if (!s.overrideOk || s.n8nEnv !== CONTAINER_CA_PATH) {
    await writeFile(overrideFile(repoRoot), renderOverride(pem), { mode: 0o644 });
    const u = await run('docker', ['compose', 'up', '-d'], { cwd: repoRoot, timeoutMs: 600_000 });
    out.push(u.code === 0 ? 'docker-compose.override.yml → n8n 다시 띄움 (인증서 읽기 전용 마운트)' : `⚠️ docker compose up -d 실패: ${(u.stderr || u.stdout).trim().split('\n').pop()}`);
  }
  return out;
}

/** uninstall 용: LaunchAgent·세션 값·override 를 걷는다 (pem 은 ~/.naru 와 함께 지워짐) */
export async function removeCa(run: Runner, repoRoot: string, home = os.homedir()): Promise<string[]> {
  if (hostPlatform() === 'linux') return removeCaLinux(run, repoRoot, home);
  const out: string[] = [];
  const uid = process.getuid?.() ?? 0;
  if (existsSync(caAgentPlist(home))) {
    await run('launchctl', ['bootout', `gui/${uid}/${CA_LABEL}`]);
    await rm(caAgentPlist(home), { force: true });
    out.push(`LaunchAgent ${CA_LABEL} 지움`);
  }
  await run('launchctl', ['unsetenv', 'NODE_EXTRA_CA_CERTS']);
  if (existsSync(overrideFile(repoRoot))) {
    await rm(overrideFile(repoRoot), { force: true });
    out.push('docker-compose.override.yml 지움');
  }
  return out;
}
