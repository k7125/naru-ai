// briefing-sources.ts — get_weather·get_news 설정 확인 도구 (Node 22가 .ts를 바로 실행, 의존성 없음)
//
// 사용 (저장소 루트에서, 맥):
//   node scripts/briefing-sources.ts check [--write] [--config <경로>]
//       n8n 워크플로(tool-get_weather, tool-get_news)의 코드 노드를 이 PC에서 그대로 돌려
//       날씨 주소와 뉴스 피드가 실제로 응답하고 제목을 뽑을 수 있는지 확인한다.
//       HTTP 요청만 n8n 대신 이 스크립트가 보낸다 (같은 헤더·시간 제한).
//       --write: 확인 결과로 각 피드의 "verified" 값만 바꾼다 (나머지 줄은 그대로).
//       get_news는 verified: true 피드만 부르므로, 피드를 바꾸면 이 명령을 다시 돌린다.
//
// 코드 노드 실행: 워크플로 JSON의 jsCode를 그대로 꺼내 $input, $(), this.helpers.getBinaryDataBuffer만
// 흉내 내서 실행한다. 이 저장소의 워크플로 파일만 읽는다 (외부 코드 실행 아님).

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const WF_DIR = path.join(REPO_ROOT, 'n8n', 'workflows');

export interface Item {
  json: Record<string, any>;
  binary?: Record<string, unknown>;
  pairedItem?: { item: number };
}
interface RunContext {
  input: Item[];
  nodes?: Record<string, Item[]>;
  buffers?: Buffer[];
  /** $getWorkflowStaticData('global')가 돌려줄 객체 (코드가 바꾼 값이 그대로 남는다) */
  staticData?: Record<string, any>;
}

class UsageError extends Error {}

// ── 코드 노드 실행 ─────────────────────────────────────────────

export async function loadCodeNode(workflow: string, nodeName: string): Promise<string> {
  const wf = JSON.parse(await readFile(path.join(WF_DIR, `${workflow}.json`), 'utf8'));
  const node = (wf.nodes as any[]).find((n) => n.name === nodeName);
  if (!node || typeof node.parameters?.jsCode !== 'string') {
    throw new Error(`${workflow}.json 에 코드 노드 "${nodeName}" 이 없습니다`);
  }
  return node.parameters.jsCode;
}

export async function runCode(code: string, ctx: RunContext): Promise<Item[]> {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  const fn = new AsyncFunction('$input', '$', '$getWorkflowStaticData', code);
  const input = ctx.input;
  const nodes = ctx.nodes ?? {};
  const buffers = ctx.buffers ?? [];
  const self = {
    helpers: {
      getBinaryDataBuffer: async (i: number, prop: string) => {
        if (prop !== 'data' || !buffers[i]) throw new Error(`binary ${prop}[${i}] 없음`);
        return buffers[i];
      },
    },
  };
  const $input = { all: () => input, first: () => input[0] };
  const $ = (name: string) => {
    const its = nodes[name];
    if (!its) throw new Error(`노드 "${name}" 출력 없음`);
    return { all: () => its, first: () => its[0] };
  };
  const staticData = ctx.staticData ?? {};
  const $getWorkflowStaticData = (type: string) => {
    if (type !== 'global') throw new Error(`정적 데이터 ${type}은 시험에서 지원하지 않음`);
    return staticData;
  };
  return fn.call(self, $input, $, $getWorkflowStaticData);
}

const fileItem = (): Item => ({ json: {}, binary: { data: {} } });

// ── HTTP Request 노드 흉내 ─────────────────────────────────────

async function httpHeaders(workflow: string, nodeName: string): Promise<Record<string, string>> {
  const wf = JSON.parse(await readFile(path.join(WF_DIR, `${workflow}.json`), 'utf8'));
  const node = (wf.nodes as any[]).find((n) => n.name === nodeName);
  const list = node?.parameters?.headerParameters?.parameters ?? [];
  return Object.fromEntries(list.map((h: any) => [h.name, h.value]));
}

function errorItem(e: unknown, i: number): Item {
  const cause = (e as any)?.cause;
  const code = cause?.code ?? (e as any)?.name ?? 'Error';
  const message = (e as any)?.name === 'TimeoutError' ? 'timeout' : `${code} ${(e as Error)?.message ?? ''}`;
  return { json: { error: { message } }, pairedItem: { item: i } };
}

// ── 확인 ───────────────────────────────────────────────────────

interface FeedReport {
  category: string; name: string; url: string;
  status: number | null; contentType: string; bytes: number; encoding: string;
  ok: boolean; reason?: string; titles: string[];
}

export function setVerifiedInText(text: string, url: string, value: boolean): string {
  const esc = JSON.stringify(url).slice(1, -1).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const re = new RegExp(`("url"\\s*:\\s*"${esc}"\\s*,\\s*"verified"\\s*:\\s*)(true|false)`);
  if (!re.test(text)) throw new Error(`설정에서 피드 줄을 찾지 못했습니다 (url 뒤에 verified가 바로 와야 함): ${url}`);
  return text.replace(re, `$1${value}`);
}

export const WEATHER_TRIGGER = 'When Executed by Another Workflow';

async function checkWeather(cfgBuf: Buffer, days: number | ''): Promise<boolean> {
  console.log(`== 날씨 (get_weather, days=${days === '' ? '비움' : days})`);
  const build = await loadCodeNode('tool-get_weather', 'Build Request');
  const format = await loadCodeNode('tool-get_weather', 'Format Weather');
  const req = await runCode(build, {
    input: [fileItem()], buffers: [cfgBuf], nodes: { [WEATHER_TRIGGER]: [{ json: { days } }] },
  });
  const { url, timeoutMs } = req[0].json;
  const headers = await httpHeaders('tool-get_weather', 'Call open-meteo');
  let res: Item;
  const t0 = Date.now();
  try {
    const r = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    const text = await r.text();
    let body: unknown = text;
    try { body = JSON.parse(text); } catch { /* 문자열 그대로 */ }
    res = { json: { statusCode: r.status, headers: Object.fromEntries(r.headers), body } };
  } catch (e) {
    res = errorItem(e, 0);
  }
  const out = await runCode(format, { input: [res], nodes: { 'Build Request': req } });
  const j = out[0].json;
  console.log(`  ${Date.now() - t0}ms  status=${j.status}`);
  console.log('  ' + JSON.stringify(j, null, 0).slice(0, 400));
  return j.status === 'ok' && j.days === (days === '' ? 1 : days);
}

async function checkNews(cfgText: string): Promise<FeedReport[]> {
  console.log('== 뉴스 (get_news)');
  const cfg = JSON.parse(cfgText);
  // 확인할 때는 아직 verified가 아닌 피드도 모두 부른다
  for (const c of Object.values<any>(cfg.news?.categories ?? {})) for (const f of c.feeds ?? []) f.verified = true;
  const build = await loadCodeNode('tool-get_news', 'Build Feed Requests');
  const format = await loadCodeNode('tool-get_news', 'Format News');
  const metas = await runCode(build, { input: [fileItem()], buffers: [Buffer.from(JSON.stringify(cfg))] });
  const headers = await httpHeaders('tool-get_news', 'Fetch Feed');

  const reports: FeedReport[] = [];
  const allItems: Item[] = [];
  const allBuffers: Buffer[] = [];
  for (let i = 0; i < metas.length; i++) {
    const m = metas[i].json;
    const rep: FeedReport = { category: m.category, name: m.name, url: m.url, status: null, contentType: '', bytes: 0, encoding: '', ok: false, titles: [] };
    let item: Item;
    let buf: Buffer | undefined;
    try {
      const r = await fetch(m.url, { headers, signal: AbortSignal.timeout(m.timeoutMs), redirect: 'follow' });
      buf = Buffer.from(await r.arrayBuffer());
      rep.status = r.status;
      rep.contentType = r.headers.get('content-type') ?? '';
      rep.bytes = buf.length;
      rep.encoding = /encoding\s*=\s*["']([A-Za-z0-9_-]+)["']/i.exec(buf.subarray(0, 300).toString('latin1'))?.[1] ?? '(선언 없음)';
      item = { json: {}, binary: { data: {} }, pairedItem: { item: i } };
    } catch (e) {
      item = errorItem(e, i);
    }
    // 피드 하나만 넣어 돌려 본다 (제목 3개까지)
    const one = await runCode(format, {
      input: [{ ...item, pairedItem: { item: 0 } }],
      nodes: { 'Build Feed Requests': [{ json: { ...m, max: 3 } }] },
      buffers: buf ? [buf] : [],
    });
    const j = one[0].json;
    rep.titles = (j.categories?.[m.category] ?? []).map((t: any) => `${t.publishedAt ?? '시각 없음'}  ${t.title}`);
    rep.reason = j.failedFeeds?.[0]?.reason ?? (rep.status !== 200 && rep.status !== null ? `HTTP ${rep.status}` : undefined);
    rep.ok = rep.status === 200 && rep.titles.length > 0;
    reports.push(rep);
    if (rep.ok) { allItems.push({ ...item, pairedItem: { item: i } }); allBuffers.push(buf!); }

    console.log(`  [${rep.ok ? 'OK ' : '실패'}] ${m.category}/${m.name}  HTTP ${rep.status ?? '-'}  ${rep.contentType || '-'}  ${rep.bytes}B  encoding=${rep.encoding || '-'}${rep.reason && !rep.ok ? `  이유: ${rep.reason}` : ''}`);
    console.log(`         ${m.url}`);
    for (const t of rep.titles) console.log(`         · ${t}`);
  }

  // 확인된 피드만으로 실제 도구 결과 미리 보기
  if (allItems.length > 0) {
    const okMetas = metas.filter((_, i) => reports[i].ok);
    const preview = await runCode(format, {
      input: allItems.map((it, k) => ({ ...it, pairedItem: { item: k } })),
      nodes: { 'Build Feed Requests': okMetas },
      buffers: allBuffers,
    });
    console.log('  -- 도구 결과 미리 보기 (확인된 피드만)');
    console.log('  ' + JSON.stringify(preview[0].json.categories, null, 2).replace(/\n/g, '\n  '));
  }
  return reports;
}

export async function main(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  const known = new Set(['--write', '--config']);
  for (const a of rest) if (a.startsWith('--') && !known.has(a)) throw new UsageError(`알 수 없는 옵션: ${a}`);
  const ci = rest.indexOf('--config');
  const cfgPath = path.resolve(REPO_ROOT, ci >= 0 && rest[ci + 1] ? rest[ci + 1] : 'config/briefing-sources.json');
  if (cmd !== 'check') throw new UsageError('사용법: node scripts/briefing-sources.ts check [--write] [--config 경로]');

  const cfgText = await readFile(cfgPath, 'utf8');
  // 브리핑이 쓰는 기본(비움 = 오늘만)과 가장 긴 7일을 모두 확인한다
  const weatherOk = (await checkWeather(Buffer.from(cfgText), '')) && (await checkWeather(Buffer.from(cfgText), 7));
  const reports = await checkNews(cfgText);

  const cats = [...new Set(reports.map((r) => r.category))];
  const missing = cats.filter((c) => !reports.some((r) => r.category === c && r.ok));
  console.log('== 요약');
  console.log(`  날씨: ${weatherOk ? 'OK' : '실패'}`);
  console.log(`  피드: ${reports.filter((r) => r.ok).length}/${reports.length} 확인${missing.length ? `, 확인된 피드가 없는 분류: ${missing.join(', ')}` : ''}`);

  if (rest.includes('--write')) {
    let text = cfgText;
    for (const r of reports) text = setVerifiedInText(text, r.url, r.ok);
    JSON.parse(text);
    if (text !== cfgText) {
      await writeFile(cfgPath, text); // 같은 파일에 덮어쓴다 (n8n 단일 파일 마운트가 끊기지 않게)
      console.log(`  ${path.relative(REPO_ROOT, cfgPath)} 의 verified 값을 바꿨습니다. n8n에 반영: docker compose restart n8n`);
    } else {
      console.log('  verified 값 변경 없음');
    }
  } else {
    console.log('  verified 값을 바꾸려면 --write');
  }
  return weatherOk && missing.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => { console.error(e instanceof UsageError ? e.message : e); process.exit(2); },
  );
}
