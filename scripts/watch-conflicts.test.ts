// node --test scripts/watch-conflicts.test.ts
// n8n 워크플로 watch-conflicts의 코드 노드(Pick Changed Events, Find Conflicts)를 그대로 꺼내 돌려 본다.
// 지금 시각은 mock.timers로 고정한다 (2026-11-23(월) 10:40 한국 시간, 시연 장면 2).
import assert from 'node:assert/strict';
import { test, mock, beforeEach, afterEach } from 'node:test';
import { loadCodeNode, runCode, type Item } from './briefing-sources.ts';

const WF = 'watch-conflicts';
const NOW = Date.parse('2026-11-23T10:40:00+09:00');
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
afterEach(() => mock.timers.reset());

const D = '2026-11-23';
const it = (json: Record<string, any>): Item => ({ json });
const NARU = { extendedProperties: { private: { naru: '1' } } };
const ev = (id: string, summary: string, s: string, e: string, extra: Record<string, any> = {}) =>
  it({ id, summary, status: 'confirmed', start: { dateTime: `${s}:00+09:00` }, end: { dateTime: `${e}:00+09:00` }, ...extra });

const pick = async (input: Item[]) => runCode(await loadCodeNode(WF, 'Pick Changed Events'), { input });
const find = async (changedIn: Item[], dayEvents: Item[]) => {
  const p = await pick(changedIn);
  assert.equal(p.length, 1, '바뀐 일정이 골라져야 한다');
  return runCode(await loadCodeNode(WF, 'Find Conflicts'), {
    input: dayEvents.length ? dayEvents : [it({})],
    nodes: { 'Pick Changed Events': p },
  });
};

// 데모 월요일 캘린더 + 08:31에 등록한 [나루] PR 리뷰
const demoDay = () => [
  ev('standup', '데일리 스탠드업', `${D}T09:30`, `${D}T09:45`),
  ev('retro', '결제 지연 장애 회고', `${D}T11:00`, `${D}T12:00`),
  ev('pr', '[나루] PR #482 리뷰', `${D}T14:00`, `${D}T15:00`, NARU),
  ev('weekly', '주간 플랫폼 회의', `${D}T16:00`, `${D}T17:00`),
];
const newMeeting = () => ev('retry', '결제 재시도 정책 논의', `${D}T14:00`, `${D}T14:30`);

// ── Pick Changed Events ──

test('pick: 바뀐 일정과 조회 기간(그날 하루)', async () => {
  const [{ json: p }] = await pick([newMeeting()]);
  assert.deepEqual(p, {
    changed: [{ id: 'retry', title: '결제 재시도 정책 논의', start: `${D}T14:00`, end: `${D}T14:30`, naru: false, recurring: false }],
    skipped: 0,
    timeMin: `${D}T00:00:00+09:00`,
    timeMax: '2026-11-24T00:00:00+09:00',
  });
});

test('pick: 시간을 막지 않는 일정·지난 일정·먼 일정은 빼고, 없으면 빈 출력', async () => {
  const out = await pick([
    ev('c', '취소', `${D}T14:00`, `${D}T15:00`, { status: 'cancelled' }),
    it({ id: 'ad', summary: '연차', start: { date: D }, end: { date: '2026-11-24' } }),
    ev('tr', '한가함', `${D}T14:00`, `${D}T15:00`, { transparency: 'transparent' }),
    ev('dec', '거절', `${D}T14:00`, `${D}T15:00`, { attendees: [{ email: 'me', self: true, responseStatus: 'declined' }] }),
    ev('past', '끝난 회의', `${D}T09:00`, `${D}T10:00`),
    ev('far', '다음 달', '2026-12-01T10:00', '2026-12-01T11:00'),
    it({ id: 'bad', summary: '시각 이상', start: { dateTime: 'x' }, end: { dateTime: 'y' } }),
    it({}),
  ]);
  assert.deepEqual(out, []);
});

test('pick: 진행 중인 일정은 보고, 7일째(11/30)까지 본다, 같은 id는 한 번만, 시작순', async () => {
  const [{ json: p }] = await pick([
    ev('d7', '7일 뒤', '2026-11-30T09:00', '2026-11-30T10:00'),
    ev('now', '진행 중', `${D}T10:30`, `${D}T11:30`),
    ev('now', '진행 중', `${D}T10:30`, `${D}T11:30`),
    ev('tmr', '내일 회의', '2026-11-24T14:00', '2026-11-24T15:00', { ...NARU, recurrence: ['RRULE:FREQ=WEEKLY'] }),
  ]);
  assert.deepEqual(p.changed.map((c: any) => [c.id, c.naru, c.recurring]), [['now', false, false], ['tmr', true, true], ['d7', false, false]]);
  assert.equal(p.timeMin, `${D}T00:00:00+09:00`);
  assert.equal(p.timeMax, '2026-12-01T00:00:00+09:00');
  // 8일째는 뺀다
  assert.deepEqual(await pick([ev('d8', '8일 뒤', '2026-12-01T09:00', '2026-12-01T10:00')]), []);
});

test('pick: 자정에 끝나는 일정은 다음 날을 조회하지 않는다, 상한 20개', async () => {
  const [{ json: p }] = await pick([ev('late', '야간', `${D}T22:00`, '2026-11-24T00:00')]);
  assert.equal(p.timeMax, '2026-11-24T00:00:00+09:00');
  const many = Array.from({ length: 25 }, (_, i) => ev(`m${i}`, `회의 ${i}`, `${D}T13:${String(i).padStart(2, '0')}`, `${D}T14:${String(i).padStart(2, '0')}`));
  const [{ json: q }] = await pick(many);
  assert.equal(q.changed.length, 20);
  assert.equal(q.skipped, 5);
});

// ── Find Conflicts ──

test('find: 시연 장면 — 새 회의가 [나루] PR 리뷰와 겹치면 PR 리뷰를 옮길 대상으로', async () => {
  const out = await find([newMeeting()], [...demoDay(), newMeeting()]);
  assert.equal(out.length, 1);
  const c = out[0].json;
  assert.deepEqual(c.changed, { id: 'retry', title: '결제 재시도 정책 논의', start: `${D}T14:00`, end: `${D}T14:30`, naru: false });
  assert.deepEqual(c.other, { id: 'pr', title: '[나루] PR #482 리뷰', start: `${D}T14:00`, end: `${D}T15:00`, naru: true });
  assert.deepEqual(c.overlap, { start: `${D}T14:00`, end: `${D}T14:30`, minutes: 30 });
  assert.equal(c.movable, 'other');
  assert.deepEqual(c.movableEvent, c.other);
  assert.equal(c.date, D);
  assert.equal(c.detectedAt, `${D}T10:40`);
  assert.match(c.note, /외부 데이터/);
});

test('find: 겹치지 않으면(맞닿기만 해도) 빈 출력', async () => {
  const m = ev('m', '15시 회의', `${D}T15:00`, `${D}T16:00`);
  assert.deepEqual(await find([m], [...demoDay(), m]), []);
});

test('find: 둘 다 [나루]가 아니면 옮길 일정 없음, [나루]를 회의 위로 옮기면 그 [나루]가 대상', async () => {
  const m = ev('m', '긴급 점검', `${D}T16:30`, `${D}T17:30`);
  const [a] = await find([m], [...demoDay(), m]);
  assert.equal(a.json.other.id, 'weekly');
  assert.equal(a.json.movable, null);
  assert.equal(a.json.movableEvent, null);

  const moved = ev('pr', '[나루] PR #482 리뷰', `${D}T16:00`, `${D}T17:00`, NARU);
  const day = demoDay().filter((e) => e.json.id !== 'pr').concat(moved);
  const [b] = await find([moved], day);
  assert.equal(b.json.other.id, 'weekly');
  assert.equal(b.json.movable, 'changed');
  assert.deepEqual(b.json.movableEvent, b.json.changed);
});

test('find: 둘 다 [나루]면 이미 있던 쪽을 옮긴다', async () => {
  const n = ev('n2', '[나루] 문서 정리', `${D}T14:30`, `${D}T15:30`, NARU);
  const [c] = await find([n], [...demoDay(), n]);
  assert.equal(c.json.other.id, 'pr');
  assert.equal(c.json.movable, 'other');
});

test('find: 제목에 [나루]만 붙인 일정은 옮길 대상이 아니다', async () => {
  const fake = ev('fake', '[나루] 가짜', `${D}T14:00`, `${D}T15:00`);
  const [c] = await find([newMeeting()], [newMeeting(), fake]);
  assert.equal(c.json.other.naru, false);
  assert.equal(c.json.movable, null);
});

test('find: 자기 자신·같은 반복 일정 회차·시간을 막지 않는 일정은 겹침이 아니다', async () => {
  const series = ev('ser', '반복 회의', `${D}T14:00`, `${D}T14:30`, { recurrence: ['RRULE:FREQ=DAILY'] });
  const day = [
    ev('ser_20261123T050000Z', '반복 회의', `${D}T14:00`, `${D}T14:30`, { recurringEventId: 'ser' }),
    ev('c', '취소', `${D}T14:00`, `${D}T15:00`, { status: 'cancelled' }),
    ev('tr', '한가함', `${D}T14:00`, `${D}T15:00`, { transparency: 'transparent' }),
    ev('dec', '거절', `${D}T14:00`, `${D}T15:00`, { attendees: [{ self: true, responseStatus: 'declined' }] }),
    it({ id: 'ad', summary: '종일', start: { date: D }, end: { date: '2026-11-24' } }),
  ];
  assert.deepEqual(await find([series], day), []);
});

test('find: 한 일정이 여러 일정과 겹치면 쌍마다 한 줄', async () => {
  const long = ev('long', '워크숍', `${D}T13:30`, `${D}T16:30`);
  const out = await find([long], [...demoDay(), long]);
  assert.deepEqual(out.map((o) => [o.json.other.id, o.json.overlap.minutes]), [['pr', 60], ['weekly', 30]]);
});

test('find: 서로 겹치는 두 일정이 같이 바뀌어도 한 번만', async () => {
  const a = ev('a', 'A', `${D}T14:00`, `${D}T15:00`);
  const b = ev('b', 'B', `${D}T14:30`, `${D}T15:30`);
  const out = await find([a, b], [a, b]);
  assert.equal(out.length, 1);
});

test('find: 같은 겹침은 어느 쪽이 바뀐 일정으로 들어와도, 제목이 바뀌어도 key가 같고, 시각이 바뀌면 key가 바뀐다', async () => {
  // 이미 알린 겹침은 다음 노드(Not Notified Yet)가 이 key로 거른다
  const keyOf = async (changed: Item, day: Item[]) => (await find([changed], day))[0].json.key;
  const k1 = await keyOf(newMeeting(), [...demoDay(), newMeeting()]);
  assert.equal(k1, 'pr@2026-11-23T14:00~2026-11-23T15:00|retry@2026-11-23T14:00~2026-11-23T14:30');
  const renamed = ev('retry', '결제 재시도 정책 논의 (자료 첨부)', `${D}T14:00`, `${D}T14:30`);
  assert.equal(await keyOf(renamed, [...demoDay(), renamed]), k1);
  assert.equal(await keyOf(demoDay()[2], [...demoDay(), newMeeting()]), k1);
  const later = ev('retry', '결제 재시도 정책 논의', `${D}T14:30`, `${D}T15:00`);
  assert.notEqual(await keyOf(later, [...demoDay(), later]), k1);
});

test('find: 워크플로 정적 데이터를 쓰지 않는다 (폴링 트리거가 덮어씀, troubleshooting 16번)', async () => {
  assert.doesNotMatch(await loadCodeNode(WF, 'Find Conflicts'), /\$getWorkflowStaticData/);
});

// ── 워크플로 모양 ──

test('워크플로: 두 트리거가 1분마다 나루 데모만 보고, 노드가 순서대로 이어진다', async () => {
  const { readFile } = await import('node:fs/promises');
  const wf = JSON.parse(await readFile(new URL('../n8n/workflows/watch-conflicts.json', import.meta.url), 'utf8'));
  const byName = Object.fromEntries((wf.nodes as any[]).map((n) => [n.name, n]));
  const CAL = '5b94d20b156293b47012fc73c34e4cc2d96123cff0b8db65b3ba1a1f52b6eed0@group.calendar.google.com';

  for (const [name, on] of [['Event Created', 'eventCreated'], ['Event Updated', 'eventUpdated']]) {
    const t = byName[name];
    assert.equal(t.type, 'n8n-nodes-base.googleCalendarTrigger');
    assert.equal(t.parameters.triggerOn, on);
    assert.deepEqual(t.parameters.pollTimes, { item: [{ mode: 'everyMinute' }] });
    assert.equal(t.parameters.calendarId.value, CAL);
    assert.deepEqual(wf.connections[name].main[0].map((c: any) => c.node), ['Pick Changed Events']);
  }
  const g = byName['Get Day Events'];
  assert.equal(g.parameters.calendar.value, CAL);
  assert.equal(g.parameters.operation, 'getAll');
  assert.equal(g.parameters.options.recurringEventHandling, 'expand');
  const next = (n: string) => wf.connections[n].main[0].map((c: any) => c.node);
  assert.deepEqual(next('Pick Changed Events'), ['Get Day Events']);
  assert.deepEqual(next('Get Day Events'), ['Find Conflicts']);
  assert.deepEqual(next('Find Conflicts'), ['Not Notified Yet']);
  assert.deepEqual(next('Not Notified Yet'), ['Remember Conflict', 'Conflict Found']);
  // 11/24: 옮길 [나루] 일정이 있으면 나루에게, 없으면 Slack 알림만, 전달 실패도 Slack에 직접
  assert.deepEqual(next('Conflict Found'), ['Has Movable?']);
  assert.deepEqual(wf.connections['Has Movable?'].main.map((o: any[]) => o.map((c) => c.node)), [['Notify Naru'], ['Alert Conflict']]);
  assert.deepEqual(next('Notify Naru'), ['Delivered?']);
  assert.deepEqual(wf.connections['Delivered?'].main.map((o: any[]) => o.map((c) => c.node)), [['Naru Notified'], ['Delivery Failed Text']]);
  assert.deepEqual(next('Delivery Failed Text'), ['Alert Delivery Failed']);
  // 이미 알린 겹침: 데이터 테이블 naru_conflicts의 key 열로 거르고, 새 겹침은 key를 넣는다
  const nn = byName['Not Notified Yet'];
  const rc = byName['Remember Conflict'];
  for (const n of [nn, rc]) {
    assert.equal(n.type, 'n8n-nodes-base.dataTable');
    assert.deepEqual(n.parameters.dataTableId, { __rl: true, value: 'naru_conflicts', mode: 'name' });
  }
  assert.equal(nn.parameters.operation, 'rowNotExists');
  assert.deepEqual(nn.parameters.filters.conditions, [{ keyName: 'key', keyValue: '={{ $json.key }}' }]);
  // n8n은 내보낼 때 기본값과 같은 설정을 빼므로, Row의 기본 동작인 insert는 JSON에 없을 수 있다
  assert.equal(rc.parameters.operation ?? 'insert', 'insert');
  assert.equal(rc.parameters.resource ?? 'row', 'row');
  assert.equal(nn.parameters.resource ?? 'row', 'row');
  assert.deepEqual(rc.parameters.columns.value, { key: '={{ $json.key }}' });
  // 이 워크플로는 캘린더를 읽기만 한다 (옮기기는 나루가 승인 받은 뒤 move_event로).
  // HTTP 요청은 naru-exec notify_conflict 하나뿐이다.
  assert.ok(!(wf.nodes as any[]).some((n) => n.type === 'n8n-nodes-base.googleCalendar' && n.parameters.operation !== 'getAll'));
  const http = (wf.nodes as any[]).filter((n) => n.type === 'n8n-nodes-base.httpRequest');
  assert.deepEqual(http.map((n) => [n.name, n.parameters.method, n.parameters.url]), [
    ['Notify Naru', 'POST', 'http://host.docker.internal:8790/actions/notify_conflict'],
  ]);
  assert.equal(http[0].parameters.genericAuthType, 'httpBearerAuth');
  // naru-exec가 꺼져 있어도(연결 거부) 실행을 멈추지 않고 Delivered? false → Slack 직접 알림으로 간다.
  // Never Error는 HTTP 상태 코드에만 통하고 연결 실패는 노드 오류가 되므로 On Error: Continue가 필요하다.
  assert.equal(http[0].onError, 'continueRegularOutput');
  for (const n of ['Alert Conflict', 'Alert Delivery Failed']) {
    assert.equal(byName[n].type, 'n8n-nodes-base.executeWorkflow');
    assert.equal(byName[n].parameters.workflowId.cachedResultName, 'notify-slack');
  }
});
