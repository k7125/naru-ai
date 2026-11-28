// 나노클로 에이전트 러너 패치: 모델 호출 실패 안내를 한국어 고정 문구로 (11/29)
// 러너 소스(container/agent-runner/src)는 컨테이너에 읽기 전용으로 붙으므로 이미지 재빌드 없이 그룹 재시작만 하면 적용된다.
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import type { Check, Runner } from './doctor.ts';

export const NOTICE_PATCH_FILE = 'scripts/naru/nanoclaw-patches/korean-failure-notice.patch';
export const NOTICE_MARKER = 'naruFailureNotice';
export const NOTICE_COMMIT = 'naru: 모델 실패 안내를 한국어로 (korean-failure-notice)';

export function noticePatchHint(): string {
  return `cd ~/nanoclaw && git apply ~/naru-ai/${NOTICE_PATCH_FILE} && git add -A container/agent-runner/src && git commit -qm "${NOTICE_COMMIT}" && pnpm exec tsx scripts/upgrade-state.ts set && 그룹 재시작 (docs/setup.md "실패 안내 한국어")`;
}

export function judgeNoticePatch(pollLoopTs: string | undefined): Check {
  const label = '실패 안내 한국어';
  if (pollLoopTs === undefined) return { level: 'warn', label, detail: 'container/agent-runner/src/poll-loop.ts 없음' };
  if (pollLoopTs.includes(NOTICE_MARKER)) return { level: 'ok', label, detail: '크레딧·키·한도·연결 실패를 DM에 한국어로 알림' };
  return { level: 'warn', label, detail: '패치 없음 — 모델 호출이 실패하면 DM에 영어 "Sorry, something went wrong…"만 감', hint: noticePatchHint() };
}

export async function readPollLoop(nanoclawDir: string): Promise<string | undefined> {
  return readFile(path.join(nanoclawDir, 'container/agent-runner/src/poll-loop.ts'), 'utf8').catch(() => undefined);
}

/**
 * 패치를 적용하고 naru: 커밋으로 남긴다. 이미 있으면 그대로.
 * 설치 마법사 전에 부르면 마법사가 끝에 지금 커밋을 기록하므로 시작 tripwire 가 안 걸린다.
 */
export async function applyNoticePatch(run: Runner, nanoclawDir: string, repoRoot: string): Promise<'already' | 'applied' | { failed: string }> {
  if ((await readPollLoop(nanoclawDir))?.includes(NOTICE_MARKER)) return 'already';
  const patch = path.join(repoRoot, NOTICE_PATCH_FILE);
  const chk = await run('git', ['-C', nanoclawDir, 'apply', '--check', patch]);
  if (chk.code !== 0) return { failed: (chk.stderr || chk.stdout).trim().split('\n').pop() ?? 'git apply --check 실패' };
  const ap = await run('git', ['-C', nanoclawDir, 'apply', patch]);
  if (ap.code !== 0) return { failed: (ap.stderr || ap.stdout).trim().split('\n').pop() ?? 'git apply 실패' };
  await run('git', ['-C', nanoclawDir, 'add', '-A', 'container/agent-runner/src']);
  const cm = await run('git', ['-C', nanoclawDir, '-c', 'user.name=naru', '-c', 'user.email=naru@localhost', 'commit', '-q', '--no-gpg-sign', '-m', NOTICE_COMMIT]);
  if (cm.code !== 0) return { failed: `커밋 실패: ${(cm.stderr || cm.stdout).trim().split('\n').pop()}` };
  return 'applied';
}
