// naru.ts wake — 깨우기 예약 계산·pmset 읽기·doctor 판정 (12/10). node --test scripts/naru-wake.test.ts
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acSleepMinutes, buildHoldPlist, briefingFromRows, daysKo, daysOfLetters, holdSeconds, isOurs, judgeDockerAutostart,
  judgeSleep, judgeWake, lettersOf, parseCron, parseDayPhrase, parseRepeating, planWake, pmsetRepeatArgs,
} from './naru/wake.ts';
import { buildPlan, type Inventory } from './naru/uninstall.ts';

const WEEKDAYS = [1, 2, 3, 4, 5];
const TASK = { recurrence: '30 8 * * 1-5', source: 'ncl' as const };

test('parseCron: 브리핑 모양만, 요일 범위·목록·7=일', () => {
  assert.deepEqual(parseCron('30 8 * * 1-5'), { minute: 30, hour: 8, days: WEEKDAYS });
  assert.deepEqual(parseCron('0 7 * * *')?.days, [0, 1, 2, 3, 4, 5, 6]);
  assert.deepEqual(parseCron('50 7 * * 1,3,5')?.days, [1, 3, 5]);
  assert.deepEqual(parseCron('0 9 * * 6-7')?.days, [0, 6]);
  assert.equal(parseCron('*/5 8 * * 1-5'), undefined);
  assert.equal(parseCron('30 24 * * 1'), undefined);
  assert.equal(parseCron('30 8 1 * *'), undefined);
  assert.equal(parseCron('30 8 * * 5-1'), undefined);
});

test('planWake: 기본 5분 전, pmset 요일 글자', () => {
  const p = planWake('30 8 * * 1-5')!;
  assert.equal(p.minutes, 8 * 60 + 25);
  assert.deepEqual(p.days, WEEKDAYS);
  assert.equal(p.letters, 'MTWRF');
  assert.deepEqual(pmsetRepeatArgs(p), ['repeat', 'wakeorpoweron', 'MTWRF', '08:25:00']);
});

test('planWake: 자정을 넘겨 앞당기면 요일도 하루 앞으로', () => {
  const p = planWake('3 0 * * 1', 5)!; // 월 00:03 → 일 23:58
  assert.equal(p.minutes, 23 * 60 + 58);
  assert.deepEqual(p.days, [0]);
  assert.equal(p.letters, 'U');
  assert.deepEqual(planWake('0 0 * * 0', 10)!.days, [6]);
});

test('lettersOf / daysOfLetters: 월요일부터 MTWRFSU, 일요일은 U', () => {
  assert.equal(lettersOf([0, 1, 2, 3, 4, 5, 6]), 'MTWRFSU');
  assert.equal(lettersOf([6, 0]), 'SU');
  assert.deepEqual(daysOfLetters('MTWRF'), WEEKDAYS);
  assert.deepEqual(daysOfLetters('SU'), [0, 6]);
  assert.equal(daysOfLetters('MX'), undefined);
});

test('pmsetRepeatArgs: 반복 끄기 예약을 같은 명령에 다시 넣어 유지', () => {
  const p = planWake('30 8 * * 1-5')!;
  const off = { type: 'sleep', minutes: 22 * 60, days: [0, 1, 2, 3, 4, 5, 6], raw: 'sleep at 10:00PM every day' };
  assert.deepEqual(pmsetRepeatArgs(p, off), ['repeat', 'wakeorpoweron', 'MTWRF', '08:25:00', 'sleep', 'MTWRFSU', '22:00:00']);
});

const SCHED = `Repeating power events:
  wakepoweron at 8:25AM weekdays only
  sleep at 10:00PM every day
Scheduled power events:
 [0]  wake at 12/11/2026 08:25:00 by 'com.apple.alarm.user-visible-Repeating'
`;

test('parseRepeating: 12시간제·요일 문구, 아래 절(Scheduled)은 안 읽음', () => {
  const ev = parseRepeating(SCHED);
  assert.equal(ev.length, 2);
  assert.deepEqual(ev[0], { type: 'wakepoweron', minutes: 8 * 60 + 25, days: WEEKDAYS, raw: 'wakepoweron at 8:25AM weekdays only' });
  assert.equal(ev[1]!.minutes, 22 * 60);
  assert.deepEqual(parseRepeating('Repeating power events:\n  shutdown at 0:00AM every day\n')[0]!.minutes, 0);
  assert.equal(parseRepeating('Repeating power events:\n  wakepoweron at 12:05AM every day\n')[0]!.minutes, 5);
  assert.equal(parseRepeating('Repeating power events:\n  wakepoweron at 12:05PM every day\n')[0]!.minutes, 12 * 60 + 5);
  assert.deepEqual(parseRepeating('Scheduled power events:\n [0]  wake at 12/11/2026 08:25:00 by x\n'), []);
  assert.deepEqual(parseRepeating(''), []);
});

test('parseDayPhrase: 모르는 문구는 undefined (요일은 기록으로 판단)', () => {
  assert.deepEqual(parseDayPhrase('weekends only'), [0, 6]);
  assert.deepEqual(parseDayPhrase('Monday Wednesday Friday'), [1, 3, 5]);
  assert.deepEqual(parseDayPhrase('Mon, Tue'), [1, 2]);
  assert.equal(parseDayPhrase('on alternate days'), undefined);
  assert.equal(parseDayPhrase(''), undefined);
});

test('isOurs: 기록과 시각·요일이 같아야 나루가 건 것', () => {
  const e = parseRepeating(SCHED)[0]!;
  assert.equal(isOurs(e, { minutes: 505, letters: 'MTWRF' }), true);
  assert.equal(isOurs(e, { minutes: 505, letters: 'MTWRFSU' }), false);
  assert.equal(isOurs(e, { minutes: 500, letters: 'MTWRF' }), false);
  assert.equal(isOurs(e, undefined), false);
  assert.equal(isOurs({ ...e, days: undefined }, { minutes: 505, letters: 'MTWRF' }), true);
});

test('judgeWake: 없음 → ⚠️ wake install', () => {
  const c = judgeWake([], TASK, undefined, false);
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /없음/);
  assert.match(c.hint!, /wake install/);
});

test('judgeWake: 브리핑 5분 전·평일·붙잡기 있음 → ✅', () => {
  const c = judgeWake(parseRepeating(SCHED), TASK, { minutes: 505, letters: 'MTWRF' }, true);
  assert.equal(c.level, 'ok');
  assert.match(c.detail, /08:25 평일/);
  assert.match(c.detail, /5분 전/);
});

test('judgeWake: DM으로 브리핑을 07:50으로 바꾸면 ⚠️ 안 맞음', () => {
  const c = judgeWake(parseRepeating(SCHED), { recurrence: '50 7 * * 1-5', source: 'ncl' }, { minutes: 505, letters: 'MTWRF' }, true);
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /안 맞음/);
});

test('judgeWake: 주말에도 보내는데 평일만 깨우면 ⚠️ 토·일', () => {
  const c = judgeWake(parseRepeating(SCHED), { recurrence: '30 8 * * *', source: 'ncl' }, undefined, true);
  assert.equal(c.level, 'warn');
  assert.match(c.detail, /주말에는 안 깨움/);
});

test('judgeWake: 붙잡기 LaunchAgent 가 없으면 ⚠️', () => {
  assert.equal(judgeWake(parseRepeating(SCHED), TASK, { minutes: 505, letters: 'MTWRF' }, false).level, 'warn');
});

test('judgeWake: 요일 문구를 못 읽어도 나루 기록과 같으면 기록 요일로', () => {
  const ev = parseRepeating('Repeating power events:\n  wakepoweron at 8:25AM some new phrase\n');
  assert.equal(ev[0]!.days, undefined);
  const c = judgeWake(ev, TASK, { minutes: 505, letters: 'MTWRF' }, true);
  assert.equal(c.level, 'ok');
  assert.match(c.detail, /평일/);
});

test('judgeWake: 브리핑 cron 을 못 읽으면 ℹ️', () => {
  assert.equal(judgeWake([], { recurrence: '*/10 * * * *', source: 'ncl' }, undefined, false).level, 'info');
  assert.equal(judgeWake([], undefined, undefined, false).level, 'info');
});

const CUSTOM = `Battery Power:
 lidwake              1
 displaysleep         2
 sleep                1
AC Power:
 lidwake              1
 displaysleep         10
 sleep                0
 powernap             1
`;

test('acSleepMinutes / judgeSleep: AC 절의 sleep 만 (displaysleep 아님)', () => {
  assert.equal(acSleepMinutes(CUSTOM), 0);
  assert.equal(acSleepMinutes(CUSTOM.replace(' sleep                0', ' sleep                30')), 30);
  assert.equal(acSleepMinutes('Battery Power:\n sleep 1\n'), undefined);
  assert.equal(judgeSleep(CUSTOM, "Now drawing from 'AC Power'").level, 'ok');
  assert.equal(judgeSleep(CUSTOM, "Now drawing from 'Battery Power'").level, 'warn');
  const w = judgeSleep(CUSTOM.replace(' sleep                0', ' sleep                30'), "Now drawing from 'AC Power'");
  assert.equal(w.level, 'warn');
  assert.match(w.hint!, /pmset -c sleep 0/);
  assert.equal(judgeSleep('', '').level, 'info');
});

test('judgeDockerAutostart: 새 설정 파일 먼저, 꺼짐이면 ⚠️, 못 읽으면 ℹ️', () => {
  assert.equal(judgeDockerAutostart('{"AutoStart":true}', undefined)!.level, 'ok');
  assert.equal(judgeDockerAutostart('{"AutoStart":false}', '{"autoStart":true}')!.level, 'warn');
  assert.equal(judgeDockerAutostart(undefined, '{"autoStart":false}')!.level, 'warn');
  assert.equal(judgeDockerAutostart('{}', 'not json')!.level, 'info');
});

test('buildHoldPlist: 요일마다 깨우기 시각, caffeinate 앞당긴 분 + 15분', () => {
  const p = planWake('30 8 * * 1-5')!;
  const xml = buildHoldPlist(p);
  assert.equal(holdSeconds(5), 1200);
  assert.match(xml, /<string>com\.naru-ai\.wake-hold<\/string>/);
  assert.match(xml, /<string>\/usr\/bin\/caffeinate<\/string>/);
  assert.match(xml, /<string>1200<\/string>/);
  assert.equal((xml.match(/<key>Weekday<\/key>/g) ?? []).length, 5);
  assert.match(xml, /<key>Hour<\/key>\n\t\t\t<integer>8<\/integer>\n\t\t\t<key>Minute<\/key>\n\t\t\t<integer>25<\/integer>/);
  assert.doesNotMatch(xml, /RunAtLoad/); // 로그인할 때마다 붙잡지 않음
});

test('briefingFromRows: 브리핑 작업 하나일 때만', () => {
  assert.deepEqual(briefingFromRows([{ series_id: 'morning-briefing-6aba', status: 'active', recurrence: '50 7 * * 1-5' }, { series_id: 'goal-meeting-diet-1' }], 'morning-briefing'),
    { recurrence: '50 7 * * 1-5', status: 'active', source: 'ncl' });
  assert.equal(briefingFromRows([], 'morning-briefing'), undefined);
  assert.equal(briefingFromRows([{ series_id: 'morning-briefing-a', recurrence: 'x' }, { series_id: 'morning-briefing-b', recurrence: 'y' }], 'morning-briefing'), undefined);
});

test('daysKo', () => {
  assert.equal(daysKo(WEEKDAYS), '평일');
  assert.equal(daysKo([0, 1, 2, 3, 4, 5, 6]), '매일');
  assert.equal(daysKo([1, 3, 5]), '월·수·금');
  assert.equal(daysKo([0, 6]), '주말');
});

test('uninstall: 붙잡기 LaunchAgent 는 지우고, pmset 예약은 sudo 라 손으로 (안내)', () => {
  const inv: Inventory = {
    home: '/Users/x', repoRoot: '/Users/x/naru-ai', profile: {} as Inventory['profile'], nanoclawDir: '/Users/x/nanoclaw',
    exec: { loaded: false, target: 'gui/501/com.naru-ai.naru-exec' }, n8n: { container: false, volumes: [] }, nanoclaw: {}, snapImages: [],
    wake: { holdPlist: '/Users/x/Library/LaunchAgents/com.naru-ai.wake-hold.plist', holdLoaded: true, target: 'gui/501/com.naru-ai.wake-hold', recorded: true },
  };
  const plan = buildPlan(inv, { all: false });
  assert.ok(plan.actions.some((a) => a.kind === 'wake-hold'));
  assert.match(plan.manual[0]!, /wake remove/);
  const none = buildPlan({ ...inv, wake: undefined }, { all: false });
  assert.ok(!none.actions.some((a) => a.kind === 'wake-hold'));
  assert.ok(!none.manual.some((m) => /pmset/.test(m)));
});
