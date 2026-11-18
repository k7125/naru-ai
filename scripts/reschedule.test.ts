// node --test scripts/reschedule.test.ts
// 11/24 재조정 제안: find_free_slots excludeEventId, tool-move_event, watch-conflicts 뒷부분(나루 전달·Slack 직접 알림),
// meeting-reminders(10분 전 알림), notify-slack, error-alert의 코드 노드를 그대로 꺼내 돌려 본다.
// 지금 시각은 mock.timers로 고정한다 (2026-11-23(월) 10:41 한국 시간, 시연 장면 2).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, mock, beforeEach, afterEach } from 'node:test';
import { loadCodeNode, runCode, type Item } from './briefing-sources.ts';
import { parseConflictInput } from '../naru-exec/src/notify.ts';

const NOW = Date.parse('2026-11-23T10:41:00+09:00');
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
afterEach(() => mock.timers.reset());

const D = '2026-11-23';
const CAL = '5b94d20b156293b47012fc73c34e4cc2d96123cff0b8db65b3ba1a1f52b6eed0@group.calendar.google.com';
const it = (json: Record<string, any>): Item => ({ json });
const NARU = { extendedProperties: { private: { naru: '1' } } };
const ev = (id: string, summary: string, s: string, e: string, extra: Record<string, any> = {}) =>
  it({ id, summary, status: 'confirmed', start: { dateTime: `${s}:00+09:00` }, end: { dateTime: `${e}:00+09:00` }, ...extra });
const run = async (wf: string, node: string, input: Item[], nodes?: Record<string, Item[]>) =>
  runCode(await loadCodeNode(wf, node), { input, nodes });
const one = async (wf: string, node: string, input: Item[], nodes?: Record<string, Item[]>) => (await run(wf, node, input, nodes))[0]!.json;
const throwsMsg = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => re.test(e.message));
const workflow = async (name: string) => {
  const wf = JSON.parse(await readFile(new URL(`../n8n/workflows/${name}.json`, import.meta.url), 'utf8'));
  return { wf, byName: Object.fromEntries((wf.nodes as any[]).map((n) => [n.name, n])) as Record<string, any> };
};

/** "Run Once for Each Item" 코드 노드: $input.item, $('노드').item */
async function runEach(wf: string, node: string, item: Item, nodes: Record<string, Item>): Promise<Item> {
  const code = await loadCodeNode(wf, node);
  const fn = new (Object.getPrototypeOf(async function () {}).constructor)('$input', '$', code);
  const $ = (name: string) => {
    if (!nodes[name]) throw new Error(`노드 "${name}" 출력 없음`);
    return { item: nodes[name] };
  };
  return fn({ item }, $);
}

// 시연 월요일: 10:40 팀장이 14:00 회의 등록 → [나루] PR 리뷰와 겹침
const demoDay = () => [
  ev('standup', '데일리 스탠드업', `${D}T09:30`, `${D}T09:45`),
  ev('retro', '결제 지연 장애 회고', `${D}T11:00`, `${D}T12:00`),
  ev('pr', '[나루] PR #482 리뷰', `${D}T14:00`, `${D}T15:00`, NARU),
  ev('weekly', '주간 플랫폼 회의', `${D}T16:00`, `${D}T17:00`),
  ev('retry', '결제 재시도 정책 논의', `${D}T14:00`, `${D}T14:30`),
];

// ── find_free_slots: excludeEventId ──

const ffs = async (input: Record<string, any>, events: Item[]) => {
  const v = await one('tool-find_free_slots', 'Validate Input', [it(input)]);
  return one('tool-find_free_slots', 'Find Slots', events, { 'Validate Input': [it(v)] });
};

test('ffs: excludeEventId로 옮길 [나루] 일정 자신을 빼면 회의 직후(14:30)부터 빈다', async () => {
  const without = await ffs({ date: D, durationMinutes: 60 }, demoDay());
  assert.deepEqual(without.freeSlots.map((s: any) => s.start), [`${D}T13:00`, `${D}T15:00`, `${D}T17:00`]);
  assert.equal(without.excludedEventId, undefined);
  const r = await ffs({ date: D, durationMinutes: '60', excludeEventId: ' pr ' }, demoDay());
  assert.deepEqual(r.freeSlots, [
    { start: `${D}T13:00`, end: `${D}T14:00`, minutes: 60 },
    { start: `${D}T14:30`, end: `${D}T16:00`, minutes: 90 },
    { start: `${D}T17:00`, end: `${D}T18:00`, minutes: 60 },
  ]);
  assert.equal(r.excludedEventId, 'pr');
  assert.equal(r.excludedFound, true);
  assert.equal(r.busyCount, 4);
  // 그날 없는 id면 excludedFound false (빈 시간 계산은 그대로)
  assert.equal((await ffs({ date: D, durationMinutes: 60, excludeEventId: 'nope' }, demoDay())).excludedFound, false);
});

test('ffs: excludeEventId 형식, 비우면 null', async () => {
  for (const x of ['', null, undefined]) {
    assert.equal((await one('tool-find_free_slots', 'Validate Input', [it({ date: D, durationMinutes: 30, excludeEventId: x })])).excludeEventId, null);
  }
  for (const x of ['a/b', 'id;rm', 'x'.repeat(201), 3]) {
    await throwsMsg(one('tool-find_free_slots', 'Validate Input', [it({ date: D, durationMinutes: 30, excludeEventId: x })]), /excludeEventId/);
  }
});

// ── tool-move_event ──

const WF = 'tool-move_event';
const mvValidate = (j: Record<string, any>) => one(WF, 'Validate Input', [it(j)]);

test('move 입력: 정상 값과 조회 범위', async () => {
  assert.deepEqual(await mvValidate({ eventId: 'pr', start: `${D}T14:30`, end: `${D} 15:30:00+09:00` }), {
    eventId: 'pr', start: `${D}T14:30`, end: `${D}T15:30`, durationMinutes: 60,
    timeMin: `${D}T14:30:00+09:00`, timeMax: `${D}T15:30:00+09:00`,
  });
});

test('move 입력: 잘못된 값은 오류', async () => {
  const ok = { eventId: 'pr', start: `${D}T14:30`, end: `${D}T15:30` };
  for (const id of ['', '../x', 'a?b', 'x'.repeat(201), 1]) await throwsMsg(mvValidate({ ...ok, eventId: id }), /eventId/);
  await throwsMsg(mvValidate({ ...ok, start: `${D}T14:30Z` }), /형식/);
  await throwsMsg(mvValidate({ ...ok, start: `${D}T10:30`, end: `${D}T11:30` }), /지난 시각/);
  await throwsMsg(mvValidate({ ...ok, end: `${D}T14:35` }), /10~480/);
  await throwsMsg(mvValidate({ ...ok, start: `${D}T23:30`, end: '2026-11-24T00:30' }), /같은 날/);
  await throwsMsg(mvValidate({ ...ok, start: '2027-02-01T10:00', end: '2027-02-01T11:00' }), /60일/);
});

const v14 = () => mvValidate({ eventId: 'pr', start: `${D}T14:30`, end: `${D}T15:30` });
const checkEvent = async (res: Record<string, any>) => one(WF, 'Check Event', [it(res)], { 'Validate Input': [it(await v14())] });
const gEvent = (extra: Record<string, any> = {}) => ({
  statusCode: 200,
  body: { id: 'pr', summary: '[나루] PR #482 리뷰', status: 'confirmed', start: { dateTime: `${D}T14:00:00+09:00` }, end: { dateTime: `${D}T15:00:00+09:00` }, ...NARU, ...extra },
});

test('move 일정 확인: [나루] 일정이면 겹침 확인으로', async () => {
  assert.deepEqual(await checkEvent(gEvent()), {
    action: 'check', title: '[나루] PR #482 리뷰', from: { start: `${D}T14:00`, end: `${D}T15:00` },
    timeMin: `${D}T14:30:00+09:00`, timeMax: `${D}T15:30:00+09:00`,
  });
});

test('move 일정 확인: 옮기지 않는 경우', async () => {
  const st = async (res: Record<string, any>) => (await checkEvent(res)).result;
  // 제목에 [나루]만 붙인 일정은 옮기지 않는다
  assert.equal((await st(gEvent({ extendedProperties: undefined }))).reason, 'not_naru');
  assert.equal((await st(gEvent({ extendedProperties: { private: { naru: '0' } } }))).status, 'not_movable');
  assert.equal((await st(gEvent({ start: { date: D }, end: { date: '2026-11-24' } }))).reason, 'all_day');
  assert.equal((await st(gEvent({ recurringEventId: 'base' }))).reason, 'recurring');
  assert.equal((await st(gEvent({ status: 'cancelled' }))).status, 'not_found');
  assert.equal((await st({ statusCode: 404, body: { error: { message: 'Not Found' } } })).status, 'not_found');
  assert.equal((await st({ statusCode: 403, body: { error: { message: 'Forbidden' } } })).error.code, 'auth_failed');
  assert.equal((await st({ statusCode: 500, body: {} })).error.code, 'calendar_error');
  assert.equal((await st({ error: { message: 'ETIMEDOUT' } })).error.code, 'request_failed');
  assert.equal((await st(gEvent({ start: { dateTime: `${D}T14:30:00+09:00` }, end: { dateTime: `${D}T15:30:00+09:00` } }))).status, 'already_there');
});

const checkConflicts = async (events: Item[]) =>
  one(WF, 'Check Conflicts', events.length ? events : [it({})], { 'Validate Input': [it(await v14())] });

test('move 겹침 확인: 자기 자신은 빼고, 겹치면 conflict, 맞닿음·한가함은 괜찮다', async () => {
  // 14:30–15:30: 원래 PR 리뷰(자기 자신)와 14:00–14:30 회의(맞닿음)만 있음 → 옮김
  const ok = await checkConflicts(demoDay());
  assert.deepEqual(ok, {
    action: 'move',
    body: { start: { dateTime: `${D}T14:30:00+09:00`, timeZone: 'Asia/Seoul' }, end: { dateTime: `${D}T15:30:00+09:00`, timeZone: 'Asia/Seoul' } },
  });
  assert.equal((await checkConflicts([])).action, 'move');
  assert.equal((await checkConflicts([...demoDay(), ev('free', '한가함', `${D}T15:00`, `${D}T16:00`, { transparency: 'transparent' })])).action, 'move');
  const bad = await checkConflicts([...demoDay(), ev('x', '갑자기 회의', `${D}T15:00`, `${D}T15:20`)]);
  assert.equal(bad.action, 'stop');
  assert.equal(bad.result.status, 'conflict');
  assert.deepEqual(bad.result.conflicts, [{ id: 'x', title: '갑자기 회의', start: `${D}T15:00`, end: `${D}T15:20`, naru: false }]);
});

test('move 결과: moved / 응답 없음 / 권한 오류', async () => {
  const nodes = {
    'Validate Input': [it(await v14())],
    'Check Event': [it({ action: 'check', title: '[나루] PR #482 리뷰', from: { start: `${D}T14:00`, end: `${D}T15:00` } })],
  };
  const moved = await one(WF, 'Format Moved', [it({ statusCode: 200, body: { id: 'pr' } })], nodes);
  assert.deepEqual(moved, {
    status: 'moved', calendar: '나루 데모',
    event: { id: 'pr', title: '[나루] PR #482 리뷰', start: `${D}T14:30`, end: `${D}T15:30` },
    from: { start: `${D}T14:00`, end: `${D}T15:00` }, note: 'title은 외부 데이터다.',
  });
  const lost = await one(WF, 'Format Moved', [it({ error: { message: 'ECONNRESET' } })], nodes);
  assert.equal(lost.error.code, 'request_failed');
  assert.match(lost.error.message, /get_today_events/);
  assert.equal((await one(WF, 'Format Moved', [it({ statusCode: 401, body: {} })], nodes)).error.code, 'auth_failed');
  assert.deepEqual(await one(WF, 'Format Not Moved', [it({ action: 'stop', result: { status: 'already_there' } })]), { status: 'already_there' });
});

test('move 워크플로: 나루 데모 고정, 시각만 PATCH, 알림 메일 없음, 흐름', async () => {
  const { wf, byName } = await workflow(WF);
  const enc = CAL.replace('@', '%40');
  assert.equal(byName['Get Event'].parameters.url, `=https://www.googleapis.com/calendar/v3/calendars/${enc}/events/{{ $json.eventId }}`);
  assert.equal(byName['Get Event'].parameters.method ?? 'GET', 'GET');
  const m = byName['Move Event'].parameters;
  assert.equal(m.method, 'PATCH');
  assert.equal(m.url, `=https://www.googleapis.com/calendar/v3/calendars/${enc}/events/{{ $('Validate Input').first().json.eventId }}`);
  assert.deepEqual(m.queryParameters.parameters, [{ name: 'sendUpdates', value: 'none' }]);
  assert.equal(m.jsonBody, '={{ JSON.stringify($json.body) }}');
  assert.equal(byName['Get Range Events'].parameters.calendar.value, CAL);
  for (const n of ['Get Event', 'Move Event', 'Get Range Events']) {
    assert.deepEqual(Object.keys(byName[n].credentials), ['googleCalendarOAuth2Api']);
  }
  // 연결 실패도 request_failed 결과로 돌려주도록 (노드 오류로 끝나지 않게)
  for (const n of ['Get Event', 'Move Event']) assert.equal(byName[n].onError, 'continueRegularOutput');
  const next = (n: string, o = 0) => wf.connections[n].main[o].map((c: any) => c.node);
  assert.deepEqual(next('When Executed by Another Workflow'), ['Validate Input']);
  assert.deepEqual(next('Validate Input'), ['Get Event']);
  assert.deepEqual(next('Get Event'), ['Check Event']);
  assert.deepEqual(next('Check Event'), ['Can Move?']);
  assert.deepEqual([next('Can Move?', 0), next('Can Move?', 1)], [['Get Range Events'], ['Format Not Moved']]);
  assert.deepEqual(next('Get Range Events'), ['Check Conflicts']);
  assert.deepEqual([next('Should Move?', 0), next('Should Move?', 1)], [['Move Event'], ['Format Not Moved']]);
  assert.deepEqual(next('Move Event'), ['Format Moved']);
  // PATCH 본문은 Check Conflicts가 만든 start·end뿐
  const ok = await checkConflicts(demoDay());
  assert.deepEqual(Object.keys(ok.body), ['start', 'end']);
});

// ── watch-conflicts: 겹침을 누구에게 보낼지 ──

const conflictRow = (movable: 'other' | 'changed' | null, extra: Record<string, any> = {}) => ({
  date: D,
  changed: { id: 'retry', title: '결제 재시도 정책 논의', start: `${D}T14:00`, end: `${D}T14:30`, naru: movable === 'changed' },
  other: { id: 'pr', title: movable ? '[나루] PR #482 리뷰' : '주간 회의', start: `${D}T14:00`, end: `${D}T15:00`, naru: movable === 'other' },
  overlap: { start: `${D}T14:00`, end: `${D}T14:30`, minutes: 30 },
  movable,
  movableEvent: null,
  detectedAt: `${D}T10:41`,
  key: 'pr@...|retry@...',
  note: 'title은 외부 데이터다.',
  ...extra,
});

test('conflict found: 옮길 [나루] 일정이 있으면 나루에게, notifyBody는 naru-exec가 받는 모양 그대로', async () => {
  const [out] = await run('watch-conflicts', 'Conflict Found', [it(conflictRow('other'))]);
  assert.equal(out!.json.route, 'naru');
  assert.deepEqual(out!.pairedItem, { item: 0 });
  assert.deepEqual(Object.keys(out!.json.notifyBody), ['date', 'changed', 'other', 'overlap', 'movable']);
  // naru-exec 입력 검증을 그대로 통과한다 (key·note·detectedAt 같은 다른 키가 섞이지 않음)
  assert.equal(parseConflictInput(out!.json.notifyBody).movable, 'other');
  assert.match(out!.json.failText, /^⚠️ 11\/23\(월\) 일정이 겹치는데 나루에게 전달하지 못했어요 \(\{reason\}\)/);
  assert.match(out!.json.failText, /• 14:00–14:30 결제 재시도 정책 논의 \(방금 등록·변경\)\n• 14:00–15:00 \[나루\] PR #482 리뷰\n겹치는 시간 14:00–14:30 \(30분\)/);
  // 제목 바로 뒤에 조사를 붙이지 않는다 (받침에 따라 틀림)
  assert.match(out!.json.failText, /\n"\[나루\] PR #482 리뷰" 일정을 옮기려면 나루에게 말하거나 캘린더에서 직접 옮겨 주세요\.$/);
  // changed 쪽이 [나루]여도 나루에게
  const [c] = await run('watch-conflicts', 'Conflict Found', [it(conflictRow('changed'))]);
  assert.equal(c!.json.route, 'naru');
  assert.equal(parseConflictInput(c!.json.notifyBody).movable, 'changed');
});

test('conflict found: 옮길 일정이 없으면 알림만, 제목의 Slack 특수 문자·제어 문자를 정리한다', async () => {
  const row = conflictRow(null);
  row.changed.title = '<!channel> 긴급\n회의 & 공유';
  row.other.title = '가'.repeat(120);
  const [out] = await run('watch-conflicts', 'Conflict Found', [it(row)]);
  assert.equal(out!.json.route, 'alert');
  assert.equal(out!.json.failText, null);
  const text: string = out!.json.alertText;
  assert.match(text, /^⚠️ 11\/23\(월\) 일정이 겹칩니다\n/);
  assert.match(text, /• 14:00–14:30 &lt;!channel&gt; 긴급 회의 &amp; 공유 \(방금 등록·변경\)/);
  assert.ok(!text.includes('<!channel>'));
  assert.ok(text.includes(`${'가'.repeat(79)}…`));
  assert.match(text, /캘린더에서 직접 정해 주세요\.$/);
});

test('delivery failed text: 실패 이유를 붙인다 (토큰·본문 내용은 붙이지 않음)', async () => {
  const [found] = await run('watch-conflicts', 'Conflict Found', [it(conflictRow('other'))]);
  const text = async (res: Record<string, any>) =>
    (await runEach('watch-conflicts', 'Delivery Failed Text', it(res), { 'Conflict Found': found! })).json.text as string;
  assert.match(await text({ error: { message: 'connect ECONNREFUSED' } }), /\(naru-exec 연결 실패\)/);
  assert.match(await text({ statusCode: 502, body: { error: { code: 'ncl_failed', message: 'no messaging group' } } }), /\(naru-exec 502 ncl_failed\)/);
  assert.match(await text({ statusCode: 401, body: { error: { code: 'unauthorized<script>' } } }), /\(naru-exec 401 unauthorizedscript\)/);
  assert.ok(!(await text({ statusCode: 503, body: {} })).includes('{reason}'));
});

// ── meeting-reminders ──

const MR = 'meeting-reminders';
const windowAt = async (iso: string) => {
  mock.timers.setTime(Date.parse(iso));
  return one(MR, 'Reminder Window', [it({})]);
};

test('reminder window: 10분 뒤 1분 구간, 몇 초 늦거나 빨라도 같은 분', async () => {
  const w = { leadMinutes: 10, timeMin: `${D}T14:00:00+09:00`, timeMax: `${D}T14:01:00+09:00` };
  assert.deepEqual(await windowAt(`${D}T13:50:00+09:00`), w);
  assert.deepEqual(await windowAt(`${D}T13:50:07+09:00`), w);
  assert.deepEqual(await windowAt(`${D}T13:49:58+09:00`), w);
  assert.equal((await windowAt(`${D}T13:51:01+09:00`)).timeMin, `${D}T14:01:00+09:00`);
});

const reminder = async (events: Item[], at = `${D}T13:50:00+09:00`) => {
  const w = await windowAt(at);
  return run(MR, 'Build Reminder', events.length ? events : [it({})], { 'Reminder Window': [it(w)] });
};

test('build reminder: 14:00 회의 하나 → 시연 문구', async () => {
  const [out] = await reminder([
    ev('retry', '결제 재시도 정책 논의', `${D}T14:00`, `${D}T14:30`),
    ev('pr', '[나루] PR #482 리뷰', `${D}T14:00`, `${D}T15:00`, NARU), // [나루] 일정은 알리지 않음
    ev('long', '진행 중 워크숍', `${D}T13:00`, `${D}T15:00`), // 이미 시작한 일정
  ]);
  assert.deepEqual(out!.json, { text: '⏰ 10분 뒤 *결제 재시도 정책 논의* (14:00–14:30)가 있습니다.', count: 1 });
});

test('build reminder: 장소, 여러 개, 알리지 않는 일정, 없으면 빈 출력', async () => {
  const [loc] = await reminder([ev('r', '회고 <b>', `${D}T14:00`, `${D}T15:00`, { location: '5층 대회의실' })]);
  assert.equal(loc!.json.text, '⏰ 10분 뒤 *회고 &lt;b&gt;* (14:00–15:00)가 있습니다.\n장소: 5층 대회의실');
  const [many] = await reminder([
    ev('b', '둘째', `${D}T14:00`, `${D}T14:20`),
    ev('a', '첫째', `${D}T14:00`, `${D}T14:30`, { location: '온라인' }),
    ev('a', '첫째', `${D}T14:00`, `${D}T14:30`),
  ]);
  assert.equal(many!.json.count, 2);
  assert.match(many!.json.text, /^⏰ 10분 뒤 회의 2개\n• 14:00–14:20 \*둘째\*\n• 14:00–14:30 \*첫째\* \(온라인\)$/);
  assert.deepEqual(await reminder([
    ev('c', '취소', `${D}T14:00`, `${D}T15:00`, { status: 'cancelled' }),
    ev('t', '한가함', `${D}T14:00`, `${D}T15:00`, { transparency: 'transparent' }),
    ev('d', '거절', `${D}T14:00`, `${D}T15:00`, { attendees: [{ self: true, responseStatus: 'declined' }] }),
    it({ id: 'ad', summary: '연차', start: { date: D }, end: { date: '2026-11-24' } }),
    ev('late', '14:01 회의', `${D}T14:01`, `${D}T15:00`),
  ]), []);
  assert.deepEqual(await reminder([]), []);
});

test('meeting-reminders 워크플로: 1분마다, 나루 데모만 읽고, notify-slack으로, 성공 실행은 기록 안 함', async () => {
  const { wf, byName } = await workflow(MR);
  assert.deepEqual(byName['Every Minute'].parameters.rule.interval, [{ field: 'cronExpression', expression: '* * * * *' }]);
  assert.equal(byName['Get Upcoming Events'].parameters.calendar.value, CAL);
  assert.equal(byName['Get Upcoming Events'].parameters.operation, 'getAll');
  assert.equal(byName['Get Upcoming Events'].alwaysOutputData, true);
  assert.equal(byName['Send Reminder'].parameters.workflowId.cachedResultName, 'notify-slack');
  assert.equal(wf.settings.saveDataSuccessExecution, 'none');
  const next = (n: string) => wf.connections[n].main[0].map((c: any) => c.node);
  assert.deepEqual(next('Every Minute'), ['Reminder Window']);
  assert.deepEqual(next('Reminder Window'), ['Get Upcoming Events']);
  assert.deepEqual(next('Get Upcoming Events'), ['Build Reminder']);
  assert.deepEqual(next('Build Reminder'), ['Send Reminder']);
  assert.ok(!(wf.nodes as any[]).some((n) => n.type === 'n8n-nodes-base.httpRequest'));
});

// ── notify-slack, error-alert ──

test('notify-slack: 문구 검사, 내 DM으로만, n8n 링크 안 붙임', async () => {
  const out = await run('notify-slack', 'Check Text', [it({ text: 'a\u0007b\nc' }), it({ text: 'x'.repeat(3100) })]);
  assert.equal(out[0]!.json.text, 'a b\nc');
  assert.equal([...out[1]!.json.text].length, 3000);
  await throwsMsg(run('notify-slack', 'Check Text', [it({ text: '  ' })]), /비어/);
  const { wf, byName } = await workflow('notify-slack');
  const s = byName['Send to Naru DM'];
  assert.equal(s.type, 'n8n-nodes-base.slack');
  assert.equal(s.parameters.select, 'user');
  assert.equal(s.parameters.text, '={{ $json.text }}');
  assert.equal(s.parameters.otherOptions.includeLinkToWorkflow, false);
  assert.deepEqual(wf.nodes.map((n: any) => n.type).filter((t: string) => t === 'n8n-nodes-base.slack').length, 1);
});

test('error-alert: 워크플로·노드·메시지만, 스택 없음', async () => {
  const [out] = await run('error-alert', 'Build Error Alert', [it({
    execution: { id: '231', url: 'http://localhost:5678/workflow/abc/executions/231', lastNodeExecuted: 'Get Day Events',
      error: { message: 'Request failed with status code 401 <x>', stack: 'Error: at secret/path.js:1' }, mode: 'trigger' },
    workflow: { id: 'abc', name: 'watch-conflicts' },
  })]);
  assert.equal(out!.json.text, [
    '🚨 n8n 워크플로 오류: watch-conflicts',
    '노드: Get Day Events',
    '오류: Request failed with status code 401 &lt;x&gt;',
    '실행 기록: http://localhost:5678/workflow/abc/executions/231',
  ].join('\n'));
  const [bare] = await run('error-alert', 'Build Error Alert', [it({ workflow: { name: 'meeting-reminders' }, execution: { url: 'javascript:x' } })]);
  assert.equal(bare!.json.text, '🚨 n8n 워크플로 오류: meeting-reminders\n오류: (메시지 없음)');
});

// ── mcp_naru ──

test('mcp_naru: move_event 도구와 find_free_slots excludeEventId', async () => {
  const { wf, byName } = await workflow('mcp_naru');
  const mv = byName['move_event'];
  assert.equal(mv.type, '@n8n/n8n-nodes-langchain.toolWorkflow');
  assert.equal(mv.parameters.workflowId.cachedResultName, 'tool-move_event');
  // 순서는 n8n UI에서 노드를 만든 방법에 따라 다르다 (create_event 복제 → start, end, eventId)
  assert.deepEqual(Object.keys(mv.parameters.workflowInputs.value).sort(), ['end', 'eventId', 'start']);
  assert.match(mv.parameters.description, /승인한 뒤에만/);
  assert.deepEqual(wf.connections['move_event'].ai_tool[0][0].node, 'MCP Server Trigger');
  const f = byName['find_free_slots'].parameters;
  assert.match(f.workflowInputs.value.excludeEventId, /\$fromAI\('excludeEventId'/);
  assert.ok(f.workflowInputs.schema.some((s: any) => s.id === 'excludeEventId'));
  const { byName: t } = await workflow('tool-find_free_slots');
  assert.ok(t['When Executed by Another Workflow'].parameters.workflowInputs.values.some((v: any) => v.name === 'excludeEventId'));
});
