// my-briefing-check.ts — 내 브리핑 설정(my-briefing.json)·템플릿 형식 검사 (11/26 "내 브리핑")
//
// 원본: naru-ai/naru/briefing/my-briefing-check.ts → briefing.ts sync 가 그룹 폴더 briefing/ 로 복사한다.
// 나루(컨테이너, bun)와 호스트(node 22) 둘 다 바로 실행한다. 의존성·import 없음 (node:fs 만).
//
//   bun /workspace/agent/briefing/my-briefing-check.ts <파일>
//     → 맞으면 첫 줄 "OK <요약>", 종료 코드 0
//     → 틀리면 "오류:" 줄들, 종료 코드 1
//     → 파일이 없으면 "없음: <파일>", 종료 코드 3 (= 기본 브리핑)
//
// 나루는 my-briefing.json 을 쓰기 전에 새 내용을 my-briefing.new.json 에 쓰고 이걸로 검사한 뒤에만 옮긴다.
// 이 검사는 "모양"만 본다. 바꿀지 말지는 사용자가 DM 버튼으로 정한다 (edit-briefing.md).

import { readFileSync } from 'node:fs';

export const ITEM_KEYS = ['weather', 'events', 'mails', 'menu', 'sync', 'news', 'suggestion', 'custom'] as const;
export type ItemKey = (typeof ITEM_KEYS)[number];

/** 직접 만든 항목(custom)이 부를 수 있는 도구: 읽기 도구만. sync_repos·create_event·move_event 는 안 된다 */
export const CUSTOM_TOOLS = ['get_today_events', 'get_events_range', 'find_free_slots', 'get_mails', 'get_weather', 'get_news'] as const;

export const ITEM_LABELS: Record<ItemKey, string> = {
  weather: '날씨',
  events: '오늘 일정',
  mails: '메일',
  menu: '점심 메뉴',
  sync: '소스 동기화',
  news: '뉴스',
  suggestion: '제안 한 줄',
  custom: '직접 만든 항목',
};

/** 항목마다 둘 수 있는 칸 (key·note 는 공통) */
const FIELDS: Record<ItemKey, string[]> = {
  weather: ['week'],
  events: ['tomorrow'],
  mails: ['rest'],
  menu: [],
  sync: ['repos'],
  news: ['general', 'it'],
  suggestion: [],
  custom: ['title', 'tools'],
};

export interface Item {
  key: ItemKey;
  note?: string;
  week?: boolean;
  tomorrow?: boolean;
  rest?: boolean;
  repos?: string[];
  general?: number;
  it?: number;
  title?: string;
  tools?: string[];
}

export interface MyBriefing {
  version: 1;
  template: string;
  title?: string;
  description?: string;
  updatedAt?: string;
  items: Item[];
}

const TOP_FIELDS = ['version', 'template', 'title', 'description', 'updatedAt', 'items'];
const MAX_ITEMS = 12;
const MAX_CUSTOM = 3;

/** 사용자가 정한 글(메모·제목): 한 줄, 길이 제한, 링크·멘션·자리표시·명령 흉내 금지 */
function badText(s: string, max: number): string | undefined {
  if (s.trim() === '') return '비어 있음';
  if ([...s].length > max) return `${max}자 넘음`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/.test(s)) return '줄바꿈·제어·숨은 문자';
  if (/`|\{\{|\}\}|<|>/.test(s)) return '백틱·{{ }}·< > 는 쓸 수 없음';
  if (/https?:|www\.|:\/\/|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/i.test(s)) return '링크·이메일 주소는 쓸 수 없음';
  return undefined;
}

const isInt = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

export function validateMyBriefing(raw: unknown): { ok: true; value: MyBriefing } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['JSON 객체가 아님'] };
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!TOP_FIELDS.includes(k)) errors.push(`모르는 칸: ${k}`);
  if (o.version !== 1) errors.push('version 은 1');
  if (typeof o.template !== 'string' || !/^[a-z][a-z0-9-]{0,23}$/.test(o.template)) errors.push('template 은 영문 소문자 이름 (예: full, basic, developer, custom)');
  for (const k of ['title', 'description'] as const) {
    if (o[k] === undefined) continue;
    const why = typeof o[k] === 'string' ? badText(o[k] as string, k === 'title' ? 30 : 80) : '글자가 아님';
    if (why) errors.push(`${k}: ${why}`);
  }
  if (o.updatedAt !== undefined && (typeof o.updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\+09:00|Z)$/.test(o.updatedAt))) {
    errors.push('updatedAt 은 YYYY-MM-DDTHH:MM+09:00');
  }
  if (!Array.isArray(o.items) || o.items.length === 0) {
    errors.push('items 가 비어 있음 (항목을 모두 끄려면 브리핑을 멈춘다)');
    return { ok: false, errors };
  }
  if (o.items.length > MAX_ITEMS) errors.push(`items 는 ${MAX_ITEMS}개까지`);

  const seen = new Set<string>();
  const customTitles = new Set<string>();
  let customCount = 0;
  o.items.forEach((it, i) => {
    const at = `items[${i}]`;
    if (it === null || typeof it !== 'object' || Array.isArray(it)) { errors.push(`${at}: 객체가 아님`); return; }
    const item = it as Record<string, unknown>;
    const key = item.key;
    if (typeof key !== 'string' || !(ITEM_KEYS as readonly string[]).includes(key)) {
      errors.push(`${at}: key 는 ${ITEM_KEYS.join(', ')} 중 하나`);
      return;
    }
    const k = key as ItemKey;
    const where = `${at}(${k})`;
    for (const f of Object.keys(item)) {
      if (f !== 'key' && f !== 'note' && !FIELDS[k].includes(f)) errors.push(`${where}: ${f} 칸은 이 항목에 없음`);
    }
    if (k === 'custom') customCount += 1;
    else if (seen.has(k)) errors.push(`${where}: 같은 항목이 두 번`);
    seen.add(k);

    if (item.note !== undefined) {
      const why = typeof item.note === 'string' ? badText(item.note, k === 'custom' ? 120 : 80) : '글자가 아님';
      if (why) errors.push(`${where} note: ${why}`);
    }
    for (const b of ['week', 'tomorrow', 'rest'] as const) {
      if (item[b] !== undefined && typeof item[b] !== 'boolean') errors.push(`${where}: ${b} 는 true/false`);
    }
    if (k === 'sync' && item.repos !== undefined) {
      const r = item.repos;
      if (!Array.isArray(r) || r.length > 10 || !r.every((x) => typeof x === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(x))) {
        errors.push(`${where}: repos 는 레포 이름 목록 (영문·숫자·._-, 10개까지, 비우면 기본 레포)`);
      } else if (new Set(r).size !== r.length) errors.push(`${where}: repos 에 같은 이름이 두 번`);
    }
    if (k === 'news') {
      for (const c of ['general', 'it'] as const) {
        if (item[c] !== undefined && !isInt(item[c], 0, 5)) errors.push(`${where}: ${c} 는 0~5 정수`);
      }
      const g = item.general ?? 2;
      const t = item.it ?? 2;
      if (g === 0 && t === 0) errors.push(`${where}: general·it 가 모두 0 (뉴스를 빼려면 항목을 지운다)`);
    }
    if (k === 'custom') {
      if (typeof item.title !== 'string') errors.push(`${where}: title 이 필요함`);
      else {
        const why = badText(item.title, 20);
        if (why) errors.push(`${where} title: ${why}`);
        else if (customTitles.has(item.title)) errors.push(`${where}: 같은 제목이 두 번`);
        customTitles.add(item.title);
      }
      if (item.note === undefined) errors.push(`${where}: note(무엇을 보여 줄지)가 필요함`);
      const tools = item.tools;
      if (!Array.isArray(tools) || tools.length < 1 || tools.length > 2) errors.push(`${where}: tools 는 1~2개`);
      else {
        for (const t of tools) {
          if (typeof t !== 'string' || !(CUSTOM_TOOLS as readonly string[]).includes(t)) errors.push(`${where}: tools 에 쓸 수 없는 도구 ${JSON.stringify(t)} (가능: ${CUSTOM_TOOLS.join(', ')})`);
        }
        if (new Set(tools).size !== tools.length) errors.push(`${where}: tools 에 같은 도구가 두 번`);
      }
    }
  });
  if (customCount > MAX_CUSTOM) errors.push(`직접 만든 항목(custom)은 ${MAX_CUSTOM}개까지`);
  if (errors.length) return { ok: false, errors };
  return { ok: true, value: o as unknown as MyBriefing };
}

/** 한 줄 요약: "basic · 날씨, 오늘 일정, 메일, 뉴스(일반 2·IT 0), 제안 한 줄" */
export function summarize(b: MyBriefing): string {
  const parts = b.items.map((it) => {
    if (it.key === 'custom') return `직접: ${it.title}`;
    let s = ITEM_LABELS[it.key];
    if (it.key === 'news') s += `(일반 ${it.general ?? 2}·IT ${it.it ?? 2})`;
    if (it.key === 'weather' && it.week) s += '(이번 주 포함)';
    if (it.key === 'events' && it.tomorrow) s += '(내일 첫 일정 포함)';
    if (it.key === 'mails' && it.rest === false) s += '(먼저 볼 것만)';
    if (it.key === 'sync' && it.repos?.length) s += `(${it.repos.join(', ')})`;
    return s;
  });
  return `${b.template} · ${parts.join(', ')}`;
}

function isMain(): boolean {
  try {
    const self = new URL(import.meta.url).pathname;
    const arg = process.argv[1] ?? '';
    return arg !== '' && (self === arg || self.endsWith(`/${arg.replace(/^\.\//, '')}`));
  } catch {
    return false;
  }
}

if (isMain()) {
  const file = process.argv[2];
  if (!file) {
    console.log('오류: 사용법 my-briefing-check.ts <파일>');
    process.exit(2);
  }
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') {
      console.log(`없음: ${file}`);
      process.exit(3);
    }
    console.log(`오류: 파일을 읽지 못함 — ${(e as Error).message.slice(0, 200)}`);
    process.exit(1);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    console.log(`오류: JSON 형식 — ${(e as Error).message.slice(0, 200)}`);
    process.exit(1);
  }
  const r = validateMyBriefing(raw);
  if (r.ok) {
    console.log(`OK ${summarize(r.value)}`);
    process.exit(0);
  }
  for (const e of r.errors) console.log(`오류: ${e}`);
  process.exit(1);
}
