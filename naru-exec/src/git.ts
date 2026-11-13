// git 실행기: execFile + 인자 배열만 쓴다 (셸 없음).
import { execFile } from 'node:child_process';
import type { Reason } from './types.ts';

/** 모든 git 명령 앞에 붙는 설정. 레포 설정으로 외부 명령이 실행되는 길을 막는다. */
const SAFE_CONFIG = [
  '-c', 'core.hooksPath=/dev/null', // 훅 실행 안 함
  '-c', 'core.fsmonitor=false', // fsmonitor 명령 실행 안 함
  '-c', 'core.askPass=', // 자격 증명 입력 창 띄우지 않음
  '-c', 'core.pager=cat',
  '-c', 'color.ui=false',
  '-c', 'gc.auto=0', // 백그라운드 gc 안 함
  '-c', 'maintenance.auto=false',
  '-c', 'merge.autoStash=false',
];

/** git에 넘길 환경 변수 허용 목록. .env의 다른 값이 git으로 넘어가지 않게 한다. */
const PASS_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'SSH_AUTH_SOCK'];

export function buildGitEnv(
  base: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string> = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of PASS_ENV) {
    const value = base[key];
    if (value !== undefined) env[key] = value;
  }
  env.LC_ALL = 'C'; // 오류 분류를 위해 영어 메시지로 고정
  env.GIT_TERMINAL_PROMPT = '0'; // 터미널에서 묻지 않음
  env.GIT_OPTIONAL_LOCKS = '0'; // status가 index 잠금을 잡지 않음
  env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes -o ConnectTimeout=10';
  return { ...env, ...extra };
}

export interface GitResult {
  ok: boolean;
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface GitRunOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export function runGit(args: string[], opts: GitRunOptions): Promise<GitResult> {
  if (opts.timeoutMs <= 0) {
    return Promise.resolve({ ok: false, code: null, stdout: '', stderr: '', timedOut: true });
  }
  return new Promise((resolve) => {
    execFile(
      'git',
      [...SAFE_CONFIG, ...args],
      {
        cwd: opts.cwd,
        env: opts.env,
        timeout: opts.timeoutMs,
        killSignal: 'SIGTERM',
        maxBuffer: 4 * 1024 * 1024,
        encoding: 'utf8',
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        if (!err) {
          resolve({ ok: true, code: 0, stdout, stderr, timedOut: false });
          return;
        }
        const e = err as NodeJS.ErrnoException & { killed?: boolean; signal?: string | null };
        resolve({
          ok: false,
          code: typeof e.code === 'number' ? e.code : null,
          stdout: stdout ?? '',
          stderr: (stderr ?? '') || String(e.message ?? ''),
          timedOut: e.killed === true && e.signal === 'SIGTERM',
        });
      },
    );
  });
}

// ---- 오류 분류 ----

const AUTH_PATTERNS = [
  /Authentication failed/i,
  /could not read (Username|Password)/i,
  /terminal prompts disabled/i,
  /Permission denied \(/i, // ssh: Permission denied (publickey)
  /Host key verification failed/i,
  /returned error: 40[13]/i,
  /HTTP Basic: Access denied/i,
  /Repository not found/i, // GitHub은 권한이 없을 때도 이렇게 답한다
  /Invalid username or (password|token)/i,
];

const NETWORK_PATTERNS = [
  /Could not resolve host/i,
  /Could not resolve hostname/i,
  /Failed to connect to/i,
  /Couldn't connect to server/i,
  /Connection refused/i,
  /Connection timed out/i,
  /Operation timed out/i,
  /Network is unreachable/i,
  /No route to host/i,
  /Connection reset by peer/i,
  /Connection closed by remote host/i,
  /connect to host .* port \d+/i,
];

/** 원격에 접속하는 명령(fetch)의 실패 원인. 사내망에서는 "접속 불가"와 "인증 실패"를 꼭 나눈다. */
export function classifyRemoteError(r: GitResult): Reason {
  if (r.timedOut) return 'timeout';
  if (AUTH_PATTERNS.some((re) => re.test(r.stderr))) return 'auth_failed';
  if (NETWORK_PATTERNS.some((re) => re.test(r.stderr))) return 'network_unreachable';
  return 'git_error';
}

/** 로컬 명령의 실패 원인 */
export function classifyLocalError(r: GitResult): Reason {
  return r.timedOut ? 'timeout' : 'git_error';
}

// ---- 출력 가림 처리 ----

/** URL 안의 자격 증명(user:pass@)을 가린다 */
export function redact(text: string): string {
  return text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, '$1<가림>@');
}

/** 결과·로그에 넣을 짧은 오류 메시지: 마지막 몇 줄, 자격 증명 가림, 길이 제한 */
export function errorMessage(r: GitResult): string {
  if (r.timedOut) return '제한 시간 안에 끝나지 않아 중단함';
  const lines = r.stderr
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('hint:'));
  const text = redact(lines.slice(-3).join(' / '));
  return text.length > 300 ? `${text.slice(0, 300)}…` : text || `git 종료 코드 ${r.code ?? '알 수 없음'}`;
}

/** 커밋 제목: 제어 문자 제거, 120자 제한 */
export function cleanSubject(s: string): string {
  // eslint-disable-next-line no-control-regex
  const text = s.replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  const chars = Array.from(text);
  return chars.length > 120 ? `${chars.slice(0, 120).join('')}…` : text;
}
