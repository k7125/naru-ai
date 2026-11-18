// node --test scripts/calendar-tools.test.ts
// n8n 워크플로(tool-find_free_slots, tool-create_event)의 코드 노드를 그대로 꺼내 돌려 본다.
// 지금 시각은 mock.timers로 고정한다 (2026-11-20(금) 10:03 한국 시간).
import assert from 'node:assert/strict';
import { test, mock, beforeEach, afterEach } from 'node:test';
import { loadCodeNode, runCode, type Item } from './briefing-sources.ts';

const NOW = Date.parse('2026-11-20T10:03:00+09:00');
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
afterEach(() => mock.timers.reset());

const it = (json: Record<string, any>): Item => ({ json });
const ev = (summary: string, s: string, e: string, extra: Record<string, any> = {}) =>
  it({ id: `id-${summary}-${s}`, summary, start: { dateTime: `${s}:00+09:00` }, end: { dateTime: `${e}:00+09:00` }, ...extra });
const allDay = (summary: string, d: string) => it({ id: `ad-${summary}`, summary, start: { date: d }, end: { date: d } });
const run = async (wf: string, node: string, input: Item[], nodes?: Record<string, Item[]>) =>
  (await runCode(await loadCodeNode(wf, node), { input, nodes }))[0].json;
const throwsMsg = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => re.test(e.message));

// ── find_free_slots: Validate Input ──

const ffsValidate = (j: Record<string, any>) => run('tool-find_free_slots', 'Validate Input', [it(j)]);

test('ffs 입력: 날짜·길이 정상, 조회 범위는 그날 하루', async () => {
  const v = await ffsValidate({ date: ' 2026-11-21 ', durationMinutes: '60' });
  assert.deepEqual(v, {
    date: '2026-11-21', weekday: '토', isToday: false, durationMinutes: 60, excludeEventId: null,
    timeMin: '2026-11-21T00:00:00+09:00', timeMax: '2026-11-22T00:00:00+09:00',
  });
  assert.equal((await ffsValidate({ date: '2026-11-20', durationMinutes: 30 })).isToday, true);
});

test('ffs 입력: 잘못된 값은 오류', async () => {
  await throwsMsg(ffsValidate({ date: '2026/11/21', durationMinutes: 60 }), /형식/);
  await throwsMsg(ffsValidate({ date: '2026-02-30', durationMinutes: 60 }), /존재하지 않는/);
  await throwsMsg(ffsValidate({ date: '2026-11-19', durationMinutes: 60 }), /지난 날짜/);
  await throwsMsg(ffsValidate({ date: '2027-02-01', durationMinutes: 60 }), /60일/);
  for (const d of [5, 481, 30.5, '1h', '', null, '60; rm']) {
    await throwsMsg(ffsValidate({ date: '2026-11-21', durationMinutes: d }), /durationMinutes/);
  }
});

// ── find_free_slots: Find Slots ──

const findSlots = async (date: string, dur: number, events: Item[]) => {
  const v = await ffsValidate({ date, durationMinutes: dur });
  return run('tool-find_free_slots', 'Find Slots', events.length ? events : [it({})], { 'Validate Input': [it(v)] });
};

test('ffs: 데모 월요일 일정 사이 빈 구간 (점심 제외)', async () => {
  const d = '2026-11-23';
  const r = await findSlots(d, 60, [
    ev('데일리 스탠드업', `${d}T09:30`, `${d}T09:45`),
    ev('결제 지연 장애 회고', `${d}T11:00`, `${d}T12:00`),
    ev('주간 플랫폼 회의', `${d}T16:00`, `${d}T17:00`),
  ]);
  assert.equal(r.status, 'ok');
  assert.equal(r.busyCount, 3);
  assert.deepEqual(r.freeSlots, [
    { start: `${d}T09:45`, end: `${d}T11:00`, minutes: 75 },
    { start: `${d}T13:00`, end: `${d}T16:00`, minutes: 180 },
    { start: `${d}T17:00`, end: `${d}T18:00`, minutes: 60 },
  ]);
  assert.equal(r.searchedFrom, undefined);
});

test('ffs: 길이보다 짧은 구간은 빼고, 겹친 일정·근무 시간 밖 일정도 처리', async () => {
  const d = '2026-11-23';
  const r = await findSlots(d, 90, [
    ev('아침', `${d}T08:00`, `${d}T09:30`),
    ev('A', `${d}T13:00`, `${d}T14:30`),
    ev('B', `${d}T14:00`, `${d}T15:00`),
    ev('저녁', `${d}T17:30`, `${d}T19:00`),
  ]);
  assert.deepEqual(r.freeSlots.map((s: any) => [s.start.slice(11), s.end.slice(11)]), [['09:30', '12:00'], ['15:00', '17:30']]);
});

test('ffs: 한가함·취소 일정은 막지 않고, 종일 일정은 목록으로만', async () => {
  const d = '2026-11-23';
  const r = await findSlots(d, 60, [
    ev('참고용', `${d}T09:00`, `${d}T18:00`, { transparency: 'transparent' }),
    ev('취소됨', `${d}T09:00`, `${d}T18:00`, { status: 'cancelled' }),
    allDay('연차', d),
  ]);
  assert.deepEqual(r.allDayEvents, ['연차']);
  assert.equal(r.busyCount, 0);
  assert.equal(r.freeSlots.length, 2);
  assert.equal(r.weekend, false);
});

test('ffs: 오늘이면 지금(10:03 → 10:10) 이후부터, 주말 표시', async () => {
  const today = await findSlots('2026-11-20', 30, []);
  assert.equal(today.searchedFrom, '2026-11-20T10:10');
  assert.equal(today.freeSlots[0].start, '2026-11-20T10:10');
  const sat = await findSlots('2026-11-21', 30, []);
  assert.equal(sat.weekend, true);
});

test('ffs: 오늘 근무 시간이 끝났으면 빈 구간 없음', async () => {
  mock.timers.setTime(Date.parse('2026-11-20T18:30:00+09:00'));
  const r = await findSlots('2026-11-20', 30, []);
  assert.deepEqual(r.freeSlots, []);
  assert.equal(r.searchedFrom, null);
});

// ── create_event: Validate Input ──

const ceValidate = (j: Record<string, any>) => run('tool-create_event', 'Validate Input', [it(j)]);

test('ce 입력: [나루] 표시·고정 설명·표시값, 시각은 한국 시간', async () => {
  const v = await ceValidate({ title: '  PR #482   리뷰 ', start: '2026-11-23T14:00', end: '2026-11-23T15:00:00+09:00' });
  assert.equal(v.title, '[나루] PR #482 리뷰');
  assert.equal(v.start, '2026-11-23T14:00');
  assert.equal(v.end, '2026-11-23T15:00');
  assert.equal(v.durationMinutes, 60);
  assert.deepEqual(v.body, {
    summary: '[나루] PR #482 리뷰',
    description: '[나루] 나루가 사용자 승인을 받아 등록한 일정입니다.',
    start: { dateTime: '2026-11-23T14:00:00+09:00', timeZone: 'Asia/Seoul' },
    end: { dateTime: '2026-11-23T15:00:00+09:00', timeZone: 'Asia/Seoul' },
    transparency: 'opaque',
    extendedProperties: { private: { naru: '1' } },
  });
  assert.deepEqual(Object.keys(v.body).sort(), ['description', 'end', 'extendedProperties', 'start', 'summary', 'transparency']);
});

test('ce 입력: 제목의 [나루] 중복·제어 문자 정리', async () => {
  const v = await ceValidate({ title: '[나루] [ 나루 ]코드\n리뷰\u202e', start: '2026-11-23T14:00', end: '2026-11-23T15:00' });
  assert.equal(v.title, '[나루] 코드 리뷰');
});

test('ce 입력: 잘못된 값은 오류', async () => {
  const ok = { title: '리뷰', start: '2026-11-23T14:00', end: '2026-11-23T15:00' };
  await throwsMsg(ceValidate({ ...ok, title: '  [나루] ' }), /비어/);
  await throwsMsg(ceValidate({ ...ok, title: 123 }), /문자열/);
  await throwsMsg(ceValidate({ ...ok, title: '가'.repeat(61) }), /60자/);
  await throwsMsg(ceValidate({ ...ok, start: '2026-11-23T14:00Z' }), /형식/);
  await throwsMsg(ceValidate({ ...ok, start: '2026-11-23T14:00:00+00:00' }), /형식/);
  await throwsMsg(ceValidate({ ...ok, start: '2026-11-23T25:00' }), /존재하지 않는/);
  await throwsMsg(ceValidate({ ...ok, end: '2026-11-23T14:05' }), /10~480분/);
  await throwsMsg(ceValidate({ ...ok, end: '2026-11-23T13:00' }), /10~480분/);
  await throwsMsg(ceValidate({ ...ok, start: '2026-11-23T23:00', end: '2026-11-24T01:00' }), /같은 날/);
  await throwsMsg(ceValidate({ ...ok, start: '2026-11-20T09:00', end: '2026-11-20T10:00' }), /지난 시각/);
  await throwsMsg(ceValidate({ ...ok, start: '2027-02-01T14:00', end: '2027-02-01T15:00' }), /60일/);
});

test('ce 입력: 자정에 끝나는 일정과 방금 지난 시각(5분 이내)은 받음', async () => {
  assert.equal((await ceValidate({ title: 'x', start: '2026-11-23T23:00', end: '2026-11-24T00:00' })).durationMinutes, 60);
  assert.equal((await ceValidate({ title: 'x', start: '2026-11-20T10:00', end: '2026-11-20T10:30' })).start, '2026-11-20T10:00');
});

// ── create_event: Check Conflicts / Format ──

const check = async (events: Item[]) => {
  const v = await ceValidate({ title: 'PR #482 리뷰', start: '2026-11-23T14:00', end: '2026-11-23T15:00' });
  return run('tool-create_event', 'Check Conflicts', events.length ? events : [it({})], { 'Validate Input': [it(v)] });
};

test('ce 겹침: 없으면 create, 경계에 닿는 일정은 겹침 아님', async () => {
  const r = await check([ev('앞', '2026-11-23T13:00', '2026-11-23T14:00'), ev('뒤', '2026-11-23T15:00', '2026-11-23T16:00')]);
  assert.equal(r.action, 'create');
  assert.equal(r.body.summary, '[나루] PR #482 리뷰');
  assert.equal((await check([])).action, 'create');
});

test('ce 겹침: 겹치면 conflict (한가함·취소·종일은 무시)', async () => {
  const r = await check([
    ev('결제 재시도 정책 논의', '2026-11-23T14:00', '2026-11-23T14:30'),
    ev('참고', '2026-11-23T14:00', '2026-11-23T15:00', { transparency: 'transparent' }),
    ev('취소', '2026-11-23T14:00', '2026-11-23T15:00', { status: 'cancelled' }),
    allDay('연차', '2026-11-23'),
  ]);
  assert.equal(r.action, 'conflict');
  assert.deepEqual(r.conflicts.map((c: any) => [c.title, c.start, c.end, c.naru]),
    [['결제 재시도 정책 논의', '2026-11-23T14:00', '2026-11-23T14:30', false]]);
});

test('ce 겹침: 같은 [나루] 일정이 이미 있으면 already_exists', async () => {
  const r = await check([ev('[나루] PR #482 리뷰', '2026-11-23T14:00', '2026-11-23T15:00', { extendedProperties: { private: { naru: '1' } } })]);
  assert.equal(r.action, 'already_exists');
  assert.equal(r.event.naru, true);
});

test('ce 결과: 등록 성공·실패·연결 실패', async () => {
  const v = await ceValidate({ title: '리뷰', start: '2026-11-23T14:00', end: '2026-11-23T15:00' });
  const fmt = (j: Record<string, any>) => run('tool-create_event', 'Format Created', [it(j)], { 'Validate Input': [it(v)] });
  assert.deepEqual(await fmt({ statusCode: 200, body: { id: 'abc', summary: '[나루] 리뷰', htmlLink: 'https://x' } }), {
    status: 'created', calendar: '나루 데모',
    event: { id: 'abc', title: '[나루] 리뷰', start: '2026-11-23T14:00', end: '2026-11-23T15:00' },
  });
  const auth = await fmt({ statusCode: 401, body: { error: { message: 'Invalid Credentials' } } });
  assert.equal(auth.status, 'error');
  assert.equal(auth.error.code, 'auth_failed');
  const other = await fmt({ statusCode: 400, body: { error: { message: 'Bad Request' } } });
  assert.deepEqual(other.error, { code: 'calendar_error', httpStatus: 400, message: 'Bad Request' });
  const net = await fmt({ error: { message: 'timeout' } });
  assert.equal(net.error.code, 'request_failed');
  assert.match(net.error.message, /get_today_events/);
});

test('ce 결과: 등록하지 않은 이유', async () => {
  const fmt = (j: Record<string, any>) => run('tool-create_event', 'Format Not Created', [it(j)]);
  assert.equal((await fmt({ action: 'already_exists', event: { id: 'x' } })).status, 'already_exists');
  const c = await fmt({ action: 'conflict', conflicts: [{ title: 'A' }] });
  assert.equal(c.status, 'conflict');
  assert.match(c.message, /find_free_slots/);
});

// ── 워크플로 모양 ──

test('워크플로: 캘린더는 "나루 데모"만, 등록 주소 고정, 참석자 없음', async () => {
  const { readFile } = await import('node:fs/promises');
  const load = async (n: string) => JSON.parse(await readFile(new URL(`../n8n/workflows/${n}.json`, import.meta.url), 'utf8'));
  const base = (await load('tool-get_today_events')).nodes.find((n: any) => n.type === 'n8n-nodes-base.googleCalendar');
  const calId: string = base.parameters.calendar.value;
  for (const name of ['tool-find_free_slots', 'tool-create_event']) {
    const wf = await load(name);
    const cals = wf.nodes.filter((n: any) => n.type === 'n8n-nodes-base.googleCalendar');
    assert.equal(cals.length, 1);
    assert.equal(cals[0].parameters.operation, 'getAll');
    assert.equal(cals[0].parameters.calendar.value, calId);
    const raw = JSON.stringify(wf);
    assert.doesNotMatch(raw, /attendees/);
  }
  const ce = await load('tool-create_event');
  const http = ce.nodes.filter((n: any) => n.type === 'n8n-nodes-base.httpRequest');
  assert.equal(http.length, 1);
  assert.equal(http[0].parameters.method, 'POST');
  assert.equal(http[0].parameters.url,
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(calId)}/events`);
  assert.deepEqual(http[0].parameters.queryParameters.parameters, [{ name: 'sendUpdates', value: 'none' }]);
  assert.equal(http[0].parameters.nodeCredentialType, 'googleCalendarOAuth2Api');
  const trig = ce.nodes.find((n: any) => n.type === 'n8n-nodes-base.executeWorkflowTrigger');
  assert.deepEqual(trig.parameters.workflowInputs.values.map((v: any) => v.name), ['title', 'start', 'end']);
});
