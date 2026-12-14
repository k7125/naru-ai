// node --test scripts/naru-doctor.test.ts
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import {
  composeImage, expectedTools, findNanoclawLabel, judgeGoogle, judgeLaunchd, judgeMcp, judgeN8nContainer, judgeNanoclawVersion,
  judgePortBinding, judgeProvider, judgeSync, judgeTasks, parseNcl, summarize,
} from './naru/doctor.ts';
process.env.NARU_PLATFORM = 'darwin'; // 이 파일은 맥 분기(launchctl·plist) 시험 — 리눅스 작업 공간에서 돌려도 맥으로 본다 (S-4)

test('composeImage: 저장소 docker-compose.yml 의 n8n 이미지', async () => {
  const img = composeImage(await readFile(new URL('../docker-compose.yml', import.meta.url), 'utf8'));
  assert.match(img ?? '', /^docker\.n8n\.io\/n8nio\/n8n:\d+\.\d+\.\d+$/);
});

test('judgeN8nContainer', () => {
  assert.equal(judgeN8nContainer('running|img:1|0\n', 0, 'img:1').level, 'ok');
  assert.equal(judgeN8nContainer('running|img:1|0', 0, 'img:2').level, 'warn');
  assert.equal(judgeN8nContainer('exited|img:1|3', 0, 'img:1').level, 'fail');
  assert.equal(judgeN8nContainer('', 1, 'img:1').level, 'fail');
  assert.match(judgeN8nContainer('running|img:1|2', 0, 'img:1').detail, /재시작 2번/);
});

test('judgePortBinding: 127.0.0.1 만 허용', () => {
  assert.equal(judgePortBinding('127.0.0.1:5678\n', 0).level, 'ok');
  assert.equal(judgePortBinding('0.0.0.0:5678\n[::]:5678\n', 0).level, 'fail');
  assert.equal(judgePortBinding('127.0.0.1:5678\n0.0.0.0:5678', 0).level, 'fail');
  assert.equal(judgePortBinding('', 1).level, 'fail');
});

test('findNanoclawLabel: launchctl list 에서 com.nanoclaw* 찾기', () => {
  const out = 'PID\tStatus\tLabel\n123\t0\tcom.apple.x\n456\t0\tcom.nanoclaw-v2-ad32e9f1\n789\t0\tcom.naru-ai.naru-exec\n';
  assert.equal(findNanoclawLabel(out), 'com.nanoclaw-v2-ad32e9f1');
  assert.equal(findNanoclawLabel('PID\tStatus\tLabel\n'), undefined);
});

test('judgeLaunchd', () => {
  assert.equal(judgeLaunchd('x', '\tstate = running\n\tpid = 9\n', 0, 'h').level, 'ok');
  const stopped = judgeLaunchd('x', '\tstate = not running\n\tlast exit code = 78\n', 0, 'h');
  assert.equal(stopped.level, 'fail');
  assert.match(stopped.detail, /78/);
  assert.equal(judgeLaunchd('x', '', 113, 'h').detail, '등록 안 됨');
});

test('judgeNanoclawVersion', () => {
  assert.equal(judgeNanoclawVersion('v2026.10.0\n', 0, 'v2026.10.0', 0).level, 'ok');
  assert.equal(judgeNanoclawVersion('v2026.10.0', 0, null, 0).level, 'warn');
  assert.match(judgeNanoclawVersion('v2026.10.0', 0, null, 0).hint ?? '', /v2026\.10\.0/);
  assert.equal(judgeNanoclawVersion('v2026.11.0', 0, 'v2026.10.0', 2).level, 'warn');
  assert.match(judgeNanoclawVersion('v2026.10.0', 0, 'v2026.10.0', 3).detail, /바뀐 파일 3개/);
  assert.equal(judgeNanoclawVersion('', 128, 'x', 0).level, 'fail');
  const pin = 'v2026.11.0-beta.1-11-g9cceb160';
  assert.equal(judgeNanoclawVersion('v2026.11.0-beta.1-14-gaaaaaaa', 0, pin, 0, ['naru: x', 'setup: apply add-slack', 'naru: y']).level, 'ok');
  const odd = judgeNanoclawVersion('v2026.11.0-beta.1-15-g260344c', 0, pin, 0, ['naru: x', 'chore: 무언가', 'setup: apply add-slack']);
  assert.equal(odd.level, 'warn');
  assert.match(odd.detail, /아닌 커밋 1개: "chore: 무언가"/);
  assert.match(odd.hint ?? '', /log --oneline 9cceb160\.\.HEAD/);
});

test('judgeProvider: claude 기본·명시는 정상, 모델이 남았거나 opencode면 경고', () => {
  const f = (data: unknown) => parseNcl(JSON.stringify({ ok: true, data }));
  assert.equal(judgeProvider(f({ provider: null, model: null })).level, 'ok');
  assert.equal(judgeProvider(f({ provider: 'claude', model: '' })).level, 'ok');
  assert.equal(judgeProvider(f({ provider: 'claude', model: 'google/gemini-3.7-flash' })).level, 'warn');
  assert.equal(judgeProvider(f({ provider: 'opencode', model: '' })).level, 'warn');
  assert.equal(judgeProvider(parseNcl('not json')).level, 'fail');
  assert.equal(judgeProvider(parseNcl(JSON.stringify({ ok: false, error: { code: 'x', message: 'nope' } }))).level, 'fail');
});

test('judgeTasks: 아침 브리핑 하나, 회의 목표 작업은 알림', () => {
  const frame = (rows: unknown[]) => parseNcl(JSON.stringify({ ok: true, data: rows }));
  const b = { series_id: 'morning-briefing-ab12', status: 'active', recurrence: '30 8 * * 1-5', process_after: '2026-11-23 23:30' };
  const ok = judgeTasks(frame([b, { series_id: 'weekly-plan-0001' }]), 'morning-briefing');
  assert.equal(ok[0]!.level, 'ok');
  assert.equal(ok.at(-1)!.detail, '1개');
  assert.equal(judgeTasks(frame([]), 'morning-briefing')[0]!.level, 'fail');
  assert.equal(judgeTasks(frame([b, { ...b, series_id: 'morning-briefing-cd34' }]), 'morning-briefing')[0]!.level, 'warn');
  const g = judgeTasks(frame([b, { series_id: 'goal-meeting-diet-9f9f' }]), 'morning-briefing');
  assert.equal(g[1]!.label, '회의 목표 작업');
  assert.equal(judgeTasks(undefined, 'morning-briefing')[0]!.level, 'fail');
});

test('judgeSync: briefing.ts sync --dry-run 출력으로 판정', () => {
  const same = 'unchanged naru/briefing/morning-briefing.md → briefing/morning-briefing.md\nunchanged naru/standing-instructions.md → instructions.prepend.md (표시 구간만)\n(dry-run: 실제로 쓰지 않음)\n';
  assert.equal(judgeSync(same, 0, '').level, 'ok');
  const diff = same.replace('unchanged naru/briefing', 'updated   naru/briefing');
  const j = judgeSync(diff, 0, '');
  assert.equal(j.level, 'warn');
  assert.match(j.detail, /naru\/briefing\/morning-briefing\.md/);
  assert.equal(judgeSync('', 1, '오류: 원본이 없습니다: data/mock/menu/weekly-menu.png').level, 'warn');
});

test('judgeGoogle: 7일 만료 기준', () => {
  const now = new Date('2026-11-22T10:00:00Z');
  assert.equal(judgeGoogle(undefined, now).level, 'warn');
  assert.equal(judgeGoogle('2026-11-20T10:00:00Z', now).level, 'ok');
  assert.match(judgeGoogle('2026-11-20T10:00:00Z', now).detail, /5일 남음/);
  assert.equal(judgeGoogle('2026-11-17T09:00:00Z', now).level, 'warn');
  assert.equal(judgeGoogle('2026-11-15T09:00:00Z', now).level, 'fail');
  assert.equal(judgeGoogle('garbage', now).level, 'warn');
});

test('expectedTools·judgeMcp: 저장소 mcp_naru.json 과 tools/list 비교', async () => {
  const wf = JSON.parse(await readFile(new URL('../n8n/workflows/mcp_naru.json', import.meta.url), 'utf8'));
  const exp = expectedTools(wf);
  assert.ok(exp.includes('get_today_events') && exp.includes('move_event'));
  assert.ok(!exp.some((n) => /Trigger/.test(n)));
  const list = (names: string[]) => `${JSON.stringify({ jsonrpc: '2.0', id: 2, result: { tools: names.map((name) => ({ name, inputSchema: { properties: { name: {} } } })) } }, null, 2)}\n\n== 도구별 입력 이름 (inputSchema.properties) ==\nx: y\n`;
  assert.equal(judgeMcp(list(exp), 0, '', exp).level, 'ok');
  const miss = judgeMcp(list(exp.filter((n) => n !== 'move_event').concat('extra_tool')), 0, '', exp);
  assert.equal(miss.level, 'warn');
  assert.match(miss.detail, /없음: move_event/);
  assert.match(miss.detail, /extra_tool/);
  assert.equal(judgeMcp('', 1, '오류: initialize 실패 (HTTP 401)', exp).level, 'fail');
  assert.equal(judgeMcp('garbage', 0, '', exp).level, 'fail');
});

test('summarize: 실패가 있으면 failed 수', () => {
  const s = summarize([{ level: 'ok', label: 'a', detail: '1' }, { level: 'warn', label: 'b', detail: '2', hint: 'h' }, { level: 'fail', label: 'c', detail: '3' }]);
  assert.equal(s.failed, 1);
  assert.equal(s.warned, 1);
  assert.match(s.text, /→ h/);
  assert.match(summarize([{ level: 'ok', label: 'a', detail: '1' }]).text, /모두 정상/);
});

test('summarize compact (12/14): ✅·quiet ℹ️ 는 숨기고 개수만, ⚠️·❌·ℹ️ 는 해결 명령과 함께, 끝에 전부 보기', () => {
  const checks = [
    { level: 'ok' as const, label: 'Node', detail: 'v22' },
    { level: 'ok' as const, label: 'Docker', detail: 'up' },
    { level: 'info' as const, label: '그 밖의 루틴', detail: '0개', quiet: true },
    { level: 'info' as const, label: '아침 브리핑', detail: '멈춤', hint: '다시 보내줘' },
    { level: 'warn' as const, label: '깨우기 예약', detail: '없음', hint: 'wake install' },
  ];
  const s = summarize(checks, { compact: true, moreHint: 'doctor --all' });
  const lines = s.text.split('\n');
  assert.equal(lines[0], '✅ 정상 2개 · ℹ️ 참고 2개');
  assert.doesNotMatch(s.text, /Node|Docker|그 밖의 루틴/);
  assert.match(s.text, /아침 브리핑/);
  assert.match(s.text, /깨우기 예약.*없음\n     → wake install/);
  assert.equal(lines.at(-1), '⚠️  확인 필요 1개 (문제 없음) · 전부 보기: doctor --all');
  assert.equal(s.warned, 1);
  // 모두 정상이면 한 줄
  assert.equal(summarize(checks.slice(0, 3), { compact: true, moreHint: 'doctor --all' }).text, '✅ 모두 정상 (3개) · 전부 보기: doctor --all');
  // 실패 수는 짧게 봐도 같음 (종료 코드)
  assert.equal(summarize([{ level: 'fail', label: 'n8n', detail: '꺼짐' }], { compact: true }).failed, 1);
  // 기본(전부)은 예전 그대로
  assert.match(summarize(checks).text, /Node/);
});

test('padWide: 한글은 2칸으로 센다', async () => {
  const { padWide } = await import('./naru/doctor.ts');
  assert.equal(padWide('Node', 8), 'Node    ');
  assert.equal(padWide('나루', 8), '나루    ');
  assert.equal(padWide('n8n 포트', 8), 'n8n 포트 ');
});

test('parseAt: 한국 시간 지난 날짜만', async () => {
  const { parseAt } = await import('./naru/doctor.ts');
  const now = new Date('2026-11-22T08:00:00Z');
  assert.equal(parseAt(undefined, now), now.toISOString());
  assert.equal(parseAt('2026-11-19', now), '2026-11-18T15:00:00.000Z');
  assert.equal(parseAt('2026-11-19 22:30', now), '2026-11-19T13:30:00.000Z');
  assert.throws(() => parseAt('2026-11-30', now), /앞으로의 날짜/);
  assert.throws(() => parseAt('11/19', now), /형식/);
  assert.throws(() => parseAt('2026-13-40', now));
});

test('judgeProvider: profile 이 gemini 면 opencode 가 정상', async () => {
  const { judgeProvider, parseNcl } = await import('./naru/doctor.ts');
  const f = (data: unknown) => parseNcl(JSON.stringify({ ok: true, data }));
  assert.equal(judgeProvider(f({ provider: 'opencode', model: '' }), 'opencode').level, 'ok');
  assert.equal(judgeProvider(f({ provider: null, model: null }), 'opencode').level, 'warn');
  assert.equal(judgeProvider(f({ provider: 'opencode', model: '' }), 'claude').level, 'warn');
});

test('judgeRepos: check-config 결과 → 이름·숨김 개수, 실패면 설정 오류', async () => {
  const { judgeRepos } = await import('./naru/doctor.ts');
  const out = JSON.stringify({ ok: true, repos: [{ name: 'a', commitSubjects: true }, { name: 'b', commitSubjects: false }] });
  const r = judgeRepos(out, 0, '');
  assert.equal(r.level, 'ok');
  assert.match(r.detail, /2개 \(a, b\), 커밋 제목 숨김 1개/);
  assert.equal(judgeRepos('', 1, '설정 오류:\n- repos.a.dir 폴더가 없음: a').level, 'fail');
  const withLocal = JSON.stringify({ ok: true, repos: [{ name: 'a', localFiles: 'ignore-untracked' }, { name: 'b', localFiles: 'strict' }] });
  assert.match(judgeRepos(withLocal, 0, '').detail, /로컬 파일 허용 1개/);
});

test('judgeNanoclawVersion: 고정값 위에 마법사 커밋(setup: apply …)만 있으면 정상, 다른 커밋이 섞이면 경고', async () => {
  const { judgeNanoclawVersion } = await import('./naru/doctor.ts');
  const tag = 'v2026.11.0-beta.1-11-g9cceb160';
  assert.equal(judgeNanoclawVersion('v2026.11.0-beta.1-14-gec605a5e', 0, tag, 0, ['setup: apply add-slack', 'setup: apply add-x']).level, 'ok');
  assert.equal(judgeNanoclawVersion('v2026.11.0-beta.1-14-gec605a5e', 0, tag, 0, ['setup: apply add-slack', 'fix: something']).level, 'warn');
  const withPatch = judgeNanoclawVersion('v2026.11.0-beta.1-13-gaaaaaaa', 0, tag, 0, ['naru: slack 인스턴스별 API 주소', 'setup: apply add-slack']);
  assert.equal(withPatch.level, 'ok', '우리 패치 커밋(naru: …)도 정상');
  assert.match(withPatch.detail, /마법사 커밋 1개 \+ naru 패치 1개/);
  assert.equal(judgeNanoclawVersion('v2026.11.0-beta.1-14-gec605a5e', 0, tag, 0).level, 'warn');
});
