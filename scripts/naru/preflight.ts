// naru.ts preflight — 설치 전에 이 PC·이 네트워크에서 될지 보기 (로드맵 2-B S-1, docs/setup.md)
//
// node scripts/naru.ts preflight
//   OS·칩·Node·git·Docker·pnpm·jq·디스크, 그리고 나루가 쓰는 바깥 주소에 닿는지(curl, 프록시 환경 변수 따름).
//   아무것도 설치하거나 바꾸지 않는다. .env 를 읽지 않는다. macOS·리눅스(WSL2 포함)에서 동작.

import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Check, type Runner, defaultRun, summarize } from './doctor.ts';
import { UsageError, nodeVersionOk } from './service.ts';

export interface Target { label: string; url: string; need: 'required' | 'optional'; why: string }

export const TARGETS: Target[] = [
  { label: 'Claude API', url: 'https://api.anthropic.com/v1/messages', need: 'required', why: '나루 두뇌 (회사망에서 막혀 있을 수 있음)' },
  { label: 'Slack API', url: 'https://slack.com/api/api.test', need: 'required', why: '메시지' },
  { label: 'Slack 소켓', url: 'https://wss-primary.slack.com', need: 'required', why: 'Socket Mode 연결' },
  { label: '구글 로그인', url: 'https://oauth2.googleapis.com/token', need: 'required', why: 'n8n 캘린더 자격 증명' },
  { label: '구글 캘린더', url: 'https://www.googleapis.com/calendar/v3/colors', need: 'required', why: '일정 도구' },
  { label: 'GitHub', url: 'https://github.com', need: 'required', why: 'naru-ai·나노클로·시연 레포' },
  { label: 'npm', url: 'https://registry.npmjs.org/', need: 'required', why: '나노클로 설치' },
  { label: 'Docker Hub', url: 'https://registry-1.docker.io/v2/', need: 'required', why: '컨테이너 이미지' },
  { label: 'n8n 이미지', url: 'https://docker.n8n.io/v2/', need: 'required', why: 'n8n 컨테이너' },
  { label: 'ghcr.io', url: 'https://ghcr.io/v2/', need: 'optional', why: '나노클로·OneCLI 이미지가 쓸 수 있음' },
  { label: 'Open-Meteo', url: 'https://api.open-meteo.com/v1/forecast?latitude=37.5&longitude=127&current=temperature_2m', need: 'optional', why: '날씨 도구' },
  { label: 'Gemini API', url: 'https://generativelanguage.googleapis.com/', need: 'optional', why: '로드맵 1단계' },
  { label: 'Vertex AI', url: 'https://aiplatform.googleapis.com/', need: 'optional', why: '회사 키 (로드맵 1단계)' },
];

/** curl -w 출력 "<code> <초>" → 판정. 000 은 닿지 않음 */
export function judgeReach(t: Target, code: number, out: string, err: string): Check {
  const [status, secs] = out.trim().split(/\s+/);
  const level = t.need === 'required' ? 'fail' : 'warn';
  if (code !== 0 || !status || status === '000') {
    const why = /CONNECT tunnel failed, response (\d+)/i.test(err) ? `프록시가 막음 (${err.match(/response (\d+)/i)![1]})` : /Could not resolve/i.test(err) ? '이름을 못 찾음(DNS)' : /timed out|Timeout/i.test(err) ? '시간 초과' : /SSL|certificate/i.test(err) ? '인증서 오류(회사 SSL 검사 장비일 수 있음)' : /refused/i.test(err) ? '연결 거부' : /proxy/i.test(err) ? '프록시 오류' : (err.trim().split('\n').pop() || `curl ${code}`);
    return { level, label: t.label, detail: `닿지 않음 — ${why}`, hint: t.why };
  }
  return { level: 'ok', label: t.label, detail: `HTTP ${status} (${Number(secs).toFixed(1)}초)` };
}

// 설치에 드는 공간 (12/1 동료 설치가 나노클로 이미지 빌드 중 공간 부족으로 실패).
// 회사 맥 실측(12/1, docker system df): 이미지 9.6GB(에이전트 3.5GB + n8n·OneCLI + 스냅샷 태그) + 빌드 캐시 7.2GB, Docker.raw 실제 약 16GB, 나노클로 폴더 0.25GB.
// 새 설치(스냅샷 태그 없음)는 이미지 약 6GB + 빌드 캐시 수 GB → 약 15GB 로 본다.
export const DISK_NEED = { macFailGb: 20, macWarnGb: 30, dockerFailGb: 15, dockerWarnGb: 25 };
export const DISK_NEED_TEXT = '설치에 약 15GB를 써요 (대부분 Docker 이미지·빌드 캐시). 맥 남은 공간 30GB 이상을 권장해요';

function availGb(dfOut: string): number {
  const line = dfOut.trim().split('\n').pop() ?? '';
  return Number(line.split(/\s+/)[3]) / 1024 / 1024;
}

export function judgeDisk(dfOut: string): Check {
  const gb = availGb(dfOut);
  const hint = '휴지통 비우기, ~/Downloads 정리, 시스템 설정 → 일반 → 저장 공간에서 큰 파일 확인. Docker를 쓰던 맥이면: docker system prune';
  if (!Number.isFinite(gb)) return { level: 'warn', label: '디스크', detail: '확인 못 함' };
  if (gb < DISK_NEED.macFailGb) return { level: 'fail', label: '디스크', detail: `남은 공간 ${gb.toFixed(1)}GB — 설치에 약 15GB를 써서 ${DISK_NEED.macFailGb}GB 이상 필요`, hint };
  if (gb < DISK_NEED.macWarnGb) return { level: 'warn', label: '디스크', detail: `남은 공간 ${gb.toFixed(1)}GB (${DISK_NEED.macWarnGb}GB 이상 권장 — 설치에 약 15GB)`, hint };
  return { level: 'ok', label: '디스크', detail: `남은 공간 ${gb.toFixed(0)}GB` };
}

/** Docker 엔진이 쓸 수 있는 공간 (Docker Desktop 은 맥 공간과 따로 "Disk usage limit" 이 있다) */
export function judgeDockerDisk(dfOut: string, code: number): Check {
  const label = 'Docker 디스크';
  const gb = code === 0 ? availGb(dfOut) : NaN;
  const hint = 'Docker Desktop → Settings → VM resources → Advanced → Disk usage limit 늘리기 → Apply, 또는 안 쓰는 이미지 정리: docker system prune -a';
  if (!Number.isFinite(gb)) return { level: 'warn', label, detail: '확인 못 함 (busybox 이미지를 못 받았을 수 있음)' };
  if (gb < DISK_NEED.dockerFailGb) return { level: 'fail', label, detail: `Docker 남은 공간 ${gb.toFixed(1)}GB — 이미지 빌드에 ${DISK_NEED.dockerFailGb}GB 이상 필요`, hint };
  if (gb < DISK_NEED.dockerWarnGb) return { level: 'warn', label, detail: `Docker 남은 공간 ${gb.toFixed(1)}GB (${DISK_NEED.dockerWarnGb}GB 이상 권장)`, hint };
  return { level: 'ok', label, detail: `Docker 남은 공간 ${gb.toFixed(0)}GB` };
}

export function detectPlatform(platform = process.platform, procVersion?: string): { os: 'macos' | 'linux' | 'wsl' | 'other'; label: string } {
  if (platform === 'darwin') return { os: 'macos', label: 'macOS' };
  if (platform === 'linux') {
    const v = procVersion ?? (existsSync('/proc/version') ? readFileSync('/proc/version', 'utf8') : '');
    return /microsoft|wsl/i.test(v) ? { os: 'wsl', label: 'Linux (WSL2)' } : { os: 'linux', label: 'Linux' };
  }
  return { os: 'other', label: platform };
}

async function tool(run: Runner, label: string, cmd: string, args: string[], need: 'required' | 'optional', hint: string): Promise<Check> {
  const r = await run(cmd, args, { timeoutMs: 15_000 });
  if (r.code !== 0) return { level: need === 'required' ? 'fail' : 'warn', label, detail: r.code === 127 ? '없음' : `실행 실패 (${r.code})`, hint };
  return { level: 'ok', label, detail: (r.stdout || r.stderr).trim().split('\n')[0]!.slice(0, 80) };
}

/** 나노클로 설치 마법사가 받는 Node 최소값 (setup/lib/node-version.sh, 고정 커밋 기준) — 줄마다 다름 */
export const NANOCLAW_NODE_MINIMUMS = ['22.23.4', '24.22.1', '26.12.1'] as const;

export function nanoclawNodeOk(version: string): boolean {
  const m = version.replace(/^v/, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false; // 시험판(-rc 등)은 안 받음
  const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const newest = Number(NANOCLAW_NODE_MINIMUMS.at(-1)!.split('.')[0]);
  if (maj > newest) return true;
  const line = NANOCLAW_NODE_MINIMUMS.find((x) => Number(x.split('.')[0]) === maj);
  if (!line) return false; // 23·25 같은 홀수 줄, 22 미만
  const [, lmin, lpat] = line.split('.').map(Number) as [number, number, number];
  return min > lmin || (min === lmin && pat >= lpat);
}

export function judgeNode(version: string): Check {
  if (!nodeVersionOk(version)) return { level: 'fail', label: 'Node', detail: `${version} (22.18 이상 필요)`, hint: 'nvm install 22 && nvm alias default 22' };
  if (!nanoclawNodeOk(version)) {
    return { level: 'fail', label: 'Node', detail: `${version} — 나노클로 설치 마법사는 ${NANOCLAW_NODE_MINIMUMS.join(' / ')} 이상만 받음`, hint: 'nvm install 22 && nvm alias default 22 (집 맥과 같은 22 줄 권장, 지금 Node는 지우지 않아도 됨)' };
  }
  const major = Number(version.replace(/^v/, '').split('.')[0]);
  return major === 22
    ? { level: 'ok', label: 'Node', detail: version }
    : { level: 'warn', label: 'Node', detail: `${version} — 동작은 하지만 집 맥(22)과 다름`, hint: 'nvm install 22 && nvm alias default 22 권장' };
}

// ---------- Linux·WSL2 전용 판정 (S-4) ----------

/** PID 1 이 systemd 인지 — naru-exec·나노클로를 systemd 사용자 서비스로 띄우므로 필요 */
export function judgeSystemdHost(pid1: string, userBusOk: boolean, osKind: 'linux' | 'wsl'): Check {
  const label = 'systemd';
  const fix = osKind === 'wsl' ? '/etc/wsl.conf 에 [boot] systemd=true → Windows PowerShell 에서 wsl --shutdown → 다시 열기 (scripts/bootstrap-wsl.sh 가 해 줌)' : 'systemd 를 쓰는 배포판에서 실행';
  if (pid1.trim() !== 'systemd') return { level: 'fail', label, detail: `PID 1 이 ${pid1.trim() || '?'} (systemd 아님)`, hint: fix };
  if (!userBusOk) return { level: 'fail', label, detail: 'systemctl --user 가 안 됨 (사용자 세션 없음)', hint: '로그인 셸에서 다시 (sudo su 로 바꾼 셸이 아님)' };
  return { level: 'ok', label, detail: 'PID 1 systemd, systemctl --user 됨' };
}

/** WSL 네트워크 모드 — mirrored 면 Windows·WSL 의 127.0.0.1 이 같아 Docker Desktop 컨테이너가 naru-exec(127.0.0.1:8790)에 닿는다 */
export function judgeWslNetworking(out: string, code: number): Check {
  const label = 'WSL 네트워크';
  const mode = out.trim().toLowerCase();
  if (code !== 0 || !mode) return { level: 'warn', label, detail: '모드를 모름 (wslinfo 없음 — WSL 이 오래됨)', hint: 'PowerShell: wsl --update, 그리고 %UserProfile%\\.wslconfig 에 [wsl2] networkingMode=mirrored' };
  if (mode === 'mirrored') return { level: 'ok', label, detail: 'mirrored' };
  return { level: 'warn', label, detail: `${mode} — n8n(컨테이너)이 naru-exec(127.0.0.1)에 못 닿을 수 있음`, hint: '%UserProfile%\\.wslconfig 에 [wsl2] networkingMode=mirrored → wsl --shutdown (doctor 의 "n8n → naru-exec" 줄로 확인)' };
}

/** Docker 가 Docker Desktop 인지 (맥과 같은 host.docker.internal 동작을 기대하는 구성) */
export function judgeDockerFlavor(osname: string, osKind: 'linux' | 'wsl'): Check {
  const label = 'Docker 종류';
  if (/Docker Desktop/i.test(osname)) return { level: 'ok', label, detail: `Docker Desktop (${osname})` };
  return { level: 'warn', label, detail: `${osname || '?'} — Docker Desktop 아님 (시험 안 한 구성)`, hint: osKind === 'wsl' ? 'Windows 에 Docker Desktop(WSL2 백엔드)을 설치하고 Settings → Resources → WSL integration 에서 이 배포판을 켠다. 배포판 안 docker-ce 는 n8n → naru-exec(127.0.0.1) 이 안 닿음' : 'Docker Engine 이면 n8n 이 127.0.0.1 의 naru-exec 에 못 닿는다 — Docker Desktop for Linux 권장' };
}

/** 저장소 위치 — /mnt/c 같은 Windows 드라이브는 느리고 권한·줄바꿈이 달라 쓰지 않는다 */
export function judgeRepoLocation(repoRoot: string): Check {
  if (/^\/mnt\/[a-z]\//i.test(repoRoot)) return { level: 'fail', label: '저장소 위치', detail: `${repoRoot} (Windows 드라이브)`, hint: 'WSL 리눅스 쪽 홈에 clone: cd ~ && git clone … naru-ai (나노클로도 ~/nanoclaw)' };
  return { level: 'ok', label: '저장소 위치', detail: repoRoot };
}

export async function preflight(repoRoot: string, run: Runner = defaultRun): Promise<Check[]> {
  const checks: Check[] = [];
  const plat = detectPlatform();
  checks.push(plat.os === 'other'
    ? { level: 'fail', label: 'OS', detail: `${plat.label} — macOS 또는 리눅스(Windows는 WSL2 안에서)만` }
    : { level: 'ok', label: 'OS', detail: `${plat.label}, ${os.arch()}${plat.os === 'macos' && os.arch() === 'x64' ? ' (Intel: Node는 미리 빌드된 것으로, Homebrew 소스 빌드 피함)' : ''}` });
  checks.push(judgeNode(process.version));
  if (plat.os === 'linux' || plat.os === 'wsl') {
    const pid1 = await run('ps', ['-p', '1', '-o', 'comm=']);
    const bus = await run('systemctl', ['--user', 'show-environment']);
    checks.push(judgeSystemdHost(pid1.stdout, bus.code === 0, plat.os));
    checks.push(judgeRepoLocation(repoRoot));
    if (plat.os === 'wsl') {
      const nm = await run('wslinfo', ['--networking-mode']);
      checks.push(judgeWslNetworking(nm.stdout, nm.code));
    }
  }
  checks.push(await tool(run, 'git', 'git', ['--version'], 'required', plat.os === 'macos' ? 'xcode-select --install' : 'sudo apt install git'));
  checks.push(await tool(run, 'curl', 'curl', ['--version'], 'required', '바깥 주소 확인에 필요'));
  const dv = await tool(run, 'Docker CLI', 'docker', ['--version'], 'required', plat.os === 'macos' ? 'Docker Desktop 설치' : 'Docker Desktop(WSL 통합 켜기) 또는 Docker Engine');
  checks.push(dv);
  if (dv.level === 'ok') {
    const info = await run('docker', ['info', '--format', '{{.ServerVersion}}|{{.OperatingSystem}}|{{.MemTotal}}']);
    if (info.code !== 0) checks.push({ level: 'fail', label: 'Docker 엔진', detail: '응답 없음', hint: plat.os === 'macos' ? 'Docker Desktop 실행' : plat.os === 'wsl' ? 'Windows의 Docker Desktop 실행 → Settings → Resources → WSL integration 에서 이 배포판 켜기' : 'sudo systemctl start docker, 사용자를 docker 그룹에' });
    else {
      const [ver, osname, mem] = info.stdout.trim().split('|');
      const memGb = Number(mem) / 1024 ** 3;
      checks.push({ level: memGb && memGb < 4 ? 'warn' : 'ok', label: 'Docker 엔진', detail: `${ver}, ${osname}${memGb ? `, 메모리 ${memGb.toFixed(1)}GB` : ''}${memGb && memGb < 4 ? ' (4GB 이상 권장)' : ''}` });
      if (plat.os === 'linux' || plat.os === 'wsl') checks.push(judgeDockerFlavor(osname ?? '', plat.os));
      // Docker 안 남은 공간: 아주 작은 busybox 로 df (네트워크 없이, 끝나면 지움)
      const ddf = await run('docker', ['run', '--rm', '--network', 'none', 'busybox:1.37', 'df', '-k', '/'], { timeoutMs: 120_000 });
      checks.push(judgeDockerDisk(ddf.stdout, ddf.code));
    }
    checks.push(await tool(run, 'docker compose', 'docker', ['compose', 'version', '--short'], 'required', 'Docker Desktop 최신으로'));
  }
  checks.push(await tool(run, 'pnpm', 'pnpm', ['--version'], 'optional', '나노클로 설치가 쓴다 (corepack enable 또는 npm i -g pnpm)'));
  checks.push(await tool(run, 'jq', 'jq', ['--version'], 'optional', plat.os === 'macos' ? 'brew install jq' : 'sudo apt install jq'));
  checks.push(await tool(run, 'gitleaks', 'gitleaks', ['version'], 'optional', 'naru-ai 커밋 훅 (커밋할 PC만)'));
  const df = await run('df', ['-k', os.homedir()]);
  checks.push(df.code === 0 ? judgeDisk(df.stdout) : { level: 'warn', label: '디스크', detail: '확인 못 함' });
  const proxy = ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy'].find((k) => process.env[k]);
  checks.push({ level: 'info', label: '프록시', detail: proxy ? `${proxy} 설정됨 (curl 은 이것을 따름. Docker·n8n 컨테이너에도 따로 설정 필요할 수 있음)` : '환경 변수 없음' });

  // 바깥 주소 (+ 뉴스 피드 호스트)
  const targets = [...TARGETS];
  try {
    const src = JSON.parse(await readFile(path.join(repoRoot, 'config/briefing-sources.json'), 'utf8')) as { news?: { categories?: Record<string, { feeds?: { url?: string }[] }> } };
    const feeds = Object.values(src.news?.categories ?? {}).flatMap((c) => c.feeds ?? []);
    const hosts = new Set(feeds.map((f) => { try { return new URL(f.url ?? '').origin; } catch { return ''; } }).filter(Boolean));
    for (const h of hosts) targets.push({ label: `뉴스 ${new URL(h).hostname}`, url: h, need: 'optional', why: '뉴스 도구' });
  } catch { /* 설정이 없으면 건너뜀 */ }
  const results = await Promise.all(targets.map(async (t) => {
    const r = await run('curl', ['-sS', '-o', '/dev/null', '-w', '%{http_code} %{time_total}', '--max-time', '10', '-I', t.url], { timeoutMs: 15_000 });
    return judgeReach(t, r.code, r.stdout, r.stderr);
  }));
  checks.push(...results);
  return checks;
}

export async function preflightMain(repoRoot: string, args: string[]) {
  if (args.length) throw new UsageError(`알 수 없는 옵션: ${args.join(' ')}`);
  const s = summarize(await preflight(repoRoot));
  console.log(s.text);
  if (s.failed) process.exitCode = 1;
}
