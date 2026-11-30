// OS 판별 — macOS(launchd)와 Linux·WSL2(systemd 사용자 서비스)를 나눈다 (로드맵 2-B S-4, docs/setup.md "Windows (WSL2)")
//
// 원칙: macOS 에서는 예전과 똑같은 명령을 그대로 부른다. Linux 분기는 따로 더한 것.
// NARU_PLATFORM=darwin|linux 는 시험용 (집·회사 맥의 시험이 리눅스 작업 공간에서도 맥 분기를 보게).

import { existsSync, readFileSync } from 'node:fs';

/** 사용법·환경 오류 (naru.ts 가 스택 없이 메시지만 보여 줌). service.ts 가 다시 내보낸다 */
export class UsageError extends Error {}

export type HostPlatform = 'darwin' | 'linux';
export type HostOs = 'macos' | 'linux' | 'wsl' | 'other';

/** 지금 PC 의 플랫폼 (NARU_PLATFORM 이 있으면 그 값 — 시험용) */
export function hostPlatform(): NodeJS.Platform {
  const o = process.env.NARU_PLATFORM;
  return o === 'darwin' || o === 'linux' ? o : process.platform;
}

export const isLinux = (p: NodeJS.Platform = hostPlatform()) => p === 'linux';

/** macOS / Linux / WSL2 구분 (/proc/version 에 microsoft·wsl 이 있으면 WSL) */
export function hostOs(platform: NodeJS.Platform = hostPlatform(), procVersion?: string): HostOs {
  if (platform === 'darwin') return 'macos';
  if (platform === 'linux') {
    const v = procVersion ?? (existsSync('/proc/version') ? readFileSync('/proc/version', 'utf8') : '');
    return /microsoft|wsl/i.test(v) ? 'wsl' : 'linux';
  }
  return 'other';
}

/** macOS·Linux(WSL2) 가 아니면 멈춘다. Windows 에서 바로 node 를 돌린 경우 WSL2 안내 */
export function requireHost(platform: NodeJS.Platform = hostPlatform()): HostPlatform {
  if (platform === 'darwin' || platform === 'linux') return platform;
  if (platform === 'win32') throw new UsageError('Windows 에서는 WSL2(Ubuntu) 안에서 실행합니다 — docs/setup.md "Windows (WSL2)"');
  throw new UsageError(`macOS 또는 Linux(WSL2)에서만 동작합니다 (지금 ${platform})`);
}

/** 화면에 안 보이게 값을 클립보드로 보내는 명령 (안내 문구용) */
export function clipboardCmd(os: HostOs = hostOs()): string {
  if (os === 'wsl') return 'clip.exe';
  if (os === 'linux') return 'xclip -selection clipboard';
  return 'pbcopy';
}

/** 클립보드 비우기 (안내 문구용) */
export function clipboardClearCmd(os: HostOs = hostOs()): string {
  return `${clipboardCmd(os)} < /dev/null`;
}

/** 패키지 설치 안내 (안내 문구용) */
export function installHint(pkg: string, os: HostOs = hostOs()): string {
  return os === 'macos' ? `brew install ${pkg}` : `sudo apt install -y ${pkg}`;
}
