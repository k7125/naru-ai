// 나노클로 에이전트 러너 패치: 모델 호출 실패 안내를 한국어 고정 문구로 (11/29)
// + 덧패치(12/11): OpenCode 실행기 멈춤("event stream silent")을 "한 번 더 물어봐 주세요"로, 응답 대기 60초 → 180초 (troubleshooting 22)
// 러너 소스(container/agent-runner/src)는 컨테이너에 읽기 전용으로 붙으므로 이미지 재빌드 없이 그룹 재시작만 하면 적용된다.
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import type { Check, Runner } from './doctor.ts';

export const NOTICE_PATCH_FILE = 'scripts/naru/nanoclaw-patches/korean-failure-notice.patch';
export const NOTICE_MARKER = 'naruFailureNotice';
export const NOTICE_COMMIT = 'naru: 모델 실패 안내를 한국어로 (korean-failure-notice)';
export const STALL_PATCH_FILE = 'scripts/naru/nanoclaw-patches/korean-failure-notice-stall.patch';
export const STALL_MARKER = "case 'stall'";
export const STALL_COMMIT = 'naru: 실행기 멈춤 안내, 응답 대기 180초 (korean-failure-notice-stall)';
const NOTICE_TS = 'container/agent-runner/src/naru-failure-notice.ts';

export function noticePatchHint(): string {
  return `cd ~/nanoclaw && git apply ~/naru-ai/${NOTICE_PATCH_FILE} && git add -A container/agent-runner/src && git commit -qm "${NOTICE_COMMIT}" && 그다음 ${STALL_PATCH_FILE} 도 같은 방법으로 && pnpm exec tsx scripts/upgrade-state.ts set && 그룹 재시작 (docs/setup.md "실패 안내 한국어")`;
}

export function stallPatchHint(): string {
  return `cd ~/nanoclaw && git apply ~/naru-ai/${STALL_PATCH_FILE} && git add -A container/agent-runner/src && git commit -qm "${STALL_COMMIT}" && pnpm exec tsx scripts/upgrade-state.ts set && 그룹 재시작 (docs/setup.md "실패 안내 한국어" 12/11)`;
}

/** noticeTs 는 naru-failure-notice.ts 내용 (덧패치 확인용). 넘기지 않으면 첫 패치만 본다 */
export function judgeNoticePatch(pollLoopTs: string | undefined, noticeTs?: string): Check {
  const label = '실패 안내 한국어';
  if (pollLoopTs === undefined) return { level: 'warn', label, detail: 'container/agent-runner/src/poll-loop.ts 없음' };
  if (!pollLoopTs.includes(NOTICE_MARKER)) return { level: 'warn', label, detail: '패치 없음 — 모델 호출이 실패하면 DM에 영어 "Sorry, something went wrong…"만 감', hint: noticePatchHint() };
  if (noticeTs !== undefined && !noticeTs.includes(STALL_MARKER)) {
    return { level: 'warn', label, detail: '응답 멈춤 덧패치 없음 — Gemini 첫 질문이 60초 만에 끊기면 일반 문구만 감 (troubleshooting 22)', hint: stallPatchHint() };
  }
  return { level: 'ok', label, detail: `크레딧·키·한도·연결 실패${noticeTs?.includes(STALL_MARKER) ? '·응답 멈춤' : ''}을 DM에 한국어로 알림` };
}

export async function readNoticeTs(nanoclawDir: string): Promise<string | undefined> {
  return readFile(path.join(nanoclawDir, NOTICE_TS), 'utf8').catch(() => undefined);
}

export async function readPollLoop(nanoclawDir: string): Promise<string | undefined> {
  return readFile(path.join(nanoclawDir, 'container/agent-runner/src/poll-loop.ts'), 'utf8').catch(() => undefined);
}

/** 나노클로에 패치 하나를 적용하고 naru: 커밋으로 남긴다 (paths: git add 할 곳) */
export async function applyOne(run: Runner, nanoclawDir: string, repoRoot: string, file: string, message: string, paths: string[] = ['container/agent-runner/src']): Promise<true | { failed: string }> {
  const patch = path.join(repoRoot, file);
  const chk = await run('git', ['-C', nanoclawDir, 'apply', '--check', patch]);
  if (chk.code !== 0) return { failed: (chk.stderr || chk.stdout).trim().split('\n').pop() ?? 'git apply --check 실패' };
  const ap = await run('git', ['-C', nanoclawDir, 'apply', patch]);
  if (ap.code !== 0) return { failed: (ap.stderr || ap.stdout).trim().split('\n').pop() ?? 'git apply 실패' };
  await run('git', ['-C', nanoclawDir, 'add', '-A', ...paths]);
  const cm = await run('git', ['-C', nanoclawDir, '-c', 'user.name=naru', '-c', 'user.email=naru@localhost', 'commit', '-q', '--no-gpg-sign', '-m', message]);
  if (cm.code !== 0) return { failed: `커밋 실패: ${(cm.stderr || cm.stdout).trim().split('\n').pop()}` };
  return true;
}

/**
 * 패치(첫 패치 → 덧패치 순서)를 적용하고 naru: 커밋으로 남긴다. 이미 있으면 그대로.
 * 설치 마법사 전에 부르면 마법사가 끝에 지금 커밋을 기록하므로 시작 tripwire 가 안 걸린다.
 */
export async function applyNoticePatch(run: Runner, nanoclawDir: string, repoRoot: string): Promise<'already' | 'applied' | { failed: string }> {
  let applied = false;
  if (!(await readPollLoop(nanoclawDir))?.includes(NOTICE_MARKER)) {
    const r = await applyOne(run, nanoclawDir, repoRoot, NOTICE_PATCH_FILE, NOTICE_COMMIT);
    if (r !== true) return r;
    applied = true;
  }
  // 덧패치는 첫 패치가 만든 파일 위에 얹힌다. 파일을 못 읽으면(첫 패치가 없는 판) 건너뛴다
  const notice = await readNoticeTs(nanoclawDir);
  if (notice !== undefined && !notice.includes(STALL_MARKER)) {
    const r = await applyOne(run, nanoclawDir, repoRoot, STALL_PATCH_FILE, STALL_COMMIT);
    if (r !== true) return r;
    applied = true;
  }
  return applied ? 'applied' : 'already';
}
