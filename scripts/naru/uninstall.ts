// naru.ts uninstall — 설치 시험한 PC에서 나루 지우기 (로드맵 2-B, docs/setup.md "지우기")
//
// node scripts/naru.ts uninstall            지울 목록만 보여 줌 (아무것도 안 바꿈)
// node scripts/naru.ts uninstall --yes      실제로 지움
// node scripts/naru.ts uninstall --yes --all  + n8n 데이터 볼륨·이미지, ~/naru-backups, 시연 레포 폴더
// --keep-profile: ~/.naru 의 profile.json·repos.json·corp-ca.pem 은 남긴다 (다시 install 할 때 질문·레포 목록을 안 거치게, 11/27)
//
// 원칙
// - 집 맥(시연 기준)에서는 돌지 않는다: profile 에 name 이 없으면 멈춘다 (setup 과 같은 안전장치)
// - 업무 레포(profile.reposConfig 의 root)는 절대 건드리지 않는다
// - 나노클로는 나노클로 자체 제거기(bash nanoclaw.sh --uninstall)에 맡긴다. 그 제거기가 따로 목록을 보여 주고 확인을 받는다
// - 지금 실행 중인 ~/naru-ai 와 나노클로 checkout 폴더는 지우지 않고, 마지막에 지우는 명령만 보여 준다
// - 비밀값을 출력하지 않는다

import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { rm, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { type Runner, defaultRun } from './doctor.ts';
import { type Profile, readProfileSync } from './profile.ts';
import { UsageError, execService } from './service.ts';
import { caAgentExists, overrideFile, removeCa } from './corp-ca.ts';
import { hostPlatform, requireHost } from './platform.ts';

const expandHome = (p: string, home: string) => (p === '~' || p.startsWith('~/') ? path.join(home, p.slice(1)) : p);

export interface Inventory {
  home: string;
  repoRoot: string;
  profile: Profile;
  nanoclawDir: string;
  /** manager 가 'systemd' 면 plist 자리에 유닛 파일, target 은 유닛 이름 (리눅스·WSL2) */
  exec: { loaded: boolean; plist?: string; target: string; manager?: 'launchd' | 'systemd' };
  ca?: { agent: boolean; override: boolean };
  logDir?: string;
  n8n: { container: boolean; volumes: string[] };
  nanoclaw: { script?: string };
  snapImages: string[];
  naruDir?: string;
  backups?: string;
  demoRoot?: string;
  workRoot?: string;
  /** wake install 이 만든 것 (12/10): 붙잡기 LaunchAgent, pmset 반복 깨우기 예약 기록 */
  wake?: { holdPlist?: string; holdLoaded: boolean; target: string; recorded: boolean };
}

export type Action =
  | { kind: 'exec-service'; target: string; plist?: string; loaded: boolean; manager?: 'launchd' | 'systemd' }
  | { kind: 'ca-env' }
  | { kind: 'wake-hold'; plist?: string; target: string; loaded: boolean }
  | { kind: 'n8n-down'; volumes: boolean; images: boolean; volumeNames: string[] }
  | { kind: 'nanoclaw-uninstall'; dir: string; script: string }
  | { kind: 'rmi'; refs: string[] }
  | { kind: 'rm-path'; path: string; why: string }
  | { kind: 'naru-dir-keep'; dir: string; keep: string[] };

export interface Plan { actions: Action[]; kept: string[]; manual: string[]; leftover: string[] }

/** 지워도 되는 경로인지: 홈 안, 홈 자체 아님, 저장소·나노클로·업무 레포와 겹치지 않음 */
export function safeToDelete(p: string, inv: Pick<Inventory, 'home' | 'repoRoot' | 'nanoclawDir' | 'workRoot'>): boolean {
  const abs = path.resolve(p);
  const home = path.resolve(inv.home);
  if (!abs.startsWith(home + path.sep)) return false;
  const inside = (a: string, b: string) => a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep);
  for (const keep of [inv.repoRoot, inv.nanoclawDir, inv.workRoot].filter(Boolean) as string[]) {
    if (inside(abs, path.resolve(keep))) return false;
  }
  return true;
}

/** --keep-profile 일 때 ~/.naru 에서 남길 파일 (나머지 setup 기록·알림 설정·토큰 남은 것은 지운다) */
export const KEEP_FILES = ['profile.json', 'repos.json', 'corp-ca.pem'];

/** 다시 설치할 때 이 PC 에서 새로 생기는 값은 profile 에서 뺀다 (그룹·DM·공용 봇 연결은 새로 만들어짐) */
export const FRESH_KEYS = ['agentGroupId', 'groupFolder', 'destination', 'slackDmPlatformId', 'relayDmPlatformId', 'relayUserId', 'relayDestination', 'notifyVia'] as const;

export function buildPlan(inv: Inventory, opts: { all: boolean; keepProfile?: boolean }): Plan {
  const actions: Action[] = [];
  const kept: string[] = [];
  if (inv.exec.loaded || inv.exec.plist) actions.push({ kind: 'exec-service', target: inv.exec.target, plist: inv.exec.plist, loaded: inv.exec.loaded, ...(inv.exec.manager === 'systemd' ? { manager: 'systemd' as const } : {}) });
  if (inv.ca && (inv.ca.agent || inv.ca.override)) actions.push({ kind: 'ca-env' });
  if (inv.wake && (inv.wake.holdPlist || inv.wake.holdLoaded)) actions.push({ kind: 'wake-hold', plist: inv.wake.holdPlist, target: inv.wake.target, loaded: inv.wake.holdLoaded });
  if (inv.n8n.container || (opts.all && inv.n8n.volumes.length)) {
    actions.push({ kind: 'n8n-down', volumes: opts.all, images: opts.all, volumeNames: inv.n8n.volumes });
  }
  if (!opts.all && inv.n8n.volumes.length) kept.push(`n8n 데이터 볼륨 ${inv.n8n.volumes.join(', ')} (워크플로·자격 증명 — 지우려면 --all)`);
  if (inv.nanoclaw.script) actions.push({ kind: 'nanoclaw-uninstall', dir: inv.nanoclawDir, script: inv.nanoclaw.script });
  if (inv.snapImages.length) actions.push({ kind: 'rmi', refs: inv.snapImages });
  const rmPath = (p: string | undefined, why: string) => {
    if (!p) return;
    if (safeToDelete(p, inv)) actions.push({ kind: 'rm-path', path: p, why });
    else kept.push(`${p} (${why} — 저장소·나노클로·업무 레포와 겹쳐 지우지 않음)`);
  };
  rmPath(inv.logDir, 'naru-exec 로그');
  if (opts.all) {
    rmPath(inv.backups, 'snapshot 백업');
    rmPath(inv.demoRoot, '시연 레포');
  } else {
    if (inv.backups) kept.push(`${inv.backups} (snapshot 백업 — 지우려면 --all)`);
    if (inv.demoRoot) kept.push(`${inv.demoRoot} (시연 레포 — 지우려면 --all)`);
  }
  if (opts.keepProfile && inv.naruDir) {
    actions.push({ kind: 'naru-dir-keep', dir: inv.naruDir, keep: KEEP_FILES });
    kept.push(`${inv.naruDir}/{${KEEP_FILES.join(',')}} (--keep-profile: 다시 install 할 때 그대로 씀, profile 에서 그룹·DM·공용 봇 값만 뺌)`);
  } else rmPath(inv.naruDir, 'PC별 설정 profile·repos.json·알림 설정·setup 기록 (맨 마지막)');
  if (inv.workRoot) kept.push(`${inv.workRoot} (업무 레포 — 나루는 건드리지 않음)`);

  const leftover = [`cd ~ && rm -rf ${inv.repoRoot}`];
  if (existsSync(inv.nanoclawDir)) leftover.unshift(`rm -rf ${inv.nanoclawDir}     # 나노클로 제거기가 남긴 checkout 이 있으면`);
  const shared = inv.profile.slackMode === 'shared';
  const manual = [
    shared
      ? '공용 봇: 회사 Slack 공용 봇 DM에 `연결 해제` (다시 설치할 거면 안 해도 됨 — 다시 연결하면 이전 연결은 자동으로 끊김)'
      : `이 PC용 Slack 앱: api.slack.com/apps → 그 앱 → Basic Information 맨 아래 Delete App`,
    `나루 데모 캘린더: calendar.google.com → 그 캘린더 설정 → 캘린더 삭제${inv.profile.calendarId ? ' (다시 설치할 거면 남겨 두고 --keep-profile)' : ' (profile 에 없으면 해당 없음)'}`,
    shared
      ? '구글 계정의 "앱 권한"(naru-ai): 다 쓴 뒤 myaccount.google.com → 보안 → 서드 파티 연결에서 삭제 (다시 설치할 거면 그대로)'
      : '구글 계정의 "앱 권한"(naru-ai) 은 철회하지 않는다 — 집 맥도 같은 OAuth 앱을 씀',
    '회사 맥용 Anthropic(·Gemini) 키를 따로 만들었다면 콘솔에서 그 키 삭제',
    'GitHub 로그인: gh auth logout -h github.com (필요하면)',
  ];
  if (inv.wake?.recorded) manual.unshift('깨우기 예약(pmset, sudo 필요라 자동으로 안 지움): 지우기 전에 node scripts/naru.ts wake remove, 이미 지웠으면 pmset -g sched 로 보고 sudo pmset repeat cancel (다른 반복 예약이 없을 때)');
  return { actions, kept, manual, leftover };
}

export function describe(a: Action): string {
  switch (a.kind) {
    case 'exec-service': return a.manager === 'systemd'
      ? `naru-exec 상시 서비스 내리기 (${a.loaded ? 'systemctl --user disable --now' : '등록 안 됨'}${a.plist ? ' + 유닛 파일 지우기' : ''})`
      : `naru-exec 상시 서비스 내리기 (${a.loaded ? 'launchctl bootout' : '등록 안 됨'}${a.plist ? ' + plist 지우기' : ''})`;
    case 'ca-env': return hostPlatform() === 'linux'
      ? '회사 인증서 설정 걷기 (environment.d naru-ca.conf, 나노클로 유닛 drop-in, 세션 NODE_EXTRA_CA_CERTS, docker-compose.override.yml)'
      : '회사 인증서 설정 걷기 (LaunchAgent com.naru-ai.ca-env, 세션 NODE_EXTRA_CA_CERTS, docker-compose.override.yml)';
    case 'wake-hold': return `깨어난 뒤 붙잡기 LaunchAgent 내리기 (com.naru-ai.wake-hold${a.loaded ? ' bootout' : ''}${a.plist ? ' + plist 지우기' : ''})`;
    case 'n8n-down': return `n8n 컨테이너 내리기 (docker compose down${a.volumes ? ` -v --rmi all: 데이터 볼륨 ${a.volumeNames.join(', ') || '-'}·이미지까지` : ', 데이터 볼륨은 남김'})`;
    case 'nanoclaw-uninstall': return `나노클로 자체 제거기 실행 (cd ${a.dir} && bash nanoclaw.sh --uninstall — 서비스·에이전트 컨테이너·이미지·ncl·OneCLI·데이터, 따로 목록과 확인)`;
    case 'rmi': return `snapshot 이 남긴 에이전트 이미지 태그 ${a.refs.length}개 (${a.refs.slice(0, 3).join(', ')}${a.refs.length > 3 ? ' …' : ''})`;
    case 'rm-path': return `지우기: ${a.path}  (${a.why})`;
    case 'naru-dir-keep': return `${a.dir} 정리: ${a.keep.join('·')} 만 남기고 지움 (setup 기록·알림 설정·남은 토큰 파일)`;
  }
}

// ---------- 살펴보기 ----------

export async function scan(repoRoot: string, run: Runner = defaultRun, home = os.homedir()): Promise<Inventory> {
  const profile = readProfileSync();
  const nanoclawDir = expandHome(profile.nanoclawDir ?? '~/nanoclaw', home);
  const ep = execService(undefined, home);
  const loaded = ep.manager === 'systemd'
    ? /LoadState=loaded/.test((await run('systemctl', ['--user', 'show', ep.target, '-p', 'LoadState'])).stdout)
    : (await run('launchctl', ['print', ep.target])).code === 0;
  const container = (await run('docker', ['inspect', 'naru-n8n', '--format', '{{.Name}}'])).code === 0;
  const vols = await run('docker', ['volume', 'ls', '--filter', 'label=com.docker.compose.volume=n8n_data', '--format', '{{.Name}}']);
  const imgs = await run('docker', ['images', '--format', '{{.Repository}}:{{.Tag}}']);
  const snapImages = imgs.code === 0
    ? imgs.stdout.split('\n').map((l) => l.trim()).filter((l) => /^nanoclaw-agent[^:]*:(naru-snap-|before-opencode)/.test(l))
    : [];
  let demoRoot: string | undefined;
  try {
    const demo = JSON.parse(readFileSync(path.join(repoRoot, 'config/repos.demo.json'), 'utf8')) as { root?: string };
    // root 는 ~/naru-demo-repos/sync — 그 위 폴더(push/ 포함)를 지운다
    const r = demo.root ? path.dirname(expandHome(demo.root, home)) : undefined;
    if (r && path.basename(r) === 'naru-demo-repos' && existsSync(r)) demoRoot = r;
  } catch { /* 없음 */ }
  let workRoot: string | undefined;
  if (profile.reposConfig) {
    try {
      const w = JSON.parse(readFileSync(expandHome(profile.reposConfig, home), 'utf8')) as { root?: string };
      if (w.root) workRoot = expandHome(w.root, home);
    } catch { /* 없음 */ }
  }
  const naruDir = path.join(home, '.naru');
  let wake: Inventory['wake'];
  if (ep.manager !== 'systemd') {
    const { holdPaths } = await import('./wake.ts');
    const hp = holdPaths(home);
    const holdLoaded = (await run('launchctl', ['print', hp.target])).code === 0;
    let recorded = false;
    try { recorded = !!(JSON.parse(readFileSync(path.join(naruDir, 'state.json'), 'utf8')) as { wake?: unknown }).wake; } catch { /* 없음 */ }
    if (holdLoaded || existsSync(hp.plist) || recorded) wake = { holdPlist: existsSync(hp.plist) ? hp.plist : undefined, holdLoaded, target: hp.target, recorded };
  }
  const backups = path.join(home, 'naru-backups');
  return {
    home, repoRoot, profile, nanoclawDir,
    exec: { loaded, plist: existsSync(ep.file) ? ep.file : undefined, target: ep.target, ...(ep.manager === 'systemd' ? { manager: 'systemd' as const } : {}) },
    ca: { agent: caAgentExists(home), override: existsSync(overrideFile(repoRoot)) },
    logDir: existsSync(ep.logDir) ? ep.logDir : undefined,
    n8n: { container, volumes: vols.code === 0 ? vols.stdout.split('\n').map((l) => l.trim()).filter(Boolean) : [] },
    nanoclaw: { script: existsSync(path.join(nanoclawDir, 'nanoclaw.sh')) ? path.join(nanoclawDir, 'nanoclaw.sh') : undefined },
    snapImages,
    naruDir: existsSync(naruDir) ? naruDir : undefined,
    backups: existsSync(backups) ? backups : undefined,
    demoRoot,
    workRoot,
    wake,
  };
}

// ---------- 실행 ----------

export type Interactive = (cmd: string, args: string[], cwd: string) => Promise<number>;
const defaultInteractive: Interactive = (cmd, args, cwd) => new Promise((resolve) => {
  const p = spawn(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, NANOCLAW_NO_DIAGNOSTICS: '1' } }); // 확인 질문은 이 터미널에서, 진단 전송은 끔
  p.on('exit', (code) => resolve(code ?? 1));
  p.on('error', () => resolve(127));
});

export async function execute(plan: Plan, inv: Inventory, run: Runner = defaultRun, interactive: Interactive = defaultInteractive, print: (s: string) => void = console.log): Promise<{ failed: number }> {
  let failed = 0;
  const done = (ok: boolean, s: string) => { if (!ok) failed++; print(`  ${ok ? '✅' : '❌'} ${s}`); };
  for (const a of plan.actions) {
    switch (a.kind) {
      case 'exec-service': {
        if (a.manager === 'systemd') {
          if (a.loaded) {
            const r = await run('systemctl', ['--user', 'disable', '--now', a.target]);
            done(r.code === 0, r.code === 0 ? 'naru-exec disable --now' : `naru-exec disable 실패: ${r.stderr.trim()}`);
          }
          if (a.plist) { await unlink(a.plist).catch(() => {}); done(!existsSync(a.plist), `유닛 파일 지움 ${a.plist}`); }
          await run('systemctl', ['--user', 'daemon-reload']);
          break;
        }
        if (a.loaded) {
          const r = await run('launchctl', ['bootout', a.target]);
          done(r.code === 0, r.code === 0 ? 'naru-exec bootout' : `naru-exec bootout 실패: ${r.stderr.trim()}`);
        }
        if (a.plist) { await unlink(a.plist).catch(() => {}); done(!existsSync(a.plist), `plist 지움 ${a.plist}`); }
        break;
      }
      case 'ca-env': {
        for (const l of await removeCa(run, inv.repoRoot, inv.home)) done(true, l);
        break;
      }
      case 'wake-hold': {
        if (a.loaded) {
          const r = await run('launchctl', ['bootout', a.target]);
          done(r.code === 0, r.code === 0 ? 'wake-hold bootout' : `wake-hold bootout 실패: ${r.stderr.trim()}`);
        }
        if (a.plist) { await unlink(a.plist).catch(() => {}); done(!existsSync(a.plist), `plist 지움 ${a.plist}`); }
        break;
      }
      case 'n8n-down': {
        const args = ['compose', 'down', ...(a.volumes ? ['-v', '--rmi', 'all'] : [])];
        const r = await run('docker', args, { cwd: inv.repoRoot, timeoutMs: 300_000 });
        done(r.code === 0, r.code === 0 ? `docker ${args.join(' ')}` : `docker ${args.join(' ')} 실패: ${(r.stderr || r.stdout).trim().split('\n').pop()}`);
        if (a.volumes) for (const v of a.volumeNames) await run('docker', ['volume', 'rm', v]); // compose 밖에서 만든 같은 이름 볼륨
        break;
      }
      case 'nanoclaw-uninstall': {
        print('');
        print('  --- 나노클로 제거기 (나노클로가 직접 묻는다) ---');
        const code = await interactive('bash', [a.script, '--uninstall'], a.dir);
        print('  --- 나노클로 제거기 끝 ---');
        done(code === 0, code === 0 ? '나노클로 제거' : `나노클로 제거기 종료 코드 ${code} — 위 내용을 보고, 다시 하려면: cd ${a.dir} && bash nanoclaw.sh --uninstall`);
        break;
      }
      case 'rmi': {
        const r = await run('docker', ['rmi', ...a.refs], { timeoutMs: 120_000 });
        done(r.code === 0, r.code === 0 ? `이미지 태그 ${a.refs.length}개 지움` : `일부 이미지 태그를 못 지움: ${(r.stderr || '').trim().split('\n').pop()}`);
        break;
      }
      case 'naru-dir-keep': {
        const { readdir, writeFile } = await import('node:fs/promises');
        for (const f of await readdir(a.dir)) if (!a.keep.includes(f)) await rm(path.join(a.dir, f), { recursive: true, force: true });
        const pf = path.join(a.dir, 'profile.json');
        if (existsSync(pf)) {
          const p = JSON.parse(readFileSync(pf, 'utf8')) as Record<string, unknown>;
          for (const k of FRESH_KEYS) delete p[k];
          await writeFile(pf, `${JSON.stringify(p, null, 2)}\n`, { mode: 0o600 });
        }
        done(true, `${a.dir}: ${a.keep.join('·')} 남김, profile 에서 그룹·DM·공용 봇 값 뺌`);
        break;
      }
      case 'rm-path': {
        if (!safeToDelete(a.path, inv)) { done(false, `지우지 않음(안전 확인 실패): ${a.path}`); break; }
        await rm(a.path, { recursive: true, force: true });
        done(!existsSync(a.path), `지움 ${a.path}`);
        break;
      }
    }
  }
  return { failed };
}

export function render(plan: Plan, dryRun: boolean): string[] {
  const out: string[] = [];
  out.push(dryRun ? '지울 것 (미리 보기 — 아무것도 안 바뀜):' : '지울 것:');
  if (!plan.actions.length) out.push('  (없음)');
  plan.actions.forEach((a, i) => out.push(`  ${i + 1}. ${describe(a)}`));
  if (plan.kept.length) {
    out.push('', '남기는 것:');
    for (const k of plan.kept) out.push(`  • ${k}`);
  }
  return out;
}

export function renderAfter(plan: Plan): string[] {
  return [
    '', '직접 지울 폴더 (지금 이 명령이 그 안에서 돌고 있어서 남겨 둠):',
    ...plan.leftover.map((l) => `  ${l}`),
    '', '밖에 남은 것 (손으로):',
    ...plan.manual.map((m) => `  • ${m}`),
  ];
}

export async function uninstallMain(repoRoot: string, args: string[]) {
  const unknown = args.filter((a) => !['--yes', '--all', '--dry-run', '--keep-profile'].includes(a));
  if (unknown.length) throw new UsageError('사용법: node scripts/naru.ts uninstall [--yes] [--all] [--keep-profile]   (--yes 없으면 목록만)');
  requireHost();
  const profile = readProfileSync();
  if (!profile.name) {
    throw new UsageError('이 PC의 profile 에 name 이 없습니다 — 집 맥(시연 기준)으로 보고 지우지 않습니다.\n  설치 시험한 PC면 profile 에 name 이 있어야 합니다 (setup 이 요구했던 값)');
  }
  const all = args.includes('--all');
  const dryRun = !args.includes('--yes') || args.includes('--dry-run');
  const inv = await scan(repoRoot);
  const keepProfile = args.includes('--keep-profile');
  const plan = buildPlan(inv, { all, keepProfile });
  console.log(`PC: ${profile.name}`);
  for (const l of render(plan, dryRun)) console.log(l);
  if (dryRun) {
    console.log('\n실제로 지우려면: node scripts/naru.ts uninstall --yes' + (all ? ' --all' : '   (볼륨·백업·시연 레포까지: --yes --all)') + (keepProfile ? ' --keep-profile' : ''));
    console.log('나노클로 제거기가 지울 목록 미리 보기: cd ' + inv.nanoclawDir + ' && bash nanoclaw.sh --uninstall --dry-run');
    for (const l of renderAfter(plan)) console.log(l);
    return;
  }
  console.log('');
  const r = await execute(plan, inv);
  for (const l of renderAfter(plan)) console.log(l);
  if (r.failed) { console.log(`\n❌ ${r.failed}개 실패 — 위 줄을 보고 다시: node scripts/naru.ts uninstall --yes${all ? ' --all' : ''}${keepProfile ? ' --keep-profile' : ''}`); process.exitCode = 1; }
  else if (keepProfile) console.log(`\n다시 설치: node scripts/naru.ts install   (나노클로 폴더 ${inv.nanoclawDir} 가 남아 있으면 위 rm -rf 를 먼저 — 새로 받아야 마법사가 처음부터 돈다)`);
  // 11/28: 나노클로 제거기 뒤에도 OneCLI(볼트)가 남으면, 다시 설치할 때 예전 Gemini 키·n8n 토큰이 그대로 쓰여 나루가 실패한다
  if ((await defaultRun('docker', ['inspect', 'onecli', '--format', '{{.Name}}'])).code === 0) {
    console.log('\n⚠️ OneCLI 컨테이너(볼트: 예전 AI 키·n8n 토큰)가 남아 있습니다. 다시 설치할 거면 지우고 시작하세요:');
    console.log('   docker rm -f onecli && docker volume ls --format "{{.Name}}" | grep -i onecli | xargs docker volume rm');
    console.log('   (집 맥처럼 계속 쓰는 PC 에서는 하지 않는다 — 이 PC 의 나노클로가 쓰는 키가 모두 지워짐)');
  }
}
