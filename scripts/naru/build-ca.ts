// 나노클로 에이전트 이미지 빌드에 회사 루트 인증서 넣기 (12/14, 회사 유선랜 = HTTPS 검사 망에서도 설치)
//
// 유선에서 설치하면 이미지 빌드 안의 `curl https://bun.sh/install`(그다음 bun install·corepack·npm·pnpm)이
// 회사 인증서를 몰라 "Couldn't build the sandbox"로 끝났다 (12/1 동료 설치, docs/setup.md).
// - 나노클로 패치 build-extra-ca.patch: Dockerfile 에 container/naru-extra-ca/*.crt → update-ca-certificates(curl)
//   + ARG NODE_EXTRA_CA_CERTS(빌드 단계에만, 이미지 실행 환경 변수로는 안 남음). 폴더가 비면 아무것도 안 바뀜
// - 이 파일: 패치 적용·커밋, ~/.naru/corp-ca.pem 을 인증서 하나씩 corp-ca-NN.crt 로 나눠 그 폴더에 넣기(공개 인증서, 커밋 안 함)
// - 효과는 이미지를 새로 만들 때만 (install 마법사, cjk-fonts 의 build.sh). 이미 만든 이미지·실행 중인 나루는 그대로
// - 설치만 푼다: 설치 뒤 유선에서 Claude 호출은 OneCLI 게이트웨이가 회사 인증서를 모르는 문제로 그대로 (Gemini 는 됨)
//
// node scripts/naru.ts build-ca [--dry-run]   이미 설치된 PC 에서 패치·인증서만 (이미지는 안 만듦)

import { existsSync } from 'node:fs';
import { chmod, mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadBriefingConfig } from '../briefing.ts';
import { type Check, type Runner, defaultRun } from './doctor.ts';
import { readProfileSync } from './profile.ts';
import { UsageError } from './platform.ts';
import { applyOne } from './runner-patch.ts';

export const BUILD_CA_PATCH_FILE = 'scripts/naru/nanoclaw-patches/build-extra-ca.patch';
export const BUILD_CA_MARKER = 'naru-extra-ca';
export const BUILD_CA_COMMIT = 'naru: 이미지 빌드에 회사 인증서 자리 (build-extra-ca)';
export const BUILD_CA_DIR = 'container/naru-extra-ca';
const STAGED_RE = /^corp-ca-\d{2,3}\.crt$/;

/** PEM 묶음 → 인증서 하나씩 (BEGIN/END CERTIFICATE 만, 개인 키 등은 무시) */
export function splitPem(text: string): string[] {
  return [...text.matchAll(/-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+?-----END CERTIFICATE-----/g)].map((m) => `${m[0].replace(/\r\n/g, '\n')}\n`);
}

export async function readDockerfile(nanoclawDir: string): Promise<string | undefined> {
  return readFile(path.join(nanoclawDir, 'container/Dockerfile'), 'utf8').catch(() => undefined);
}

/** 패치를 적용하고 naru: 커밋으로 남긴다. 이미 있으면 그대로 */
export async function applyBuildCaPatch(run: Runner, nanoclawDir: string, repoRoot: string): Promise<'already' | 'applied' | { failed: string }> {
  const df = await readDockerfile(nanoclawDir);
  if (df === undefined) return { failed: 'container/Dockerfile 없음' };
  if (df.includes(BUILD_CA_MARKER)) return 'already';
  const r = await applyOne(run, nanoclawDir, repoRoot, BUILD_CA_PATCH_FILE, BUILD_CA_COMMIT, ['container/Dockerfile', BUILD_CA_DIR]);
  return r === true ? 'applied' : r;
}

/** 회사 인증서를 빌드 재료 폴더에 넣는다. 예전에 넣은 corp-ca-*.crt 는 지우고 새로. 넣은 개수를 돌려준다 */
export async function stageBuildCa(nanoclawDir: string, pemPath: string): Promise<number> {
  const certs = splitPem(await readFile(pemPath, 'utf8'));
  if (!certs.length) throw new UsageError(`${pemPath} 에 인증서(BEGIN CERTIFICATE)가 없습니다`);
  if (certs.length > 999) throw new UsageError(`${pemPath} 의 인증서가 너무 많습니다 (${certs.length}개)`);
  const dir = path.join(nanoclawDir, BUILD_CA_DIR);
  await mkdir(dir, { recursive: true });
  for (const f of await readdir(dir)) if (STAGED_RE.test(f)) await unlink(path.join(dir, f));
  const width = certs.length > 99 ? 3 : 2;
  for (const [i, c] of certs.entries()) {
    const file = path.join(dir, `corp-ca-${String(i + 1).padStart(width, '0')}.crt`);
    await writeFile(file, c, { mode: 0o644 });
    await chmod(file, 0o644);
  }
  return certs.length;
}

export async function stagedCount(nanoclawDir: string): Promise<number> {
  try { return (await readdir(path.join(nanoclawDir, BUILD_CA_DIR))).filter((f) => STAGED_RE.test(f)).length; } catch { return 0; }
}

/** doctor 줄. 회사 인증서를 쓰는 PC 에서만 (없으면 undefined) */
export function judgeBuildCa(hasCaCert: boolean, dockerfile: string | undefined, staged: number): Check | undefined {
  if (!hasCaCert) return undefined;
  const label = '이미지 빌드 인증서';
  const hint = 'node scripts/naru.ts build-ca (패치·인증서만, 이미지는 다음에 다시 만들 때 반영)';
  if (dockerfile === undefined) return { level: 'info', label, detail: '나노클로 container/Dockerfile 을 못 읽음' };
  if (!dockerfile.includes(BUILD_CA_MARKER)) return { level: 'info', label, detail: '패치 없음 — 다음에 이미지를 다시 만들 때(글꼴·나노클로 업데이트) 유선(HTTPS 검사)에서는 실패함, Wi-Fi 에서는 됨', hint };
  if (staged === 0) return { level: 'info', label, detail: '패치는 있으나 회사 인증서를 안 넣음 — 유선에서 다시 만들면 실패함', hint };
  return { level: 'ok', label, detail: `회사 인증서 ${staged}개 — 다음 이미지 빌드는 유선에서도 됨 (지금 이미지는 그대로)` };
}

export async function buildCaMain(repoRoot: string, args: string[], run: Runner = defaultRun) {
  const extra = args.filter((a) => a !== '--dry-run');
  if (extra.length) throw new UsageError(`알 수 없는 옵션: ${extra.join(' ')} (node scripts/naru.ts build-ca [--dry-run])`);
  const dryRun = args.includes('--dry-run');
  const cfg = await loadBriefingConfig(repoRoot);
  const nanoclawDir = cfg.nanoclawDir.replace(/^~(?=$|\/)/, os.homedir());
  if (!existsSync(path.join(nanoclawDir, '.git'))) throw new UsageError(`나노클로 저장소가 없습니다: ${nanoclawDir}`);
  const prof = readProfileSync();
  const pem = prof.caCert ? prof.caCert.replace(/^~(?=$|\/)/, os.homedir()) : undefined;
  const df = await readDockerfile(nanoclawDir);
  const patched = !!df?.includes(BUILD_CA_MARKER);
  if (dryRun) {
    console.log(patched ? '패치: 이미 있음' : `패치: git apply ${BUILD_CA_PATCH_FILE} → naru: 커밋 → upgrade-state set`);
    console.log(pem ? `인증서: ${prof.caCert} → ${BUILD_CA_DIR}/corp-ca-NN.crt (${splitPem(await readFile(pem, 'utf8')).length}개)` : '인증서: profile 에 caCert 없음 (HTTPS 검사 망이 아닌 PC) — 넣을 것 없음');
    console.log('이미지 빌드·나노클로 재시작: 하지 않음');
    return;
  }
  if (!patched) {
    const r = await applyBuildCaPatch(run, nanoclawDir, repoRoot);
    if (r !== 'applied' && r !== 'already') throw new UsageError(`패치 실패: ${r.failed} — cd ${nanoclawDir} && git status 로 확인`);
    // 나노클로는 시작할 때 기록된 커밋과 지금 커밋이 다르면 멈춘다 (troubleshooting 21번) → 기록을 지금 커밋으로
    const us = await run('pnpm', ['exec', 'tsx', 'scripts/upgrade-state.ts', 'set'], { cwd: nanoclawDir, timeoutMs: 120_000 });
    console.log(`✅ 패치 적용·커밋 (${BUILD_CA_COMMIT})`);
    console.log(us.code === 0 ? '✅ upgrade-state 기록 (다음 재시작 때 멈추지 않음)' : `⚠️ upgrade-state set 실패 — 직접: cd ${nanoclawDir} && pnpm exec tsx scripts/upgrade-state.ts set (${(us.stderr || us.stdout).trim().split('\n').pop()})`);
  } else console.log('✅ 패치 이미 있음');
  if (pem) console.log(`✅ 회사 인증서 ${await stageBuildCa(nanoclawDir, pem)}개 → ${BUILD_CA_DIR}/ (커밋 안 함)`);
  else console.log('ℹ️  profile 에 caCert 없음 — 넣을 인증서 없음 (HTTPS 검사 망이 아니면 필요 없음)');
  console.log('\n지금 이미지·실행 중인 나루는 그대로입니다. 다음에 이미지를 다시 만들 때(글꼴 단계·나노클로 업데이트) 반영돼요.');
  console.log(`유선에서 빌드만 시험하려면 (나루가 쓰는 이미지는 안 건드림): cd ${path.join(nanoclawDir, 'container')} && docker build -t naru-ca-test .`);
}
