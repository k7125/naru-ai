// naru.ts install — 동료가 혼자 따라 하는 설치 (11/27, docs/install-colleague.md)
//
// node scripts/naru.ts install
//   1. 처음에 질문 몇 개 (PC 이름, Slack 연결 방식, 모델, 브리핑 템플릿, 동기화 레포) → ~/.naru/profile.json
//   2. 전체 단계를 한 번 보여 주고 yes 한 번
//   3. setup 단계를 차례로: 자동 단계는 바로, 사람 단계는 이 터미널에서 묻고 대신 한다
//      (n8n 계정·데이터 테이블, 캘린더 ID, 나노클로 받기·마법사, 공용 봇 연결 코드, 구글 클라이언트·로그인)
//   멈춰도 다시 install 하면 된 단계는 ✅ 로 지나간다.
//
// 안전장치: 이미 나루가 돌고 있는데 profile 에 name 이 없는 PC(= 집 맥, 시연 기준)에서는 돌지 않는다.
// 비밀값(API 키·토큰·비밀번호)은 출력하지 않는다. 숨김 입력으로 받아 .env·n8n·마법사로 바로 넘긴다.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, rename, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Runner, defaultRun, findNanoclawService } from './doctor.ts';
import { hostOs, requireHost } from './platform.ts';
import { type IO, askValue, choose, terminalIO, withSpinner, yesNo } from './prompt.ts';
import { DISK_NEED_TEXT, judgeDisk, judgeDockerDisk } from './preflight.ts';
import { KEYS, type Profile, readProfileSync, validateProfile, profileFile } from './profile.ts';
import { type InstallConfig, loadInstallConfig, runSetup } from './setup.ts';
import { UsageError, execServiceLoaded, execServiceRestart } from './service.ts';

const expandHome = (p: string, home = os.homedir()) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);
const tildify = (p: string, home = os.homedir()) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);

// ---------- 순수 함수 (시험 대상) ----------

/** 호스트 이름 → profile name 형식 (영문 소문자·숫자·-) */
export function defaultPcName(hostname: string): string {
  const s = hostname.replace(/\.local$/i, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32);
  return KEYS.name.re.test(s) ? s : 'my-mac';
}

/** 레포 폴더(root 기준, 'ncms/ncms-admin-api' 처럼 한 단계 아래일 수 있음) → naru-exec 레포 이름 (소문자·숫자·._-, 마지막 폴더 이름) */
export function repoNameOf(dir: string): string {
  return (dir.split('/').filter(Boolean).pop() ?? dir).toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[^a-z0-9]+/, '').slice(0, 64) || 'repo';
}

/** 로컬 브랜치 중 나루가 ff 해도 되는 것만 (feature 브랜치는 사람이 — 11/14 sync_repos 기본 규칙) */
export const SYNC_BRANCHES = ['main', 'master', 'develop', 'dev', 'stage', 'stg', 'staging'];
export function updateLocalOf(localBranches: string[]): string[] {
  return SYNC_BRANCHES.filter((b) => localBranches.includes(b));
}

export interface RepoPick { dir: string; branches: string[] }

/** ~/.naru/repos.json 내용. 커밋 제목은 기본으로 내보내지 않는다 (회사 맥 11/26 결정과 같게) */
/** localFiles: true 면 git에 없는 로컬 파일(설정 파일 등)이 있어도 체크아웃된 브랜치를 동기화 (12/11, naru-exec localFiles ignore-untracked) */
export function reposConfigFor(root: string, picks: RepoPick[], commitSubjects: boolean, ignoreUntracked = false): Record<string, unknown> {
  const repos: Record<string, unknown> = {};
  const used = new Set<string>();
  picks.forEach((p, i) => {
    let name = repoNameOf(p.dir);
    for (let k = 2; used.has(name); k++) name = `${repoNameOf(p.dir).slice(0, 60)}-${k}`;
    used.add(name);
    repos[name] = { dir: p.dir, updateLocal: p.branches, default: i < 5, ...(commitSubjects ? {} : { commitSubjects: false }), ...(ignoreUntracked ? { localFiles: 'ignore-untracked' } : {}) };
  });
  return { root, timeouts: { fetchSec: 60, localSec: 15, totalSec: 300 }, repos };
}

/** "1,3,5" / "1-3" / "all" → 0부터 번호 */
export function parsePicks(v: string, n: number): number[] | string {
  const t = v.trim().toLowerCase();
  if (t === 'all' || t === '전부' || t === '') return [...Array(n).keys()];
  const out = new Set<number>();
  for (const part of t.split(/[,\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return `"${part}" — 번호, 1-3, all 중 하나`;
    const a = Number(m[1]); const b = Number(m[2] ?? m[1]);
    if (a < 1 || b > n || a > b) return `1~${n} 사이`;
    for (let i = a; i <= b; i++) out.add(i - 1);
  }
  return [...out].sort((x, y) => x - y);
}

/** 이미 나루가 돌고 있는 PC 인지 (집 맥 보호) */
export function looksInstalled(x: { n8nContainer: boolean; execAgent: boolean; nanoclawService: boolean }): boolean {
  return x.n8nContainer || x.execAgent || x.nanoclawService;
}

// ---------- 질문 ----------

/** 건너뛸 폴더 (레포를 찾을 때 들어가지 않음) */
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'target', 'out', 'vendor', 'Library']);

/**
 * root 바로 아래 레포 + 레포가 아닌 폴더는 한 단계 더 (예: ~/IdeaProjects/ncms/ncms-admin-api, 11/28 회사 맥).
 * 고를 수 있는 것: origin 이 있고, 로컬 브랜치 중 SYNC_BRANCHES 가 하나라도 있는 레포
 */
async function scanRepos(run: Runner, root: string): Promise<RepoPick[]> {
  const abs = expandHome(root);
  const out: RepoPick[] = [];
  const isDir = async (p: string) => { try { return (await stat(p)).isDirectory(); } catch { return false; } };
  const consider = async (rel: string) => {
    const p = path.join(abs, rel);
    if ((await run('git', ['-C', p, 'remote', 'get-url', 'origin'])).code !== 0) return; // 동기화는 origin 에서 fetch
    const r = await run('git', ['-C', p, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/']);
    const branches = updateLocalOf(r.stdout.split('\n').map((x) => x.trim()).filter(Boolean));
    if (branches.length) out.push({ dir: rel, branches });
  };
  for (const d of (await readdir(abs)).sort()) {
    if (out.length >= 50) break;
    if (d.startsWith('.') || SKIP_DIRS.has(d) || !(await isDir(path.join(abs, d)))) continue;
    if (existsSync(path.join(abs, d, '.git'))) { await consider(d); continue; }
    let inner: string[] = [];
    try { inner = (await readdir(path.join(abs, d))).sort(); } catch { continue; }
    for (const e of inner.slice(0, 200)) {
      if (out.length >= 50) break;
      if (e.startsWith('.') || SKIP_DIRS.has(e)) continue;
      if (existsSync(path.join(abs, d, e, '.git'))) await consider(`${d}/${e}`);
    }
  }
  return out;
}

// 브리핑 시작 모양 — 내용은 naru/briefing/templates/*.json 과 맞춘다 (12/1 동료 의견: basic·developer·full 차이가 모호)
export const BRIEFING_TEMPLATE_QUESTION = [
  '',
  '아침 브리핑(평일 08:30, 나루가 Slack DM으로 보냄)에 무엇을 넣을까요?',
  '  셋 다 들어가는 것: 날씨 · 오늘 일정 · 먼저 볼 메일 · 오늘의 제안 한 줄',
  '  설치 뒤에도 나루에게 "브리핑에 점심 메뉴 빼줘", "개발자 템플릿으로 바꿔줘"처럼 말하면 바뀌어요',
].join('\n');
export const BRIEFING_TEMPLATE_CHOICES: { value: 'basic' | 'developer' | 'full'; label: string }[] = [
  { value: 'basic', label: '기본 — 가장 짧게, 처음 써 보는 분\n       + 뉴스 헤드라인 2개   (나머지 메일·소스 동기화·점심 메뉴는 없음)' },
  { value: 'developer', label: '개발자 — 업무 레포를 등록하는 분\n       + 리뷰 요청·빌드 실패·장애 메일을 맨 먼저 · 나머지 메일 요약\n       + 소스 동기화 결과 (다음 질문에서 고르는 레포의 브랜치별 새 커밋 수)\n       + IT 뉴스 2개·일반 1개   (점심 메뉴는 없음)' },
  { value: 'full', label: '전체 — 시연 브리핑 그대로, 가장 길어요\n       + 나머지 메일 요약 · 소스 동기화 결과 · 점심 메뉴(시연용 가짜 식단표)\n       + 일반 뉴스 2개·IT 뉴스 2개' },
];

async function askRepos(io: IO, run: Runner, profile: Profile): Promise<void> {
  const how = await choose(io, '\n동기화할 git 레포 ("레포 동기화해줘" — fetch 후 main·dev 같은 브랜치만 앞으로, 작업 중인 브랜치는 안 건드림):', [
    { value: 'work', label: '내 업무 레포 고르기 (한 폴더 아래 clone 해 둔 레포들)' },
    { value: 'demo', label: '시연용 가짜 레포 3개 (GitHub k7125 시연 레포 접근 권한 필요)' },
  ]);
  if (how === 'demo') { delete profile.reposConfig; return; }
  for (let tries = 0; tries < 3; tries++) {
    const root = await askValue(io, '  레포들이 들어 있는 폴더', { def: existsSync(expandHome('~/IdeaProjects')) ? '~/IdeaProjects' : '~/work', check: (v) => (existsSync(expandHome(v)) ? undefined : '폴더가 없음') });
    const found = await scanRepos(run, root);
    if (!found.length) { io.print(`  ⚠️ ${root} 아래(한 단계 안쪽 폴더까지)에 origin 이 있고 main·master·develop·dev·stage·stg 중 로컬 브랜치가 있는 git 레포가 없습니다. 다른 폴더를 적어 주세요`); continue; }
    io.print(`  찾은 레포 ${found.length}개:`);
    found.forEach((f, i) => io.print(`    ${i + 1}) ${f.dir}   (${f.branches.join(', ')})`));
    let picks: number[] = [];
    await askValue(io, '  동기화할 번호 (예: 1,3 또는 1-4, 엔터 = 전부)', { def: 'all', check: (v) => { const r = parsePicks(v, found.length); if (typeof r === 'string') return r; picks = r; return undefined; } });
    const subjects = await yesNo(io, '  새 커밋 제목도 나루(Slack·AI 모델)에 보낼까요? 아니면 개수·상태만', false);
    const localOk = await yesNo(io, '  git에 없는 내 로컬 파일(설정 파일 등)이 있어도 동기화할까요? (받아올 파일과 이름이 겹치면 git이 알아서 멈춤)', true);
    const file = expandHome('~/.naru/repos.json');
    await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const cfg = reposConfigFor(tildify(expandHome(root)), picks.map((i) => found[i]!), subjects, localOk);
    await writeFile(`${file}.tmp`, `${JSON.stringify(cfg, null, 2)}\n`, { mode: 0o600 });
    await rename(`${file}.tmp`, file);
    profile.reposConfig = '~/.naru/repos.json';
    io.print(`  → ~/.naru/repos.json (${picks.length}개, 저장소 밖 — 나중에 직접 고쳐도 됨)`);
    return;
  }
  throw new UsageError('동기화할 레포를 못 골랐습니다 — 다시 install');
}

/** install 처음 질문. 이미 있는 값은 기본값으로 */
export async function askProfile(io: IO, repoRoot: string, current: Profile, inst: InstallConfig, run: Runner = defaultRun): Promise<Profile> {
  void repoRoot;
  const p: Profile = { ...current };
  p.name = await askValue(io, '이 PC 이름 (영문 소문자·숫자·-)', { def: p.name ?? defaultPcName(os.hostname()), check: (v) => (KEYS.name.re.test(v) ? undefined : KEYS.name.hint) });
  p.slackMode = await choose(io, '\nSlack 연결:', [
    { value: 'shared', label: `회사 Slack 공용 봇 "${inst.sharedBotName}" (Slack 앱을 따로 안 만듦 — 동료는 이것)` },
    { value: 'personal', label: '이 PC 전용 Slack 앱을 새로 만들기 (naru-dev 등, 관리자용)' },
  ], p.slackMode === 'personal' ? 2 : 1);
  if (p.slackMode === 'shared') p.relayUrl = p.relayUrl ?? inst.relayUrl;
  p.provider = await choose(io, '\nAI 모델 (받은 API 키 종류):', [
    { value: 'claude', label: 'Claude (Anthropic 키 sk-ant-…) — 회사 유선랜에서는 안 됨, 회사 Wi-Fi 에서' },
    { value: 'gemini', label: 'Gemini (Google AI Studio 키) — 회사 유선랜에서도 됨' },
  ], p.provider === 'gemini' ? 2 : 1);
  if (p.provider === 'gemini') p.geminiModel = p.geminiModel ?? inst.geminiModel;
  else delete p.geminiModel;
  p.briefingTemplate = await choose(io, BRIEFING_TEMPLATE_QUESTION, BRIEFING_TEMPLATE_CHOICES, p.briefingTemplate === 'developer' ? 2 : p.briefingTemplate === 'full' ? 3 : 1);
  await askRepos(io, run, p);
  const v = validateProfile(p);
  const f = profileFile();
  await mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
  await writeFile(`${f}.tmp`, `${JSON.stringify(v, null, 2)}\n`, { mode: 0o600 });
  await rename(`${f}.tmp`, f);
  return v;
}

// ---------- 실행 ----------

/** 회사 인증서를 넣은 새 프로세스로 이어서 (Node 는 NODE_EXTRA_CA_CERTS 를 시작할 때만 읽음) */
function continueWithCa(repoRoot: string, caCert: string): number {
  const r = spawnSync(process.execPath, [path.join(repoRoot, 'scripts/naru.ts'), 'install', '--continue'], { stdio: 'inherit', env: { ...process.env, NODE_EXTRA_CA_CERTS: expandHome(caCert) } });
  return r.status ?? 1;
}

/** naru.ts install repos — 동기화 레포만 다시 고르기 (설치한 뒤 레포를 늘리거나 줄일 때, 11/28) */
async function reposOnly(repoRoot: string, run: Runner, io: IO) {
  const prof = readProfileSync();
  if (!prof.name) throw new UsageError('profile 에 name 이 없습니다 (집 맥은 config/repos.demo.json 을 씀) — 설치한 PC 에서만');
  await askRepos(io, run, prof);
  const v = validateProfile(prof);
  const f = profileFile();
  await writeFile(`${f}.tmp`, `${JSON.stringify(v, null, 2)}\n`, { mode: 0o600 });
  await rename(`${f}.tmp`, f);
  io.print('\n이어서 naru-exec 에 새 목록을 넣습니다 (.env 경로 확인 → 다시 시작)');
  await runSetup(repoRoot, { statusOnly: false, yes: true, io, skipDoctor: true }, run, io.print);
  const r = await execServiceRestart(run);
  io.print(r.code === 0 ? '  ✅ naru-exec 다시 시작 — Slack 에서 "레포 동기화해줘"' : '  ⚠️ naru-exec 다시 시작 실패: node scripts/naru.ts service restart');
}

/** 맥·Docker 남은 공간. 모자라면 무엇을 하면 되는지 보여 주고 false */
export async function diskReady(run: Runner, io: IO): Promise<boolean> {
  const checks = [];
  const df = await run('df', ['-k', os.homedir()]);
  if (df.code === 0) checks.push(judgeDisk(df.stdout));
  if ((await run('docker', ['info', '--format', '{{.ServerVersion}}'])).code === 0) {
    const ddf = await withSpinner('Docker 남은 공간 확인 중', () => run('docker', ['run', '--rm', '--network', 'none', 'busybox:1.37', 'df', '-k', '/'], { timeoutMs: 120_000 }));
    checks.push(judgeDockerDisk(ddf.stdout, ddf.code));
  }
  const bad = checks.filter((c) => c.level === 'fail');
  for (const c of checks.filter((x) => x.level !== 'ok')) io.print(`${c.level === 'fail' ? '❌' : '⚠️'} ${c.label}: ${c.detail}${c.hint ? `\n   → ${c.hint}` : ''}`);
  if (bad.length) io.print('\n공간을 비운 뒤 같은 명령(node scripts/naru.ts install)을 다시 쳐 주세요.');
  else if (checks.some((c) => c.level === 'warn')) io.print('  (설치는 계속해요. 중간에 "no space left on device"가 나오면 공간을 비우고 같은 명령을 다시)\n');
  return bad.length === 0;
}

export async function installMain(repoRoot: string, args: string[], run: Runner = defaultRun, io: IO = terminalIO) {
  if (args[0] === 'repos' && args.length === 1) return reposOnly(repoRoot, run, io);
  const cont = args.includes('--continue');
  if (args.some((a) => a !== '--continue')) throw new UsageError('사용법: node scripts/naru.ts install   (질문에 답하면 끝까지 이어서 함. 멈추면 다시 같은 명령)\n        node scripts/naru.ts install repos   (동기화 레포만 다시 고르기)');
  requireHost();
  const prof = readProfileSync();
  if (prof.caCert && !process.env.NODE_EXTRA_CA_CERTS) { process.exitCode = continueWithCa(repoRoot, prof.caCert); return; }
  if (!prof.name) {
    const installed = looksInstalled({
      n8nContainer: (await run('docker', ['inspect', 'naru-n8n', '--format', '{{.Name}}'])).code === 0,
      execAgent: await execServiceLoaded(run),
      nanoclawService: !!(await findNanoclawService(run)),
    });
    if (installed) throw new UsageError('이 PC 는 이미 나루가 돌고 있는데 profile(~/.naru/profile.json)에 name 이 없습니다 — 집 맥(시연 기준)으로 보고 install 을 하지 않습니다.\n  설치 시험한 PC를 다시 설치하려면 먼저: node scripts/naru.ts uninstall --yes --all --keep-profile');
  }
  const inst = await loadInstallConfig(repoRoot);
  if (!cont) io.print([
    `나루 설치 (${hostOs() === 'macos' ? 'macOS' : hostOs() === 'wsl' ? 'Windows WSL2' : 'Linux'}) — 30분쯤 걸려요. 대부분은 기다리는 시간이고, 손으로 할 일은 아래 넷뿐이에요:`,
    '  1. 처음 질문 몇 개',
    '  2. 나노클로 설치 마법사에서 AI 키 붙여 넣기',
    `  3. 회사 Slack "${inst.sharedBotName}" DM 에 \`연결\` → 코드 붙여 넣기, 그리고 \`안녕\` 한 번`,
    '  4. 구글 캘린더 하나 만들기 + n8n 화면에서 구글 로그인 한 번',
    '준비물: 받은 AI 키, 구글 OAuth 클라이언트 ID·비밀번호, Docker Desktop 실행 중',
    `저장 공간: ${DISK_NEED_TEXT}`,
    '중간에 멈춰도 같은 명령을 다시 치면 된 단계는 건너뛰고 이어서 해요.',
    '',
  ].join('\n'));
  // 질문에 답하기 전에 공간부터 (12/1: 나노클로 이미지 빌드 중 공간 부족으로 실패)
  if (!cont && !(await diskReady(run, io))) { process.exitCode = 1; return; }
  if (!prof.name) await askProfile(io, repoRoot, prof, inst, run);
  else if (!cont) io.print(`이어서 설치: PC ${prof.name}, Slack ${prof.slackMode ?? 'personal'}, 모델 ${prof.provider ?? 'claude'} (바꾸려면 ~/.naru/profile.json 을 지우고 다시)\n`);

  if (!cont) {
    io.print('지금 상태:');
    await runSetup(repoRoot, { statusOnly: true, yes: false }, run, io.print);
    io.print('');
    if (!(await yesNo(io, '⬜ 단계를 차례로 진행할까요?'))) { io.print('그만둠'); return; }
    io.print('');
  }
  const r = await runSetup(repoRoot, { statusOnly: false, yes: true, io }, run, io.print);
  if (r.restartWithCa) {
    const ca = readProfileSync().caCert;
    if (ca) { process.exitCode = continueWithCa(repoRoot, ca); return; }
  }
  if (!r.allDone) process.exitCode = 1;
  else io.print('\n✅ 설치 끝. 문제가 있으면 node scripts/naru.ts doctor --mcp 결과를 담당자께 보내 주세요 (비밀값은 안 나옴)');
}
