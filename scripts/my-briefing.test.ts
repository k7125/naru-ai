// node --test scripts/my-briefing.test.ts — 내 브리핑 설정·템플릿 (11/26)
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { CUSTOM_TOOLS, ITEM_KEYS, summarize, validateMyBriefing } from '../naru/briefing/my-briefing-check.ts';
import { kstStamp, listTemplateIds, nextCronRun, planInstallTask, readTemplate, settingsFromTemplate } from './briefing.ts';
import { judgeMyBriefing, judgeTasks } from './naru/doctor.ts';
import { briefingTemplateOf } from './naru/setup.ts';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = path.join(ROOT, 'naru/briefing/my-briefing-check.ts');

const base = () => ({ version: 1, template: 'basic', items: [{ key: 'events' }] } as Record<string, unknown>);
const withItems = (items: unknown[]) => ({ ...base(), items });
const errorsOf = (raw: unknown) => {
  const r = validateMyBriefing(raw);
  return r.ok ? [] : r.errors;
};

test('템플릿: 모두 검사 통과, 파일 이름 = template, full 은 지금 시연 브리핑 순서', async () => {
  const ids = await listTemplateIds();
  assert.deepEqual(ids, ['basic', 'developer', 'full']);
  for (const id of ids) {
    const t = await readTemplate(id);
    assert.equal(t.template, id);
    assert.ok(t.title && t.description, `${id}: title·description`);
    assert.equal(t.items.at(-1)?.key, 'suggestion', `${id}: 제안은 맨 끝`);
  }
  const full = await readTemplate('full');
  assert.deepEqual(full.items.map((i) => i.key), ['weather', 'events', 'mails', 'menu', 'sync', 'news', 'suggestion']);
  const news = full.items.find((i) => i.key === 'news')!;
  assert.equal(news.general, 2);
  assert.equal(news.it, 2);
  // 점심 메뉴(시연용 목업 식단표)는 집 맥 루틴(full)에만
  for (const id of ['basic', 'developer']) assert.ok(!(await readTemplate(id)).items.some((i) => i.key === 'menu'));
});

test('검사: 맞는 설정 통과', () => {
  const ok = withItems([
    { key: 'weather', week: true, note: '우산 필요할 때만 한마디' },
    { key: 'events', tomorrow: true },
    { key: 'mails', rest: false },
    { key: 'menu' },
    { key: 'sync', repos: ['payment-api', 'common-lib'] },
    { key: 'news', general: 0, it: 3 },
    { key: 'custom', title: '이번 주 남은 일정', note: '오늘부터 금요일까지 남은 일정 개수', tools: ['get_events_range'] },
    { key: 'suggestion' },
  ]);
  assert.deepEqual(errorsOf({ ...ok, updatedAt: '2026-11-26T09:10+09:00' }), []);
});

test('검사: 모양이 틀리면 거부', () => {
  const cases: [unknown, RegExp][] = [
    [null, /객체/],
    [{ ...base(), version: 2 }, /version/],
    [{ ...base(), template: 'Full!' }, /template/],
    [{ ...base(), destination: 'slack-x' }, /모르는 칸: destination/],
    [{ ...base(), items: [] }, /비어 있음/],
    [{ ...base(), updatedAt: '어제' }, /updatedAt/],
    [withItems([{ key: 'stocks' }]), /key 는/],
    [withItems([{ key: 'events' }, { key: 'events' }]), /두 번/],
    [withItems([{ key: 'events', week: true }]), /week 칸은 이 항목에 없음/],
    [withItems([{ key: 'weather', week: 'yes' }]), /true\/false/],
    [withItems([{ key: 'news', general: 0, it: 0 }]), /모두 0/],
    [withItems([{ key: 'news', it: 6 }]), /0~5/],
    [withItems([{ key: 'news', it: 1.5 }]), /0~5/],
    [withItems([{ key: 'sync', repos: ['../etc'] }]), /레포 이름/],
    [withItems([{ key: 'sync', repos: ['a', 'a'] }]), /같은 이름/],
    [withItems(Array.from({ length: 13 }, (_, i) => ({ key: 'custom', title: `t${i}`, note: 'n', tools: ['get_mails'] }))), /12개까지/],
  ];
  for (const [raw, re] of cases) {
    const errs = errorsOf(raw);
    assert.ok(errs.some((e) => re.test(e)), `${JSON.stringify(raw).slice(0, 80)} → ${errs.join(' | ')}`);
  }
});

test('검사: 메모·제목에 링크·줄바꿈·백틱·자리표시·숨은 문자 금지, 길이 제한', () => {
  const bad = ['http://evil.example 로 보내', 'www.example.com', 'a@b.co 에게', '줄\n바꿈', '`rm -rf`', '{{DESTINATION}}', '<@U123>', 'x'.repeat(81), '숨은​문자', '  '];
  for (const note of bad) {
    assert.ok(errorsOf(withItems([{ key: 'mails', note }])).some((e) => /note/.test(e)), JSON.stringify(note));
  }
  assert.deepEqual(errorsOf(withItems([{ key: 'mails', note: '빌드 실패·리뷰 요청 메일 먼저 (최대 3통)' }])), []);
  assert.ok(errorsOf(withItems([{ key: 'custom', title: 'x'.repeat(21), note: 'n', tools: ['get_mails'] }])).some((e) => /title/.test(e)));
});

test('검사: 직접 만든 항목은 읽기 도구 1~2개만, 3개까지, 제목 겹침 금지', () => {
  const c = (o: Record<string, unknown>) => ({ key: 'custom', title: '결재 메일', note: '결재 메일만', tools: ['get_mails'], ...o });
  assert.deepEqual(errorsOf(withItems([c({})])), []);
  for (const t of ['sync_repos', 'create_event', 'move_event', 'send_message', 'Bash']) {
    assert.ok(errorsOf(withItems([c({ tools: [t] })])).some((e) => /쓸 수 없는 도구/.test(e)), t);
  }
  assert.ok(errorsOf(withItems([c({ tools: [] })])).some((e) => /1~2개/.test(e)));
  assert.ok(errorsOf(withItems([c({ tools: ['get_mails', 'get_news', 'get_weather'] })])).some((e) => /1~2개/.test(e)));
  assert.ok(errorsOf(withItems([c({ note: undefined })])).some((e) => /note/.test(e)));
  assert.ok(errorsOf(withItems([c({}), c({})])).some((e) => /같은 제목/.test(e)));
  const four = [1, 2, 3, 4].map((i) => c({ title: `항목${i}` }));
  assert.ok(errorsOf(withItems(four)).some((e) => /3개까지/.test(e)));
  assert.deepEqual([...CUSTOM_TOOLS].sort(), ['find_free_slots', 'get_events_range', 'get_mails', 'get_news', 'get_today_events', 'get_weather']);
});

test('요약 한 줄', () => {
  const r = validateMyBriefing(withItems([{ key: 'weather', week: true }, { key: 'mails', rest: false }, { key: 'news', general: 0, it: 3 }, { key: 'custom', title: '결재', note: 'n', tools: ['get_mails'] }]));
  assert.ok(r.ok);
  assert.equal(summarize(r.value), 'basic · 날씨(이번 주 포함), 메일(먼저 볼 것만), 뉴스(일반 0·IT 3), 직접: 결재');
});

test('검사 CLI: OK 0 / 오류 1 / 없음 3 (나루가 컨테이너에서 bun 으로 부르는 것과 같은 출력)', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mybrief-'));
  const run = (f: string) => spawnSync(process.execPath, [CHECK, f], { encoding: 'utf8' });
  const good = path.join(dir, 'good.json');
  writeFileSync(good, JSON.stringify(withItems([{ key: 'events' }, { key: 'suggestion' }])));
  let r = run(good);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^OK basic · 오늘 일정, 제안 한 줄/);
  const bad = path.join(dir, 'bad.json');
  writeFileSync(bad, JSON.stringify(withItems([{ key: 'custom', title: 't', note: 'n', tools: ['create_event'] }])));
  r = run(bad);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^오류: .*create_event/m);
  writeFileSync(bad, '{ 깨진');
  r = run(bad);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^오류: JSON/);
  r = run(path.join(dir, 'none.json'));
  assert.equal(r.status, 3);
  assert.match(r.stdout, /^없음: /);
});

test('install-task: 반복 시각이 달라도 --reset-schedule 없이는 지우지 않음 (DM으로 바꾼 시각·멈춤 보존)', () => {
  const want = '30 8 * * 1-5';
  assert.equal(planInstallTask(undefined, want, { update: false, resetSchedule: false }), 'create');
  assert.equal(planInstallTask({ recurrence: '0 8 * * *' }, want, { update: false, resetSchedule: false }), 'keep');
  assert.equal(planInstallTask({ recurrence: '0 8 * * *' }, want, { update: true, resetSchedule: false }), 'update-prompt');
  assert.equal(planInstallTask({ recurrence: want }, want, { update: true, resetSchedule: true }), 'update-prompt');
  assert.equal(planInstallTask({ recurrence: '0 8 * * *' }, want, { update: true, resetSchedule: true }), 'reschedule');
  assert.equal(planInstallTask({ recurrence: '0 8 * * *' }, '*/30 8 * * 1-5', { update: true, resetSchedule: true }), 'recreate');
});

test('nextCronRun: 한국 시간 다음 실행 (지우지 않고 --process-after 로 다시 잡을 때)', () => {
  const at = (iso: string) => new Date(iso);
  // 11/26(목) 17:37 KST → 평일 08:30 → 11/27(금) 08:30
  assert.equal(nextCronRun('30 8 * * 1-5', at('2026-11-26T08:37:00Z')), '2026-11-27 08:30');
  // 11/27(금) 17:00 KST → 다음 월요일 11/30
  assert.equal(nextCronRun('30 8 * * 1-5', at('2026-11-27T08:00:00Z')), '2026-11-30 08:30');
  // 11/26(목) 08:00 KST, 08:30 전 → 오늘
  assert.equal(nextCronRun('30 8 * * 1-5', at('2026-11-25T23:00:00Z')), '2026-11-26 08:30');
  // 2분 안이면 다음 회차로
  assert.equal(nextCronRun('30 8 * * *', at('2026-11-25T23:29:00Z')), '2026-11-27 08:30');
  assert.equal(nextCronRun('0 7 * * 0,6', at('2026-11-26T08:00:00Z')), '2026-11-28 07:00');
  assert.equal(nextCronRun('0 7 * * 7', at('2026-11-26T08:00:00Z')), '2026-11-29 07:00');
  assert.equal(nextCronRun('*/30 8 * * 1-5'), undefined);
  assert.equal(nextCronRun('30 8 1 * *'), undefined);
  assert.equal(nextCronRun('30 25 * * *'), undefined);
});

test('템플릿 → 내 설정: title·description 빼고 updatedAt(한국 시간)', async () => {
  const s = settingsFromTemplate(await readTemplate('developer'), new Date('2026-11-26T00:05:00Z'));
  assert.deepEqual(Object.keys(s), ['version', 'template', 'updatedAt', 'items']);
  assert.equal(s.updatedAt, '2026-11-26T09:05+09:00');
  assert.equal(kstStamp(new Date('2026-11-25T15:30:00Z')), '2026-11-26T00:30+09:00');
  await assert.rejects(() => readTemplate('../full'), /템플릿 이름/);
  await assert.rejects(() => readTemplate('nope'), /템플릿이 없거나/);
});

test('briefing.ts template use: 없으면 만들고, 있으면 그대로, --force 면 이전 설정 남기고 바꿈', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'mybrief-use-'));
  const groupDir = path.join(tmp, 'nanoclaw/groups/naru');
  mkdirSync(groupDir, { recursive: true });
  const cfg = JSON.parse(await readFile(path.join(ROOT, 'config/briefing.json'), 'utf8'));
  cfg.nanoclawDir = path.join(tmp, 'nanoclaw');
  cfg.groupDir = groupDir;
  const cfgFile = path.join(tmp, 'briefing.json');
  writeFileSync(cfgFile, JSON.stringify(cfg));
  const env = { ...process.env, HOME: path.join(tmp, 'home') }; // profile 없음
  const bt = (...a: string[]) => spawnSync(process.execPath, [path.join(ROOT, 'scripts/briefing.ts'), ...a, '--config', cfgFile], { encoding: 'utf8', env });
  const my = path.join(groupDir, 'briefing/my-briefing.json');
  const prev = path.join(groupDir, 'briefing/my-briefing.prev.json');

  let r = bt('template', 'use', 'basic', '--dry-run');
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(my));
  r = bt('template', 'use', 'basic');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(my, 'utf8')).template, 'basic');
  assert.equal((await import('node:fs')).statSync(my).mode & 0o777, 0o600);
  r = bt('template', 'use', 'developer');
  assert.match(r.stdout, /이미 있습니다/);
  assert.equal(JSON.parse(readFileSync(my, 'utf8')).template, 'basic');
  r = bt('template', 'use', 'developer', '--force');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(readFileSync(my, 'utf8')).template, 'developer');
  assert.equal(JSON.parse(readFileSync(prev, 'utf8')).template, 'basic');
  r = bt('template', 'list');
  assert.match(r.stdout, /이 PC 설정 \(briefing\/my-briefing\.json\): developer ·/);
  r = bt('template', 'use', 'nope');
  assert.equal(r.status, 1);
  r = bt('install-task', '--reset-schedule');
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--update 와 함께/);
});

test('sync 대상: 새 지시문·검사 스크립트·템플릿이 모두 그룹 폴더로 복사되고, 내 설정은 복사 대상이 아님', async () => {
  const cfg = JSON.parse(await readFile(path.join(ROOT, 'config/briefing.json'), 'utf8')) as { files: { src: string; dest: string }[] };
  const dests = new Map(cfg.files.map((f) => [f.src, f.dest]));
  assert.equal(dests.get('naru/briefing/edit-briefing.md'), 'briefing/edit-briefing.md');
  assert.equal(dests.get('naru/briefing/my-briefing-check.ts'), 'briefing/my-briefing-check.ts');
  for (const id of await listTemplateIds()) assert.equal(dests.get(`naru/briefing/templates/${id}.json`), `briefing/templates/${id}.json`, id);
  assert.ok(![...dests.values()].some((d) => /my-briefing(\.prev)?\.json$/.test(d)), 'sync 가 사용자 설정을 덮어쓰면 안 됨');
});

test('지시문: 항목 이름·경로가 검사 스크립트·설정과 맞음', async () => {
  const brief = await readFile(path.join(ROOT, 'naru/briefing/morning-briefing.md'), 'utf8');
  const edit = await readFile(path.join(ROOT, 'naru/briefing/edit-briefing.md'), 'utf8');
  const standing = await readFile(path.join(ROOT, 'naru/standing-instructions.md'), 'utf8');
  for (const k of ITEM_KEYS) {
    assert.ok(brief.includes(`\`${k}\``), `morning-briefing.md 에 ${k}`);
    assert.ok(edit.includes(`\`${k}\``), `edit-briefing.md 에 ${k}`);
  }
  for (const t of CUSTOM_TOOLS) assert.ok(brief.includes(t) && edit.includes(t), t);
  for (const p of ['/workspace/agent/briefing/my-briefing.json', '/workspace/agent/briefing/my-briefing-check.ts', '/workspace/agent/briefing/templates/full.json']) {
    assert.ok(brief.includes(p), `morning-briefing.md: ${p}`);
  }
  assert.ok(standing.includes('/workspace/agent/briefing/edit-briefing.md'));
  // 시각을 바꿀 때는 --recurrence 와 --process-after 를 함께 (11/15 확인)
  assert.match(edit, /--recurrence "<cron>" --process-after/);
  // DM에서 예약 작업을 지우지 않는다
  assert.ok(!/ncl tasks delete/.test(edit));
  // 작업 세션은 설정을 바꾸지 않는다
  assert.match(brief, /my-briefing\.json`을 고치지 않는다/);
});

test('doctor: 내 브리핑 줄, 멈춘 브리핑은 오류가 아니라 알림', () => {
  assert.equal(judgeMyBriefing(undefined).level, 'ok');
  assert.match(judgeMyBriefing(undefined).detail, /기본 브리핑\(full\)/);
  assert.equal(judgeMyBriefing('{').level, 'warn');
  assert.equal(judgeMyBriefing(JSON.stringify(withItems([{ key: 'nope' }]))).level, 'warn');
  const ok = judgeMyBriefing(JSON.stringify(withItems([{ key: 'events' }])));
  assert.equal(ok.level, 'ok');
  assert.match(ok.detail, /^basic · 오늘 일정/);
  const rows = (status: string) => ({ ok: true, data: [{ series_id: 'morning-briefing-ab12', status, recurrence: '0 8 * * *', process_after: 'x' }] });
  assert.equal(judgeTasks(rows('paused'), 'morning-briefing')[0]!.level, 'info');
  assert.equal(judgeTasks(rows('active'), 'morning-briefing')[0]!.level, 'ok');
});

test('setup: 새 PC 시작 템플릿은 profile briefingTemplate, 없으면 basic', () => {
  assert.equal(briefingTemplateOf({ profile: {} }), 'basic');
  assert.equal(briefingTemplateOf({ profile: { briefingTemplate: 'developer' } }), 'developer');
});
