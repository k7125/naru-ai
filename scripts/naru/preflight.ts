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

export function judgeDisk(dfOut: string): Check {
  const line = dfOut.trim().split('\n').pop() ?? '';
  const availKb = Number(line.split(/\s+/)[3]);
  if (!Number.isFinite(availKb)) return { level: 'warn', label: '디스크', detail: '확인 못 함' };
  const gb = availKb / 1024 / 1024;
  if (gb < 10) return { level: 'fail', label: '디스크', detail: `남은 공간 ${gb.toFixed(1)}GB (이미지·빌드에 10GB 이상 필요)` };
  if (gb < 20) return { level: 'warn', label: '디스크', detail: `남은 공간 ${gb.toFixed(1)}GB (20GB 이상 권장)` };
  return { level: 'ok', label: '디스크', detail: `남은 공간 ${gb.toFixed(0)}GB` };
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

export async function preflight(repoRoot: string, run: Runner = defaultRun): Promise<Check[]> {
  const checks: Check[] = [];
  const plat = detectPlatform();
  checks.push(plat.os === 'other'
    ? { level: 'fail', label: 'OS', detail: `${plat.label} — macOS 또는 리눅스(Windows는 WSL2 안에서)만` }
    : { level: 'ok', label: 'OS', detail: `${plat.label}, ${os.arch()}${plat.os === 'macos' && os.arch() === 'x64' ? ' (Intel: Node는 미리 빌드된 것으로, Homebrew 소스 빌드 피함)' : ''}` });
  checks.push(judgeNode(process.version));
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
