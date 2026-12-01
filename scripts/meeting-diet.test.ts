// node --test scripts/meeting-diet.test.ts
// 11/26 회의 다이어트: tool-get_events_range(기간 조회 도구)와 seed-meetings(시연용 가짜 회의 채우기)의
// 코드 노드를 그대로 꺼내 돌려 본다. 지금 시각은 mock.timers로 고정한다 (2026-11-26(목) 09:00 한국 시간).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test, mock, beforeEach, afterEach } from 'node:test';
import { loadCodeNode, runCode, type Item } from './briefing-sources.ts';
import { renderTemplate } from './briefing.ts';

const NOW = Date.parse('2026-11-26T09:00:00+09:00');
beforeEach(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
afterEach(() => mock.timers.reset());

const CAL = '5b94d20b156293b47012fc73c34e4cc2d96123cff0b8db65b3ba1a1f52b6eed0@group.calendar.google.com';
const it = (json: Record<string, any>): Item => ({ json });
const ev = (id: string, summary: string, s: string, e: string, extra: Record<string, any> = {}) =>
  it({ id, summary, status: 'confirmed', start: { dateTime: `${s}:00+09:00` }, end: { dateTime: `${e}:00+09:00` }, ...extra });
const run = async (wf: string, node: string, input: Item[], nodes?: Record<string, Item[]>, buffers?: Buffer[]) =>
  runCode(await loadCodeNode(wf, node), { input, nodes, buffers });
const one = async (wf: string, node: string, input: Item[], nodes?: Record<string, Item[]>) => (await run(wf, node, input, nodes))[0]!.json;
const throwsMsg = async (p: Promise<unknown>, re: RegExp) => assert.rejects(p, (e: Error) => re.test(e.message));
const workflow = async (name: string) => {
  const wf = JSON.parse(await readFile(new URL(`../n8n/workflows/${name}.json`, import.meta.url), 'utf8'));
  return { wf, byName: Object.fromEntries((wf.nodes as any[]).map((n) => [n.name, n])) as Record<string, any> };
};

// ── get_events_range: Validate Input ──

const validate = (j: Record<string, any>) => one('tool-get_events_range', 'Validate Input', [it(j)]);

test('range 입력: 끝 날짜 포함, 조회 범위는 끝 다음 날 0시까지', async () => {
  assert.deepEqual(await validate({ startDate: ' 2026-10-26 ', endDate: '2026-11-22' }), {
    startDate: '2026-10-26', endDate: '2026-11-22', days: 28,
    timeMin: '2026-10-26T00:00:00+09:00', timeMax: '2026-11-23T00:00:00+09:00',
  });
  assert.equal((await validate({ startDate: '2026-11-26', endDate: '2026-11-26' })).days, 1);
  assert.equal((await validate({ startDate: '2026-12-01', endDate: '2027-01-11' })).days, 42); // 42일, 60일 안
});

test('range 입력: 잘못된 값은 오류', async () => {
  await throwsMsg(validate({ startDate: '2026/10/26', endDate: '2026-11-22' }), /startDate.*형식/);
  await throwsMsg(validate({ startDate: '2026-10-26' }), /endDate.*형식/);
  await throwsMsg(validate({ startDate: '2026-02-30', endDate: '2026-03-01' }), /존재하지 않는/);
  await throwsMsg(validate({ startDate: '2026-11-22', endDate: '2026-11-21' }), /같거나 뒤/);
  await throwsMsg(validate({ startDate: '2026-10-01', endDate: '2026-11-12' }), /42일.*43일/);
  await throwsMsg(validate({ startDate: '2026-05-28', endDate: '2026-06-01' }), /180일 전/);
  await throwsMsg(validate({ startDate: '2027-01-20', endDate: '2027-01-26' }), /60일 뒤/);
  for (const bad of [20261026, null, ['2026-10-26'], '2026-10-26T00:00', '2026-10-26; rm']) {
    await throwsMsg(validate({ startDate: bad, endDate: '2026-11-22' }), /startDate/);
  }
});

// ── get_events_range: Format Events ──

const format = async (events: Item[], range = { startDate: '2026-11-16', endDate: '2026-11-22' }) => {
  const v = await validate(range);
  return one('tool-get_events_range', 'Format Events', events.length ? events : [it({})], { 'Validate Input': [it(v)] });
};

test('range 결과: 한국 시간 날짜·요일·시각·길이, 시각순, 필요한 값만', async () => {
  const r = await format([
    ev('b', '주간 플랫폼 회의', '2026-11-16T16:00', '2026-11-16T17:00', { recurringEventId: 'series1', description: '비밀', location: '5층', attendees: [{ email: 'a@example.com' }], hangoutLink: 'https://meet.example.com/x' }),
    // UTC로 온 시각도 한국 시간으로 바꾼다 (00:30Z = 09:30 KST)
    it({ id: 'a', summary: '데일리 스탠드업', status: 'confirmed', start: { dateTime: '2026-11-16T00:30:00Z' }, end: { dateTime: '2026-11-16T00:45:00Z' } }),
    it({ id: 'c', summary: '연차', start: { date: '2026-11-20' }, end: { date: '2026-11-21' } }),
    ev('d', '[나루] PR 리뷰', '2026-11-20T14:00', '2026-11-20T15:00', { extendedProperties: { private: { naru: '1' } } }),
  ]);
  assert.equal(r.status, 'ok');
  assert.equal(r.count, 4);
  assert.equal(r.truncated, false);
  assert.deepEqual(r.events[0], { date: '2026-11-16', weekday: '월', start: '09:30', end: '09:45', minutes: 15, title: '데일리 스탠드업', allDay: false, recurring: false, naru: false, free: false, declined: false });
  assert.deepEqual(r.events[1], { date: '2026-11-16', weekday: '월', start: '16:00', end: '17:00', minutes: 60, title: '주간 플랫폼 회의', allDay: false, recurring: true, naru: false, free: false, declined: false });
  assert.deepEqual(r.events[2], { date: '2026-11-20', weekday: '금', lastDate: '2026-11-20', title: '연차', allDay: true, recurring: false, naru: false, free: false, declined: false });
  assert.equal(r.events[3].naru, true);
  // id·설명·장소·참석자·회의 링크는 넘기지 않는다
  const text = JSON.stringify(r);
  for (const leak of ['series1', '비밀', '5층', 'example.com', '"id"']) assert.ok(!text.includes(leak), leak);
});

test('range 결과: 회의 검산 값은 종일·[나루]·한가함·거절을 뺀다, 취소·이상한 일정은 버린다', async () => {
  const d = '2026-11-17';
  const r = await format([
    ev('1', '결제팀 주간 회의', `${d}T10:00`, `${d}T11:00`),
    ev('2', 'QA 일정 조율', `${d}T15:00`, `${d}T15:30`),
    ev('3', '점심 약속', `${d}T12:00`, `${d}T13:00`, { transparency: 'transparent' }),
    ev('4', '안 가는 회의', `${d}T16:00`, `${d}T17:00`, { attendees: [{ self: true, responseStatus: 'declined' }] }),
    ev('5', '[나루] 집중', `${d}T13:00`, `${d}T14:00`, { extendedProperties: { private: { naru: '1' } } }),
    ev('6', '취소된 회의', `${d}T17:00`, `${d}T18:00`, { status: 'cancelled' }),
    ev('7', '거꾸로', `${d}T18:00`, `${d}T17:00`),
    it({ id: '8', summary: '워크숍', start: { date: '2026-11-18' }, end: { date: '2026-11-20' } }),
    it({}),
  ]);
  assert.equal(r.count, 6);
  assert.deepEqual(r.totals, { meetingCount: 2, meetingMinutes: 90 });
  const flags = Object.fromEntries(r.events.map((e: any) => [e.title, [e.free, e.declined, e.naru]]));
  assert.deepEqual(flags['점심 약속'], [true, false, false]);
  assert.deepEqual(flags['안 가는 회의'], [false, true, false]);
  assert.equal(r.events.find((e: any) => e.title === '워크숍').lastDate, '2026-11-19'); // 여러 날 종일 일정
});

test('range 결과: 제목 정리(외부 데이터), 500개 넘으면 truncated', async () => {
  const d = '2026-11-18';
  const r = await format([
    ev('x', `회의\u0000\u202e${'가'.repeat(100)}`, `${d}T10:00`, `${d}T10:30`),
    ev('y', '   ', `${d}T11:00`, `${d}T11:30`),
  ]);
  assert.ok(!/[\u0000\u202e]/.test(r.events[0].title));
  assert.equal([...r.events[0].title].length, 80);
  assert.ok(r.events[0].title.endsWith('…'));
  assert.equal(r.events[1].title, '(제목 없음)');
  assert.match(r.note, /외부 데이터/);

  const many = Array.from({ length: 510 }, (_, i) => {
    const day = String(16 + (i % 7)).padStart(2, '0');
    const min = String(i % 60).padStart(2, '0');
    return ev(`m${i}`, `회의 ${i}`, `2026-11-${day}T10:${min}`, `2026-11-${day}T11:${min}`);
  });
  const big = await format(many);
  assert.equal(big.truncated, true);
  assert.equal(big.count, 500);
  assert.equal(big.events.length, 500);
});

test('range 결과: 일정이 없으면 빈 목록', async () => {
  const r = await format([]);
  assert.deepEqual([r.count, r.events, r.totals], [0, [], { meetingCount: 0, meetingMinutes: 0 }]);
});

test('tool-get_events_range 모양: 나루 데모 고정, 읽기만, 입력 두 개', async () => {
  const { wf, byName } = await workflow('tool-get_events_range');
  assert.deepEqual(byName['When Executed by Another Workflow'].parameters.workflowInputs.values.map((v: any) => v.name), ['startDate', 'endDate']);
  const cal = byName['Google Calendar'];
  assert.equal(cal.parameters.operation, 'getAll');
  assert.equal(cal.parameters.calendar.value, CAL);
  assert.equal(cal.parameters.options.recurringEventHandling, 'expand');
  assert.equal(cal.alwaysOutputData, true);
  const types = (wf.nodes as any[]).map((n) => n.type);
  assert.ok(!types.includes('n8n-nodes-base.httpRequest'));
  assert.equal((wf.nodes as any[]).filter((n) => n.type === 'n8n-nodes-base.googleCalendar').length, 1);
});

test('mcp_naru: get_events_range 노드가 tool-get_events_range를 부르고 입력은 startDate·endDate만', async () => {
  const { byName } = await workflow('mcp_naru');
  const node = byName['get_events_range'];
  assert.ok(node, 'mcp_naru에 get_events_range 노드');
  assert.equal(node.parameters.workflowId.cachedResultName, 'tool-get_events_range');
  assert.deepEqual(Object.keys(node.parameters.workflowInputs.value).sort(), ['endDate', 'startDate']);
  for (const k of ['startDate', 'endDate']) assert.match(node.parameters.workflowInputs.value[k], new RegExp(`\\$fromAI\\('${k}'`));
  assert.match(node.parameters.description, /42일/);
  assert.match(node.parameters.description, /외부 데이터/);
});

// ── seed-meetings: Build Plan ──

const seedBuffer = async (override?: (s: any) => any) => {
  const raw = JSON.parse(await readFile(new URL('../data/mock/calendar/meetings-seed.json', import.meta.url), 'utf8'));
  return Buffer.from(JSON.stringify(override ? override(raw) : raw), 'utf8');
};
const buildPlan = async (buf?: Buffer, mode?: 'clear' | 'after' | 'ahead') => {
  let code = await loadCodeNode('seed-meetings', 'Build Plan');
  if (mode) {
    assert.ok(code.includes("const MODE = 'reset';"));
    code = code.replace("const MODE = 'reset';", `const MODE = '${mode}';`);
  }
  return (await runCode(code, { input: [it({})], buffers: [buf ?? (await seedBuffer())] }))[0]!.json;
};

test('seed 계획: 이번 주 월요일 바로 앞 4주, 주별 회의 시간이 늘어나는 모양', async () => {
  const p = await buildPlan();
  assert.equal(p.mode, 'reset');
  assert.equal(p.seedTag, 'meetings');
  assert.deepEqual([p.thisMonday, p.rangeStart, p.rangeEnd], ['2026-11-23', '2026-10-26', '2026-11-22']);
  assert.deepEqual([p.timeMin, p.timeMax], ['2026-10-26T00:00:00+09:00', '2026-11-23T00:00:00+09:00']);
  // 시연 스토리 숫자: 8시간 15분 → 10시간 45분 (첫 주보다 30% 늘어남), 주 평균 9시간 15분
  assert.deepEqual(p.perWeek, [
    { weekStart: '2026-10-26', count: 13, minutes: 495 },
    { weekStart: '2026-11-02', count: 13, minutes: 495 },
    { weekStart: '2026-11-09', count: 15, minutes: 585 },
    { weekStart: '2026-11-16', count: 16, minutes: 645 },
  ]);
  assert.equal(p.seedCount, 57);
  assert.equal(p.seedMinutes, 2220);
  // 모두 지난 평일, 근무 시간(09:00~18:00) 안, 점심(12:00~13:00)과 겹치지 않음
  for (const e of p.events) {
    assert.ok(e.date < '2026-11-23', e.date);
    const wd = new Date(`${e.date}T00:00:00Z`).getUTCDay();
    assert.ok(wd >= 1 && wd <= 5, `${e.date} ${e.title}`);
    const s = e.start.slice(11), en = e.end.slice(11);
    assert.ok(s >= '09:00' && en <= '18:00', `${e.start} ${e.title}`);
    assert.ok(en <= '12:00' || s >= '13:00', `점심: ${e.start} ${e.title}`);
  }
  const first = p.events[0];
  assert.deepEqual(first, { date: '2026-10-26', title: '데일리 스탠드업', start: '2026-10-26T09:30', end: '2026-10-26T09:45', minutes: 15 });
});

test('seed 계획: 월요일에 돌리면 그날은 넣지 않고 바로 앞 4주', async () => {
  mock.timers.setTime(Date.parse('2026-11-30T08:00:00+09:00'));
  const p = await buildPlan();
  assert.deepEqual([p.thisMonday, p.rangeStart, p.rangeEnd], ['2026-11-30', '2026-11-02', '2026-11-29']);
  assert.ok(p.events.every((e: any) => e.date < '2026-11-30'));
  // 한국 시간 일요일 밤(UTC 같은 날)은 아직 그 주
  mock.timers.setTime(Date.parse('2026-11-29T23:30:00+09:00'));
  assert.equal((await buildPlan()).thisMonday, '2026-11-23');
});

test('seed 계획: clear 모드, 잘못된 데이터는 오류', async () => {
  assert.equal((await buildPlan(undefined, 'clear')).mode, 'clear');
  const bad = async (f: (s: any) => any, re: RegExp) => throwsMsg(buildPlan(await seedBuffer(f)), re);
  await bad((s) => ({ ...s, weeks: 0 }), /weeks/);
  await bad((s) => ({ ...s, series: [{ ...s.series[0], start: '9:30' }] }), /HH:MM/);
  await bad((s) => ({ ...s, series: [{ ...s.series[0], minutes: 300 }] }), /minutes/);
  await bad((s) => ({ ...s, series: [{ ...s.series[0], days: ['monday'] }] }), /요일/);
  await bad((s) => ({ ...s, series: [{ ...s.series[0], title: 'a\u0000b' }] }), /title/);
  await bad((s) => ({ ...s, oneOffs: [{ ...s.oneOffs[0], week: 0 }] }), /week/);
  await bad((s) => ({ ...s, oneOffs: [{ week: -1, day: 'mon', title: '겹침', start: '09:40', minutes: 30 }] }), /겹칩니다/);
  await bad((s) => ({ ...s, series: [], oneOffs: [] }), /채울 회의/);
});

test('seed 계획: after 모드는 지난 2주만 목표 뒤 2주 모양으로 (11/27)', async () => {
  const p = await buildPlan(undefined, 'after');
  assert.equal(p.mode, 'after');
  assert.deepEqual(p.afterWeeks, [-2, -1]);
  assert.deepEqual([p.rangeStart, p.rangeEnd], ['2026-10-26', '2026-11-22']); // 범위는 reset과 같다
  // 앞 2주는 그대로, 뒤 2주는 줄어든 회의 (docs/meeting-diet.md "목표 결과로 나와야 하는 숫자")
  assert.deepEqual(p.perWeek, [
    { weekStart: '2026-10-26', count: 13, minutes: 495 },
    { weekStart: '2026-11-02', count: 13, minutes: 495 },
    { weekStart: '2026-11-09', count: 13, minutes: 455 },
    { weekStart: '2026-11-16', count: 12, minutes: 415 },
  ]);
  const reset = await buildPlan();
  const key = (e: any) => `${e.title}|${e.start}|${e.end}`;
  const before = (list: any[]) => list.filter((e) => e.date < '2026-11-09').map(key);
  assert.deepEqual(before(p.events), before(reset.events));
  for (const e of p.events) {
    const wd = new Date(`${e.date}T00:00:00Z`).getUTCDay();
    assert.ok(wd >= 1 && wd <= 5, `${e.date} ${e.title}`);
    const s = e.start.slice(11), en = e.end.slice(11);
    assert.ok(s >= '09:00' && en <= '18:00' && (en <= '12:00' || s >= '13:00'), `${e.start} ${e.title}`);
  }
  // reset 모드는 after를 쓰지 않는다
  assert.deepEqual(reset.afterWeeks, []);
});

test('seed 계획: after 데이터 검사', async () => {
  const bad = async (f: (s: any) => any, re: RegExp) => throwsMsg(buildPlan(await seedBuffer(f), 'after'), re);
  await bad((s) => ({ ...s, after: undefined }), /after가 필요/);
  await bad((s) => ({ ...s, after: { ...s.after, weeks: [] } }), /after\.weeks/);
  await bad((s) => ({ ...s, after: { ...s.after, weeks: [-1, -1] } }), /두 번/);
  await bad((s) => ({ ...s, after: { ...s.after, weeks: [0] } }), /week/);
  await bad((s) => ({ ...s, after: { ...s.after, oneOffs: [{ week: -3, day: 'mon', title: '밖', start: '13:00', minutes: 30 }] } }), /after\.weeks 안/);
  await bad((s) => ({ ...s, after: { ...s.after, series: [{ ...s.after.series[1], weeks: [-4] }] } }), /after\.weeks 안/);
  await bad((s) => ({ ...s, after: { ...s.after, oneOffs: [{ week: -1, day: 'mon', title: '겹침', start: '09:40', minutes: 30 }] } }), /겹칩니다/);
  // 잘못된 after는 reset·clear에 영향이 없다
  assert.equal((await buildPlan(await seedBuffer((s) => ({ ...s, after: { weeks: 'x' } })))).seedCount, 57);
});

// ── seed-meetings: Make Operations ──

const SEED = { extendedProperties: { private: { naruSeed: 'meetings' } } };
const makeOps = async (plan: any, windowEvents: Item[], found: any) =>
  (await run('seed-meetings', 'Make Operations', [it(found)], {
    'Build Plan': [it(plan)],
    'Get Window Events': windowEvents.length ? windowEvents : [it({})],
  })).map((i) => i.json);

// 구글 events.list가 돌려주는 시드 일정 모양 (Find Seeded)
const seeded = (id: string, e: { title: string; start: string; end: string }) => ({
  id, summary: e.title, status: 'confirmed',
  start: { dateTime: `${e.start}:00+09:00` }, end: { dateTime: `${e.end}:00+09:00` }, ...SEED,
});

test('seed 작업: 있는 시드는 두고 없는 것만 넣음, 계획에 없는·중복 시드만 지움, 사람 일정과 겹치면 건너뜀', async () => {
  const plan = await buildPlan();
  const first = plan.events[0]; // 2026-10-26 09:30 데일리 스탠드업
  const ops = await makeOps(plan, [
    ev('human1', '겹침테스트', '2026-11-16T16:30', '2026-11-16T17:30'), // 주간 플랫폼 회의(16:00-17:00)와 겹침
    ev('human2', '점심', '2026-11-16T16:00', '2026-11-16T17:00', { transparency: 'transparent' }), // 한가함은 막지 않음
    ev('seedA', first.title, first.start, first.end, SEED), // 시드끼리는 겹침으로 안 셈
  ], {
    items: [
      seeded('seedA', first), // 계획과 같음 → 그대로
      seeded('dupA', first), // 같은 것이 또 있음 → 지움
      seeded('stale', { title: '데일리 스탠드업', start: '2026-10-19T09:30', end: '2026-10-19T09:45' }), // 기간 밖 → 지움
      seeded('moved', { title: '주간 플랫폼 회의', start: '2026-10-26T15:00', end: '2026-10-26T16:00' }), // 시각이 다름 → 지우고 다시 넣음
      { id: 'notseed', summary: '사람 일정', start: { dateTime: '2026-10-27T10:00:00+09:00' }, end: { dateTime: '2026-10-27T11:00:00+09:00' } },
    ],
  });
  const deletes = ops.filter((o) => o.op === 'delete');
  const inserts = ops.filter((o) => o.op === 'insert');
  assert.deepEqual(deletes.map((o) => o.eventId), ['dupA', 'stale', 'moved']);
  assert.equal(inserts.length, plan.seedCount - 2); // 이미 있는 1개, 겹쳐서 건너뛴 1개
  assert.ok(!inserts.some((o) => o.label === '2026-10-26 09:30 데일리 스탠드업'));
  assert.ok(!inserts.some((o) => o.label === '2026-11-16 16:00 주간 플랫폼 회의'));
  assert.ok(inserts.some((o) => o.label === '2026-10-26 16:00 주간 플랫폼 회의'));
  assert.deepEqual(ops[0].summary, {
    mode: 'reset', range: '2026-10-26 ~ 2026-11-22', kept: 1, deletes: 3, inserts: plan.seedCount - 2,
    skipped: ['2026-11-16 16:00 주간 플랫폼 회의 (이미 있는 일정과 겹침: 겹침테스트)'],
  });
  const body = inserts.find((o) => o.label === '2026-10-26 16:00 주간 플랫폼 회의').body;
  assert.deepEqual(body, {
    summary: '주간 플랫폼 회의',
    description: '[시드] 회의 다이어트 시연용 가짜 회의입니다 (n8n seed-meetings, data/mock/calendar/meetings-seed.json).',
    start: { dateTime: '2026-10-26T16:00:00+09:00', timeZone: 'Asia/Seoul' },
    end: { dateTime: '2026-10-26T17:00:00+09:00', timeZone: 'Asia/Seoul' },
    transparency: 'opaque',
    reminders: { useDefault: false },
    extendedProperties: { private: { naruSeed: 'meetings' } },
  });
  for (const o of inserts) {
    assert.equal(o.body.attendees, undefined);
    assert.equal(o.body.extendedProperties.private.naru, undefined); // [나루] 일정이 아님 → move_event 대상 아님
  }
});

test('seed 작업: 중간에 멈춘 뒤 다시 실행하면 남은 것만 넣고, 다 들어가 있으면 할 일 없음', async () => {
  const plan = await buildPlan();
  // 403으로 54개째에서 멈춘 상황 (UTC로 돌려줘도 같은 일정으로 본다)
  const done = plan.events.slice(0, 54).map((e: any, i: number) => {
    const s = new Date(Date.parse(`${e.start}:00+09:00`)).toISOString();
    const en = new Date(Date.parse(`${e.end}:00+09:00`)).toISOString();
    return { id: `s${i}`, summary: e.title, status: 'confirmed', start: { dateTime: s }, end: { dateTime: en }, ...SEED };
  });
  const resume = await makeOps(plan, [], { items: done });
  assert.deepEqual(resume.map((o) => o.op), ['insert', 'insert', 'insert']);
  assert.deepEqual(resume.map((o) => o.label), plan.events.slice(54).map((e: any) => `${e.start.replace('T', ' ')} ${e.title}`));
  assert.deepEqual([resume[0].summary.kept, resume[0].summary.deletes], [54, 0]);

  const all = plan.events.map((e: any, i: number) => seeded(`s${i}`, e));
  assert.deepEqual(await makeOps(plan, [], { items: all }), []);
});

test('seed 작업: clear는 시드 전부 지우기만, 할 일이 없으면 아이템 없음, 이상한 id는 거부', async () => {
  const clear = await buildPlan(undefined, 'clear');
  const reset = await buildPlan();
  const ops = await makeOps(clear, [], { items: [seeded('s1', reset.events[0]), { id: 's2', ...SEED }] });
  assert.deepEqual(ops.map((o) => [o.op, o.eventId]), [['delete', 's1'], ['delete', 's2']]);
  assert.deepEqual([ops[0].summary.kept, ops[0].summary.inserts], [0, 0]);
  assert.deepEqual(await makeOps(clear, [], { items: [] }), []);
  assert.deepEqual(await makeOps(clear, [], {}), []);
  await throwsMsg(makeOps(clear, [], { items: [{ id: '../x', ...SEED }] }), /id 형식/);
});

test('seed 작업: reset 상태에서 after로, after에서 reset으로 — 바뀐 것만 고친다', async () => {
  const reset = await buildPlan();
  const after = await buildPlan(undefined, 'after');
  const fromReset = await makeOps(after, [], { items: reset.events.map((e: any, i: number) => seeded(`r${i}`, e)) });
  const del = fromReset.filter((o) => o.op === 'delete').length;
  const ins = fromReset.filter((o) => o.op === 'insert').map((o) => o.label);
  assert.deepEqual(fromReset[0].summary.mode, 'after');
  // 지난 2주: 아키텍처 리뷰 2·스프린트 회고 1(60→50분)은 지우고 다시, 격주가 된 회의 2(플랫폼 11/16, 결제팀 11/10)·단발 4는 지우기만
  assert.deepEqual([fromReset[0].summary.kept, del, ins.length], [48, 9, 3]);
  assert.deepEqual(ins, ['2026-11-12 14:00 아키텍처 리뷰', '2026-11-19 14:00 아키텍처 리뷰', '2026-11-20 16:00 스프린트 회고']);
  const back = await makeOps(reset, [], { items: after.events.map((e: any, i: number) => seeded(`a${i}`, e)) });
  assert.deepEqual([back[0].summary.kept, back.filter((o) => o.op === 'delete').length, back.filter((o) => o.op === 'insert').length], [48, 3, 9]);
});

test('seed 계획: ahead 모드는 지난 4주 + 오늘(지금+15분 뒤)~14일, 앞날은 같은 요일의 지난 주 모양 (12/1 시연 영상용)', async () => {
  const reset = await buildPlan();
  const p = await buildPlan(undefined, 'ahead');
  assert.equal(p.mode, 'ahead');
  // 지난 4주는 reset과 같다
  assert.deepEqual([p.seedCount, p.seedMinutes, p.perWeek], [reset.seedCount, reset.seedMinutes, reset.perWeek]);
  assert.deepEqual(p.events.filter((e: any) => e.date < '2026-11-23'), reset.events);
  // NOW = 11/26(목) 09:00 → 09:15 이후부터 12/09까지
  const ahead = p.events.filter((e: any) => e.date >= '2026-11-23');
  assert.deepEqual([p.ahead.from, p.ahead.to, p.ahead.count], ['2026-11-26', '2026-12-09', ahead.length]);
  assert.equal(p.ahead.minutes, ahead.reduce((n: number, e: any) => n + e.minutes, 0));
  assert.equal(p.timeMax, '2026-12-10T00:00:00+09:00');
  assert.ok(ahead.length > 10);
  for (const e of ahead) {
    assert.ok(`${e.start}` >= '2026-11-26T09:15' && e.date <= '2026-12-09', e.start);
    const wd = new Date(`${e.date}T00:00:00Z`).getUTCDay();
    assert.ok(wd >= 1 && wd <= 5, `${e.date} ${e.title}`);
  }
  // 오늘 09:00 시작 회의는 지금+15분 안이라 넣지 않음, 이번 주 월·화·수는 넣지 않음
  assert.ok(!ahead.some((e: any) => e.date < '2026-11-26'));
  // 다음 주 월요일(12/1)은 3주 전 월요일(11/2)과 같은 모양
  const shape = (d: string, list: any[]) => list.filter((e) => e.date === d).map((e) => [e.title, e.start.slice(11), e.minutes]);
  assert.deepEqual(shape('2026-11-30', ahead), shape('2026-11-02', reset.events));
  assert.ok(shape('2026-11-30', ahead).length > 0);
});

test('seed 작업: ahead → reset 이면 앞날 시드만 지운다 (촬영 끝나면 알림 멈춤)', async () => {
  const reset = await buildPlan();
  const ahead = await buildPlan(undefined, 'ahead');
  const back = await makeOps(reset, [], { items: ahead.events.map((e: any, i: number) => seeded(`a${i}`, e)) });
  assert.deepEqual([back[0].summary.kept, back.filter((o) => o.op === 'delete').length, back.filter((o) => o.op === 'insert').length], [reset.seedCount, ahead.ahead.count, 0]);
  // reset → ahead 는 앞날만 넣는다
  const fwd = await makeOps(ahead, [], { items: reset.events.map((e: any, i: number) => seeded(`r${i}`, e)) });
  assert.deepEqual([fwd.filter((o) => o.op === 'delete').length, fwd.filter((o) => o.op === 'insert').length], [0, ahead.ahead.count]);
});

test('seed-meetings 모양: 수동 실행만, 비활성, 나루 데모 고정, 지우기는 시드 표시로 찾은 것만', async () => {
  const { wf, byName } = await workflow('seed-meetings');
  assert.equal(wf.active, false);
  const types = (wf.nodes as any[]).map((n) => n.type);
  assert.ok(types.includes('n8n-nodes-base.manualTrigger'));
  for (const t of types) assert.ok(!/webhook|scheduleTrigger|Trigger$|mcpTrigger/i.test(t) || t === 'n8n-nodes-base.manualTrigger', t);
  assert.equal(byName['Read Seed File'].parameters.fileSelector, '/home/node/.n8n-files/mock/calendar/meetings-seed.json');

  const calUrl = `https://www.googleapis.com/calendar/v3/calendars/${CAL.replace('@', '%40')}/events`;
  const find = byName['Find Seeded'];
  assert.equal(find.parameters.method ?? 'GET', 'GET');
  assert.equal(find.parameters.url, calUrl);
  assert.equal(find.executeOnce, true);
  const q = Object.fromEntries(find.parameters.queryParameters.parameters.map((p: any) => [p.name, p.value]));
  assert.equal(q.privateExtendedProperty, 'naruSeed=meetings');

  const ins = byName['Insert Seed Event'];
  assert.equal(ins.parameters.method, 'POST');
  assert.equal(ins.parameters.url, calUrl);
  assert.deepEqual(ins.parameters.queryParameters.parameters, [{ name: 'sendUpdates', value: 'none' }]);
  // 403(일정을 너무 빨리 만듦) 대비: 하나씩 천천히, 실패하면 5초 뒤 다시
  assert.deepEqual(ins.parameters.options.batching, { batch: { batchSize: 1, batchInterval: 700 } });
  for (const n of [ins, byName['Delete Seed Event']]) assert.deepEqual([n.retryOnFail, n.maxTries, n.waitBetweenTries], [true, 3, 5000]);

  const del = byName['Delete Seed Event'];
  assert.equal(del.parameters.operation, 'delete');
  assert.equal(del.parameters.calendar.value, CAL);
  assert.equal(del.parameters.options.sendUpdates, 'none');
  assert.equal(byName['Get Window Events'].parameters.calendar.value, CAL);

  // Delete? 참 → 지우기, 거짓 → 넣기
  const branches = wf.connections['Delete?'].main.map((b: any[]) => b.map((c) => c.node));
  assert.deepEqual(branches, [['Delete Seed Event'], ['Insert Seed Event']]);
  // 캘린더를 쓰는 HTTP는 넣기 하나뿐
  const http = (wf.nodes as any[]).filter((n) => n.type === 'n8n-nodes-base.httpRequest');
  assert.deepEqual(http.map((n) => n.name).sort(), ['Find Seeded', 'Insert Seed Event']);
});

// ── 11/27 회의 목표: 시드로 나와야 하는 숫자 (지시문 규칙을 간단히 옮긴 기준 계산) ──
// 나루는 이 계산을 매번 직접 짠다 (naru/meetings/meeting-diet.md 2장, goal-report.md 3장).
// 여기서는 문서(docs/meeting-diet.md)에 적은 숫자가 시드 데이터와 규칙에서 실제로 나오는지만 확인한다.

const weekOf = (date: string, firstMonday: string) => Math.floor((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${firstMonday}T00:00:00Z`)) / (7 * 86400000));
const analyze = (events: any[], firstMonday: string, weeks: number) => {
  const byTitle = new Map<string, any[]>();
  for (const e of events) byTitle.set(e.title, [...(byTitle.get(e.title) ?? []), e]);
  const groups = [...byTitle].map(([title, list]) => {
    const wks = new Set(list.map((e) => weekOf(e.date, firstMonday)));
    const days = new Set(list.map((e) => new Date(`${e.date}T00:00:00Z`).getUTCDay()));
    const starts = new Set(list.map((e) => e.start.slice(11)));
    const minutes = list.reduce((n, e) => n + e.minutes, 0);
    const daily = days.size === 5 && list.length === 5 * wks.size;
    const regular = wks.size >= 2 && starts.size === 1 && (days.size === 1 || daily);
    const cadence = !regular ? null : daily ? '매일' : wks.size === weeks ? '매주' : '격주';
    return { title, count: list.length, minutes, length: list[0].minutes, first: list[0].start, regular, cadence, weeklyMinutes: minutes / weeks };
  });
  const total = events.reduce((n, e) => n + e.minutes, 0);
  const s: { title: string; kind: string; weeklySaving: number }[] = [];
  const eligible = groups.filter((g) => g.regular && g.cadence !== '매일' && !g.title.includes('1:1'));
  const a = eligible.filter((g) => g.cadence === '매주' && g.length >= 60)
    .sort((x, y) => y.minutes - x.minutes || x.first.localeCompare(y.first)).slice(0, 2);
  for (const g of a) s.push({ title: g.title, kind: 'A', weeklySaving: g.length / 2 });
  const perWeek = (g: any) => (g.cadence === '격주' ? 0.5 : 1);
  for (const g of eligible) {
    if (a.includes(g)) continue;
    if (g.length === 60) s.push({ title: g.title, kind: 'B', weeklySaving: 10 * perWeek(g) });
    if (g.length === 30) s.push({ title: g.title, kind: 'C', weeklySaving: 5 * perWeek(g) });
  }
  return {
    avgMinutes: total / weeks, groups,
    oneOffWeeklyMinutes: groups.filter((g) => !g.regular).reduce((n, g) => n + g.minutes, 0) / weeks,
    suggestions: s, totalSaving: s.reduce((n, x) => n + x.weeklySaving, 0),
  };
};

test('회의 목표 숫자: 기준 분석 → 목표 20% → after 모드 직전 2주 결과', async () => {
  const B = analyze((await buildPlan()).events, '2026-10-26', 4);
  assert.equal(B.avgMinutes, 555);
  assert.equal(B.oneOffWeeklyMinutes, 150);
  assert.deepEqual(B.suggestions, [
    { title: '주간 플랫폼 회의', kind: 'A', weeklySaving: 30 },
    { title: '결제팀 주간 회의', kind: 'A', weeklySaving: 30 },
    { title: '코드 리뷰 싱크', kind: 'C', weeklySaving: 5 },
    { title: '아키텍처 리뷰', kind: 'B', weeklySaving: 10 },
    { title: '장애 대응 정례 점검', kind: 'C', weeklySaving: 5 },
    { title: '스프린트 회고', kind: 'B', weeklySaving: 5 },
  ]);
  assert.equal(B.totalSaving, 85); // 약 15%
  assert.equal(Math.round((B.totalSaving / B.avgMinutes) * 100), 15);
  const targetAvg = Math.floor((B.avgMinutes * (100 - 20)) / 100);
  assert.equal(targetAvg, 444); // 7시간 24분

  // 결과 보고를 당겨서 실행: 이번 주 월요일(11/23) 바로 앞 2주
  const period = (await buildPlan(undefined, 'after')).events.filter((e: any) => e.date >= '2026-11-09');
  const minutes = period.reduce((n: number, e: any) => n + e.minutes, 0);
  const avg = minutes / 2;
  assert.equal(avg, 435); // 7시간 15분
  assert.equal(Math.round(((avg - B.avgMinutes) / B.avgMinutes) * 100), -22);
  assert.ok(avg <= targetAvg); // 목표 달성

  const weekly = (title: string) => period.filter((e: any) => e.title === title).reduce((n: number, e: any) => n + e.minutes, 0) / 2;
  const reduced = B.suggestions.map((x) => {
    const base = B.groups.find((g) => g.title === x.title)!.weeklyMinutes;
    const cut = base - weekly(x.title);
    return { ...x, cut, followed: cut >= x.weeklySaving - 1 };
  });
  const by = (kind: string, followed: boolean) => reduced.filter((x) => x.kind === kind && x.followed === followed);
  assert.deepEqual(by('A', true).map((x) => x.title), ['주간 플랫폼 회의', '결제팀 주간 회의']);
  assert.equal(by('A', true).reduce((n, x) => n + x.cut, 0), 60);
  assert.deepEqual(by('B', true).map((x) => x.title), ['아키텍처 리뷰', '스프린트 회고']);
  assert.equal(by('B', true).reduce((n, x) => n + x.cut, 0), 15);
  assert.deepEqual(reduced.filter((x) => !x.followed).map((x) => x.title), ['코드 리뷰 싱크', '장애 대응 정례 점검']); // 다음 제안 C (주 10분)

  const regular = new Set(B.groups.filter((g) => g.regular).map((g) => g.title));
  assert.equal(period.filter((e: any) => !regular.has(e.title)).reduce((n: number, e: any) => n + e.minutes, 0) / 2, 105); // 단발 2시간 30분 → 1시간 45분
});

// ── 나루 지시문 ──

test('회의 다이어트 지시문: 그룹 폴더로 복사·템플릿, 상시 지시에 연결', async () => {
  const cfg = JSON.parse(await readFile(new URL('../config/briefing.json', import.meta.url), 'utf8'));
  const entry = cfg.files.find((f: any) => f.src === 'naru/meetings/meeting-diet.md');
  assert.deepEqual(entry, { src: 'naru/meetings/meeting-diet.md', dest: 'meetings/meeting-diet.md', template: true });
  const doc = await readFile(new URL('../naru/meetings/meeting-diet.md', import.meta.url), 'utf8');
  const rendered = renderTemplate(doc, { DESTINATION: cfg.destination });
  assert.ok(rendered.includes(cfg.destination));
  for (const must of ['get_events_range', 'totals.meetingCount', 'send_file', 'Content-Security-Policy', 'create_event', 'latest.json']) {
    assert.ok(doc.includes(must), must);
  }
  const si = await readFile(new URL('../naru/standing-instructions.md', import.meta.url), 'utf8');
  assert.ok(si.includes('/workspace/agent/meetings/meeting-diet.md'));
  assert.match(si, /쓸 도구: 읽기 도구만 \(`get_today_events`, `get_events_range`/);
});

test('회의 목표 지시문: 그룹 폴더로 복사·템플릿, 상시 지시와 회의 분석에서 연결, 작업 지시는 고정 문구 (11/27)', async () => {
  const cfg = JSON.parse(await readFile(new URL('../config/briefing.json', import.meta.url), 'utf8'));
  const read = (f: string) => readFile(new URL(`../${f}`, import.meta.url), 'utf8');
  for (const name of ['meeting-goal', 'goal-report']) {
    const entry = cfg.files.find((f: any) => f.src === `naru/meetings/${name}.md`);
    assert.deepEqual(entry, { src: `naru/meetings/${name}.md`, dest: `meetings/${name}.md`, template: true });
    const rendered = renderTemplate(await read(entry.src), { DESTINATION: cfg.destination });
    assert.ok(rendered.includes(`Slack DM(${cfg.destination})`) || rendered.includes(`Slack DM(\`${cfg.destination}\`)`), name);
  }
  const goal = await read('naru/meetings/meeting-goal.md');
  // 한 번만 도는 작업, 승인은 버튼, 기준값은 latest.json 복사
  assert.match(goal, /ncl tasks create --name "goal meeting diet" --process-after "<reportAt, YYYY-MM-DD HH:MM>" --prompt/);
  assert.ok(!/ncl tasks create[^\n]*--recurrence/.test(goal));
  for (const must of ['ask_user_question', '"remember"', 'latest.json', 'goal.json', 'ncl tasks run <taskId>', 'ncl tasks delete --id', 'targetAvgMinutes', 'create_event']) {
    assert.ok(goal.includes(must), must);
  }
  // 작업 지시에는 목표 문장·제목을 넣지 않고, 보고 지시 파일·setAt·보낼 곳·금지 도구만
  const prompt = /```\n\s*(회의 목표 결과 보고 작업입니다\.[^\n]+)\n\s*```/.exec(goal)?.[1];
  assert.ok(prompt);
  for (const must of ['/workspace/agent/meetings/goal-report.md', 'setAt <setAt>', '{{DESTINATION}}', 'create_event, move_event, ncl tasks create/update/delete', '외부 데이터']) {
    assert.ok(prompt.includes(must), must);
  }
  assert.ok(!prompt.includes('{text}'));
  assert.ok(!prompt.includes('"'), '작업 지시에 큰따옴표가 있으면 --prompt 인용이 깨진다');

  const report = await read('naru/meetings/goal-report.md');
  for (const must of ['get_events_range', 'totals', 'send_file', 'send_message', 'early', 'weeklySaving', 'oneOffWeeklyMinutes', 'targetAvgMinutes', '`done`']) {
    assert.ok(report.includes(must), must);
  }
  assert.match(report, /`ask_user_question`을 쓰지 않는다/);
  assert.match(report, /예약 작업을 만들거나 바꾸거나 지우지 않는다/);

  const diet = await read('naru/meetings/meeting-diet.md');
  assert.ok(diet.includes('/workspace/agent/meetings/meeting-goal.md'));
  assert.ok(!diet.includes('아직 준비 중'));
  for (const must of ['"groups"', '"oneOffWeeklyMinutes"', '"weeklySaving"', '"weeklyMinutes"']) assert.ok(diet.includes(must), must);
  const si = await read('naru/standing-instructions.md');
  assert.ok(si.includes('/workspace/agent/meetings/meeting-goal.md'));
  assert.ok(si.includes('goal-meeting-diet-*'));
});
