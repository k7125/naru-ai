// naru.ts model — 나루 모델 바꾸기 (로드맵 2-B S-2, docs/setup.md · docs/gemini-provider.md)
//
// node scripts/naru.ts model show
// node scripts/naru.ts model use claude [--yes] [--no-snapshot]
// node scripts/naru.ts model use gemini [--model google/<id>] [--yes] [--no-snapshot]
//
// 하는 일 (gemini-provider.md 4·5·7단계를 한 명령으로)
// - 먼저 스냅샷 *-before-model-<claude|gemini> (rollback --only provider 로 되돌릴 수 있게)
// - claude: 나루 그룹 provider=claude, 그룹 model 비움 → 그룹 재시작
// - gemini: OpenCode 프로바이더가 설치·인증돼 있어야 함 (없으면 설치 명령을 보여 주고 멈춤)
//           ~/nanoclaw/.env 의 OPENCODE_MODEL·OPENCODE_SMALL_MODEL 을 **둘 다** 같은 모델로 (11/22 2.5-pro 404 재발 방지)
//           → 나노클로 서비스 재시작 → 그룹 provider=opencode, model 비움 → 그룹 재시작
// - 끝나면 profile.provider(·geminiModel)를 맞춘다 → doctor 가 이 값과 비교
// 출력에 비밀값을 내지 않는다: .env 는 OPENCODE_ 로 시작하는 두 줄만 바꾸고, 읽는 것도 OPENCODE_* 값뿐 (모델 이름·google)

import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline/promises';
import { type Runner, defaultRun, findNanoclawService, parseNcl } from './doctor.ts';
import { hostPlatform } from './platform.ts';
import { KEYS, type Profile, profileFile, readProfileSync, validateProfile } from './profile.ts';
import { UsageError } from './service.ts';
import { loadBriefingConfig } from '../briefing.ts';

const expandHome = (p: string) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

/** OPENCODE_* 값만 읽는다 (다른 키는 보지 않음) */
export function opencodeEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*(OPENCODE_[A-Z_]+)\s*=(.*)$/);
    if (m) out[m[1]!] = m[2]!.trim().replace(/^['"]|['"]$/g, '');
  }
  return out;
}

/** 주어진 키의 줄만 바꾸거나 끝에 붙인다. 다른 줄은 그대로 */
export function setEnvLines(text: string, set: Record<string, string>): { text: string; changed: string[] } {
  const changed: string[] = [];
  const seen = new Set<string>();
  const lines = text.split('\n').map((line) => {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=(.*)$/);
    if (!m || !(m[1]! in set)) return line;
    seen.add(m[1]!);
    const next = `${m[1]}=${set[m[1]!]}`;
    if (line !== next) changed.push(m[1]!);
    return next;
  });
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  for (const [k, v] of Object.entries(set)) if (!seen.has(k)) { lines.push(`${k}=${v}`); changed.push(k); }
  return { text: lines.join('\n').replace(/\n*$/, '\n'), changed };
}

/** 나노클로에 OpenCode 프로바이더가 들어갔는지 (설치 = src/providers/index.ts 에 opencode import) */
export function opencodeInstalled(providersIndex: string | undefined): boolean {
  return !!providersIndex && /opencode/.test(providersIndex);
}

export interface UseOptions { profile?: Profile; run?: Runner; snapshot?: boolean; geminiModel?: string; print?: (s: string) => void }

async function saveProfile(p: Profile) {
  const v = validateProfile(p);
  const f = profileFile();
  await mkdir(path.dirname(f), { recursive: true, mode: 0o700 });
  await writeFile(`${f}.tmp`, `${JSON.stringify(v, null, 2)}\n`, { mode: 0o600 });
  await rename(`${f}.tmp`, f);
}

async function must(run: Runner, cmd: string, args: string[], what: string, timeoutMs = 120_000) {
  const r = await run(cmd, args, { timeoutMs });
  if (r.code !== 0) throw new UsageError(`${what} 실패 (code ${r.code}): ${(r.stderr || r.stdout).trim().split('\n').slice(-3).join(' / ')}`);
  return r;
}

export async function useModel(repoRoot: string, which: 'claude' | 'gemini', opts: UseOptions = {}): Promise<string[]> {
  const run = opts.run ?? defaultRun;
  const profile = opts.profile ?? readProfileSync();
  // 집 맥은 profile 이 없으므로 config/briefing.json(+profile) 값을 쓴다
  const cfg = await loadBriefingConfig(repoRoot);
  const nanoclawDir = expandHome(profile.nanoclawDir ?? cfg.nanoclawDir);
  const ncl = path.join(nanoclawDir, 'bin/ncl');
  if (profile.name && !profile.agentGroupId) throw new UsageError('이 PC profile 에 agentGroupId 가 없습니다 (setup 의 나루 그룹 단계 먼저). 집 맥 그룹 id 로 바꾸지 않도록 멈춤');
  const group = profile.agentGroupId ?? cfg.agentGroupId;
  if (!existsSync(ncl)) throw new UsageError(`${ncl} 가 없습니다`);
  const done: string[] = [];

  let model: string | undefined;
  if (which === 'gemini') {
    let idx: string | undefined;
    try { idx = await readFile(path.join(nanoclawDir, 'src/providers/index.ts'), 'utf8'); } catch { /* 없음 */ }
    if (!opencodeInstalled(idx)) {
      throw new UsageError([
        'OpenCode 프로바이더가 아직 설치되지 않았습니다. 먼저 (docs/gemini-provider.md 3단계):',
        `  cd ${nanoclawDir} && pnpm exec tsx setup/index.ts --step provider-auth opencode`,
        '  (백엔드 Google AI Studio API 키, 키는 붙여 넣기만 — 이미지 빌드 몇 분)',
        '끝나면 다시: node scripts/naru.ts model use gemini',
      ].join('\n'));
    }
    const envFile = path.join(nanoclawDir, '.env');
    const env = existsSync(envFile) ? opencodeEnv(await readFile(envFile, 'utf8')) : {};
    if (env.OPENCODE_PROVIDER !== 'google') throw new UsageError(`~/nanoclaw/.env 의 OPENCODE_PROVIDER 가 google 이 아닙니다 (${env.OPENCODE_PROVIDER ?? '없음'}) — provider-auth opencode 를 다시`);
    model = opts.geminiModel ?? profile.geminiModel ?? env.OPENCODE_MODEL;
    if (!model || !KEYS.geminiModel.re.test(model)) throw new UsageError(`Gemini 모델을 정해 주세요: --model google/<모델 id> (${KEYS.geminiModel.hint})`);
  }

  if (opts.snapshot !== false) {
    const r = await run(process.execPath, [path.join(repoRoot, 'scripts/naru.ts'), 'snapshot', `before-model-${which}`, '--no-n8n-data'], { timeoutMs: 600_000 });
    if (r.code !== 0) throw new UsageError(`스냅샷 실패 — 바꾸지 않음:\n${(r.stdout + r.stderr).trim().split('\n').slice(-5).join('\n')}`);
    const id = r.stdout.match(/위치: .*\/(\d{8}-\d{6}[^/\s]*)\s*$/m)?.[1];
    done.push(`스냅샷 ${id ?? 'before-model-' + which} (되돌리기: node scripts/naru.ts rollback ${id ?? 'latest'} --only provider)`);
  }

  if (which === 'gemini') {
    const envFile = path.join(nanoclawDir, '.env');
    const r = setEnvLines(await readFile(envFile, 'utf8'), { OPENCODE_MODEL: model!, OPENCODE_SMALL_MODEL: model! });
    if (r.changed.length) {
      await writeFile(`${envFile}.tmp`, r.text, { mode: 0o600 });
      await rename(`${envFile}.tmp`, envFile);
      done.push(`~/nanoclaw/.env ${r.changed.join('·')} = ${model}`);
      const label = await findNanoclawService(run);
      if (!label) throw new UsageError('나노클로 서비스(맥 com.nanoclaw*, 리눅스 nanoclaw*.service)를 못 찾음 — 직접 재시작한 뒤 다시');
      if (hostPlatform() === 'linux') await must(run, 'systemctl', ['--user', 'restart', label], '나노클로 재시작');
      else await must(run, 'launchctl', ['kickstart', '-k', `gui/${process.getuid?.() ?? 0}/${label}`], '나노클로 재시작');
      await new Promise((res) => setTimeout(res, opts.run ? 0 : 8000));
      done.push(`나노클로 서비스 재시작 (${label})`);
    } else {
      done.push(`~/nanoclaw/.env 모델 그대로 (${model})`);
    }
  }

  const provider = which === 'gemini' ? 'opencode' : 'claude';
  await must(run, ncl, ['groups', 'config', 'update', '--id', group, '--provider', provider, '--model', ''], 'ncl groups config update');
  await must(run, ncl, ['groups', 'restart', '--id', group], 'ncl groups restart');
  done.push(`나루 그룹 provider=${provider}, 그룹 모델 비움 → 재시작`);

  const next: Profile = { ...readProfileSync(), provider: which };
  if (which === 'gemini') next.geminiModel = model;
  if (opts.profile) Object.assign(opts.profile, next);
  await saveProfile(next);
  done.push(`profile.provider = ${which}${which === 'gemini' ? `, geminiModel = ${model}` : ''}`);
  return done;
}

export async function showModel(repoRoot: string, run: Runner = defaultRun) {
  const p = readProfileSync();
  const cfg = await loadBriefingConfig(repoRoot);
  const nanoclawDir = expandHome(cfg.nanoclawDir);
  const ncl = path.join(nanoclawDir, 'bin/ncl');
  const group = cfg.agentGroupId;
  console.log(`profile.provider   ${p.provider ?? 'claude (기본값)'}${p.geminiModel ? ` / ${p.geminiModel}` : ''}`);
  if (group && existsSync(ncl)) {
    const f = parseNcl((await run(ncl, ['groups', 'config', 'get', '--id', group, '--json'])).stdout);
    const d = (f?.ok ? f.data : {}) as { provider?: string | null; model?: string | null };
    console.log(`나루 그룹          ${d.provider ?? 'claude(기본값)'}${d.model ? ` / ${d.model}` : ''}`);
  }
  const envFile = path.join(nanoclawDir, '.env');
  if (existsSync(envFile)) {
    const e = opencodeEnv(await readFile(envFile, 'utf8'));
    if (Object.keys(e).length) console.log(`OpenCode           ${e.OPENCODE_PROVIDER ?? '-'} / 본 ${e.OPENCODE_MODEL ?? '-'} / 보조 ${e.OPENCODE_SMALL_MODEL ?? '-'}${e.OPENCODE_MODEL !== e.OPENCODE_SMALL_MODEL ? '  ⚠️ 둘이 다름' : ''}`);
  }
}

export async function modelMain(repoRoot: string, args: string[]) {
  const [sub, which, ...rest] = args;
  if (!sub || sub === 'show') return showModel(repoRoot);
  if (sub !== 'use' || (which !== 'claude' && which !== 'gemini')) throw new UsageError('사용법: node scripts/naru.ts model show | model use claude|gemini [--model google/<id>] [--yes] [--no-snapshot]');
  let geminiModel: string | undefined;
  let yes = false;
  let snapshot = true;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (a === '--yes') yes = true;
    else if (a === '--no-snapshot') snapshot = false;
    else if (a === '--model' && which === 'gemini') geminiModel = rest[++i];
    else throw new UsageError(`모르는 옵션: ${a}`);
  }
  const p = readProfileSync();
  console.log(`나루 모델을 ${which}${which === 'gemini' ? ` (${geminiModel ?? p.geminiModel ?? '~/nanoclaw/.env 의 OPENCODE_MODEL'})` : ''} 로 바꿉니다. 그룹 ${(await loadBriefingConfig(repoRoot)).agentGroupId}${snapshot ? ', 먼저 스냅샷' : ''}`);
  if (!yes) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    const a = (await rl.question('진행할까요? (yes 입력) ')).trim().toLowerCase();
    rl.close();
    if (a !== 'yes') { console.log('그만둠'); return; }
  }
  for (const d of await useModel(repoRoot, which, { geminiModel, snapshot })) console.log(`→ ${d}`);
  console.log('\n확인: Slack DM "나루 안녕" → node scripts/naru.ts doctor (나루 모델 줄이 ✅)');
}
