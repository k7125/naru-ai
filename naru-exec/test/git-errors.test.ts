import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { makeTokenChecker, validateToken } from '../src/auth.ts';
import { buildGitEnv, classifyRemoteError, errorMessage, redact, type GitResult } from '../src/git.ts';

const fail = (stderr: string, timedOut = false): GitResult => ({ ok: false, code: 128, stdout: '', stderr, timedOut });

describe('원격 오류 분류', () => {
  const cases: [string, string][] = [
    ["fatal: Authentication failed for 'https://bitbucket.example.com/scm/pay/payment-api.git/'", 'auth_failed'],
    ["fatal: could not read Username for 'https://github.com': terminal prompts disabled", 'auth_failed'],
    ['git@bitbucket.example.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'auth_failed'],
    ['fatal: unable to access \'https://x/\': The requested URL returned error: 403', 'auth_failed'],
    // GitHub 비공개 레포에 권한이 없으면 401 대신 "Repository not found"로 답한다 (HTTPS, SSH)
    ['remote: Repository not found.\nfatal: repository \'https://github.com/a/b.git/\' not found', 'auth_failed'],
    ['ERROR: Repository not found.\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.', 'auth_failed'],
    // SSH 키가 없거나 등록되지 않음
    ['git@github.com: Permission denied (publickey).\nfatal: Could not read from remote repository.', 'auth_failed'],
    ['git@bitbucket.example.com: Permission denied (publickey,password).\nfatal: Could not read from remote repository.', 'auth_failed'],
    ['Host key verification failed.\nfatal: Could not read from remote repository.', 'auth_failed'],
    ["fatal: unable to access 'https://bitbucket.example.com/': Could not resolve host: bitbucket.example.com", 'network_unreachable'],
    ["fatal: unable to access 'https://x/': Failed to connect to x port 443 after 75003 ms: Couldn't connect to server", 'network_unreachable'],
    ['ssh: connect to host bitbucket.example.com port 7999: Operation timed out\nfatal: Could not read from remote repository.', 'network_unreachable'],
    ['ssh: Could not resolve hostname bitbucket.example.com: nodename nor servname provided', 'network_unreachable'],
    ['fatal: unable to access \'https://x/\': SSL certificate problem: self signed certificate', 'git_error'],
  ];
  for (const [stderr, reason] of cases) {
    it(`${reason}: ${stderr.slice(0, 50)}`, () => assert.equal(classifyRemoteError(fail(stderr)), reason));
  }
  it('timeout이 먼저', () => assert.equal(classifyRemoteError(fail('Authentication failed', true)), 'timeout'));
});

describe('가림 처리', () => {
  it('URL 안의 자격 증명을 가린다', () => {
    assert.equal(redact('https://user:p%40ss@host/x.git'), 'https://<가림>@host/x.git');
    assert.equal(redact('ssh://git@host:7999/x.git'), 'ssh://<가림>@host:7999/x.git');
    assert.equal(redact('https://host/x.git'), 'https://host/x.git');
  });
  it('오류 메시지는 마지막 3줄, hint 제외, 가림', () => {
    const msg = errorMessage(fail('hint: a\nline1\nline2\nline3\nfatal: https://tok@h/x'));
    assert.equal(msg, 'line2 / line3 / fatal: https://<가림>@h/x');
  });
});

describe('git 환경 변수', () => {
  it('허용 목록만 넘기고 프롬프트를 끈다', () => {
    const env = buildGitEnv({ PATH: '/bin', HOME: '/h', NARU_EXEC_TOKEN: 'secret', ANTHROPIC_API_KEY: 'k', GIT_ASKPASS: '/x' });
    assert.equal(env.NARU_EXEC_TOKEN, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.GIT_ASKPASS, undefined);
    assert.equal(env.GIT_TERMINAL_PROMPT, '0');
    assert.match(env.GIT_SSH_COMMAND ?? '', /BatchMode=yes/);
  });
});

describe('토큰', () => {
  const token = 'a'.repeat(40);
  it('짧거나 없는 토큰은 거부', () => {
    assert.throws(() => validateToken(undefined));
    assert.throws(() => validateToken('short'));
    assert.throws(() => validateToken(`${'a'.repeat(40)} b`));
  });
  it('Bearer 정확히 일치할 때만 통과', () => {
    const check = makeTokenChecker(token);
    assert.equal(check(`Bearer ${token}`), true);
    assert.equal(check(undefined), false);
    assert.equal(check(''), false);
    assert.equal(check(token), false);
    assert.equal(check(`bearer ${token}`), false);
    assert.equal(check(`Bearer ${token.slice(1)}`), false);
  });
});
