// node --test scripts/naru-preflight.test.ts
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { TARGETS, detectPlatform, judgeDisk, judgeDockerDisk, judgeReach, preflight } from './naru/preflight.ts';

const REPO = path.resolve(import.meta.dirname, '..');
const req = TARGETS.find((t) => t.need === 'required')!;
const opt = TARGETS.find((t) => t.need === 'optional')!;

test('judgeReach: 어떤 HTTP 코드든 닿으면 정상, 000·오류는 필수면 ❌ 선택이면 ⚠️', () => {
  assert.equal(judgeReach(req, 0, '404 0.31', '').level, 'ok');
  assert.equal(judgeReach(req, 0, '401 0.2', '').detail, 'HTTP 401 (0.2초)');
  assert.equal(judgeReach(req, 6, '000 0.0', 'curl: (6) Could not resolve host: api.anthropic.com').level, 'fail');
  assert.match(judgeReach(req, 6, '000', 'curl: (6) Could not resolve host').detail, /DNS/);
  assert.match(judgeReach(req, 60, '000', 'curl: (60) SSL certificate problem: self signed certificate in certificate chain').detail, /인증서/);
  assert.match(judgeReach(req, 28, '000', 'curl: (28) Connection timed out after 10001 milliseconds').detail, /시간 초과/);
  assert.equal(judgeReach(opt, 7, '000', 'curl: (7) Failed to connect: Connection refused').level, 'warn');
  assert.match(judgeReach(req, 56, '000', 'curl: (56) CONNECT tunnel failed, response 403').detail, /프록시가 막음 \(403\)/);
});

test('judgeDisk', () => {
  const df = (kb: number) => `Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 500000000 1 ${kb} 50% /System/Volumes/Data`;
  assert.equal(judgeDisk(df(50 * 1024 * 1024)).level, 'ok');
  assert.equal(judgeDisk(df(25 * 1024 * 1024)).level, 'warn');
  assert.equal(judgeDisk(df(15 * 1024 * 1024)).level, 'fail');   // 설치에 약 15GB (12/1 실측)
  assert.equal(judgeDisk(df(5 * 1024 * 1024)).level, 'fail');
  assert.equal(judgeDisk('garbage').level, 'warn');
  assert.equal(judgeDisk(df(12 * 1024 * 1024)).level, 'fail'); 
  assert.match(judgeDisk(df(12 * 1024 * 1024)).hint ?? '', /휴지통/);
});

test('judgeDockerDisk: Docker 안 남은 공간 (busybox df)', () => {
  const bb = (kb: number) => `Filesystem           1K-blocks      Used Available Use% Mounted on\noverlay               61255492  20000000 ${kb}  33% /\n`;
  assert.equal(judgeDockerDisk(bb(40 * 1024 * 1024), 0).level, 'ok');
  assert.equal(judgeDockerDisk(bb(20 * 1024 * 1024), 0).level, 'warn');
  assert.equal(judgeDockerDisk(bb(12 * 1024 * 1024), 0).level, 'fail');
  const f = judgeDockerDisk(bb(8 * 1024 * 1024), 0);
  assert.equal(f.level, 'fail');
  assert.match(f.hint ?? '', /Disk usage limit/);
  assert.equal(judgeDockerDisk('', 125).level, 'warn');
});

test('detectPlatform', () => {
  assert.equal(detectPlatform('darwin').os, 'macos');
  assert.equal(detectPlatform('linux', 'Linux version 6.6.87.2-microsoft-standard-WSL2').os, 'wsl');
  assert.equal(detectPlatform('linux', 'Linux version 6.8.0-45-generic (buildd@lcy02)').os, 'linux');
  assert.equal(detectPlatform('win32').os, 'other');
});

test('preflight: 가짜 명령으로 전체, 뉴스 피드 호스트도 확인, 비밀값 파일 안 건드림', async () => {
  const calls: string[] = [];
  const run = async (cmd: string, args: string[]) => {
    calls.push(`${cmd} ${args.join(' ')}`);
    if (cmd === 'curl' && args.includes('-I')) {
      const url = args.at(-1)!;
      return url.includes('anthropic') ? { code: 6, stdout: '000 0.0', stderr: 'curl: (6) Could not resolve host' } : { code: 0, stdout: '200 0.1', stderr: '' };
    }
    if (cmd === 'docker' && args[0] === 'info') return { code: 0, stdout: '29.0.0|Docker Desktop|8589934592', stderr: '' };
    if (cmd === 'df') return { code: 0, stdout: 'h\n/dev/x 1 1 99999999 1% /', stderr: '' };
    if (cmd === 'gitleaks') return { code: 127, stdout: '', stderr: '' };
    return { code: 0, stdout: `${cmd} 1.0\n`, stderr: '' };
  };
  const checks = await preflight(REPO, run);
  const by = (l: string) => checks.find((c) => c.label === l);
  assert.equal(by('Claude API')?.level, 'fail');
  assert.equal(by('GitHub')?.level, 'ok');
  assert.equal(by('gitleaks')?.level, 'warn');
  assert.equal(by('Docker 엔진')?.level, 'ok');
  assert.ok(checks.some((c) => c.label.startsWith('뉴스 ')), '뉴스 피드 호스트');
  assert.ok(!calls.some((c) => /\.env/.test(c)));
});

test('judgeNode: 나노클로 마법사 최소값(22.23.4 / 24.22.1 / 26.12.1)을 따름', async () => {
  const { judgeNode, nanoclawNodeOk } = await import('./naru/preflight.ts');
  assert.equal(judgeNode('v22.23.4').level, 'ok');
  assert.equal(judgeNode('v22.20.0').level, 'fail'); // naru 스크립트는 되지만 마법사가 거절
  assert.equal(judgeNode('v26.3.0').level, 'fail'); // 회사 맥 11/23 — 26 줄은 26.12.1 이상
  assert.equal(judgeNode('v26.12.1').level, 'warn');
  assert.equal(judgeNode('v24.22.1').level, 'warn');
  assert.equal(judgeNode('v20.19.0').level, 'fail');
  assert.equal(nanoclawNodeOk('v23.11.0'), false);
  assert.equal(nanoclawNodeOk('v27.0.0'), true);
  assert.equal(nanoclawNodeOk('v22.24.0-rc.1'), false);
});
