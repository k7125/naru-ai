// naru.ts relay test-pc — 시험용 PC (로드맵 3단계 R3-4, docs/relay.md)
//
// node scripts/naru.ts relay test-pc <연결 코드> [--url https://…] [--name test-pc]
//
// 나루를 설치하지 않은 사람(동료)의 "PC" 역할을 잠깐 대신한다. 공용 봇 두 사람 라우팅·PC 꺼짐 안내를 확인하는 용도.
// - 동료가 공용 봇 DM에 `연결` → 받은 코드를 이 명령에 넣으면 이 프로그램이 "동료의 PC"로 등록된다
// - 동료가 DM을 보내면 정해진 문구로만 대답한다. 메시지 내용을 되풀이·저장·출력하지 않는다 (받은 횟수만 셈)
// - PC 토큰은 메모리에만 (파일에 쓰지 않음). Ctrl+C 로 끄면 → 중계가 "PC가 꺼져 있어요" 안내
// - 끝나면 동료가 공용 봇 DM에 `연결 해제` (토큰 폐기)
// 의존성 없음: Node 22 내장 fetch·WebSocket. 나노클로 어댑터와 같은 Socket Mode 방식으로 중계에 붙는다.

import { UsageError } from './service.ts';

export interface PairResult { userId: string; dmChannelId: string; botToken: string; appToken: string }

export const TEST_PC_REPLY = (name: string) => `(시험 PC \`${name}\`) 메시지를 받았어요. 진짜 나루 대신 이 시험 프로그램이 대답했어요 — 내용은 저장하지 않아요.`;

type Fetch = typeof fetch;

export async function pairTestPc(base: string, code: string, pcName: string, f: Fetch = fetch): Promise<PairResult> {
  const res = await f(`${base}/pair`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code, pcName }) });
  const j = (await res.json().catch(() => ({}))) as Partial<PairResult> & { ok?: boolean; error?: string };
  if (!res.ok || !j.ok) throw new UsageError(`연결 실패: HTTP ${res.status} ${j.error ?? ''} — 코드는 10분 동안 한 번만 쓸 수 있어요. 공용 봇 DM에 \`연결\`을 다시 보내 새 코드를 받기`);
  if (!/^U[A-Z0-9]+$/.test(j.userId ?? '') || !/^D[A-Z0-9]+$/.test(j.dmChannelId ?? '') || !j.botToken?.startsWith('xoxb-naru-') || !j.appToken?.startsWith('xapp-naru-')) throw new UsageError('중계 응답 모양이 이상함');
  return { userId: j.userId!, dmChannelId: j.dmChannelId!, botToken: j.botToken!, appToken: j.appToken! };
}

async function api(base: string, token: string, method: string, body: Record<string, unknown>, f: Fetch): Promise<{ ok?: boolean; error?: string; url?: string }> {
  const res = await f(`${base}/api/${method}`, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json; charset=utf-8' }, body: JSON.stringify(body) });
  return (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; url?: string };
}

interface Envelope { envelope_id?: string; type?: string; payload?: { event?: { type?: string; user?: string; channel?: string; bot_id?: string; subtype?: string } } }

/** 대답할 메시지인지: 그 사람이 그 DM에 쓴 사람 메시지만 (봇 자신의 메시지·수정·삭제는 아님) */
export function shouldReply(env: Envelope, pair: Pick<PairResult, 'userId' | 'dmChannelId'>): boolean {
  const ev = env.payload?.event;
  return env.type === 'events_api' && ev?.type === 'message' && !ev.bot_id && (ev.subtype === undefined || ev.subtype === 'file_share')
    && ev.user === pair.userId && ev.channel === pair.dmChannelId;
}

export interface TestPc { close(): void; readonly received: number; readonly replied: number; done: Promise<void> }

/** 중계에 붙어 대답을 시작한다. 로그는 log 로 (내용 없이) */
export async function runTestPc(base: string, pair: PairResult, name: string, log: (s: string) => void = console.log, f: Fetch = fetch): Promise<TestPc> {
  const open = await api(base, pair.appToken, 'apps.connections.open', {}, f);
  if (!open.ok || !open.url) throw new UsageError(`소켓 주소를 못 받음: ${open.error ?? '-'}`);
  const ws = new WebSocket(open.url);
  let received = 0;
  let replied = 0;
  let closedByUs = false;
  const done = new Promise<void>((resolve) => {
    ws.addEventListener('close', (e) => { log(closedByUs ? '중계 연결을 닫았습니다 (PC 꺼짐)' : `중계 연결이 끊김 (${e.code}) — 다시 하려면 공용 봇 DM에서 새 코드`); resolve(); });
  });
  ws.addEventListener('message', async (m) => {
    let env: Envelope;
    try { env = JSON.parse(String(m.data)); } catch { return; }
    if (env.type === 'hello') { log(`✅ 중계에 붙었습니다 — 시험 PC \`${name}\` 가 Slack 사용자 ${pair.userId} 의 PC 로 동작 중 (끄려면 Ctrl+C)`); return; }
    if (env.envelope_id) ws.send(JSON.stringify({ envelope_id: env.envelope_id }));
    if (!shouldReply(env, pair)) return;
    received += 1;
    const r = await api(base, pair.botToken, 'chat.postMessage', { channel: pair.dmChannelId, text: TEST_PC_REPLY(name) }, f);
    if (r.ok) replied += 1;
    log(`${new Date().toLocaleTimeString('ko-KR')} DM 받음 → ${r.ok ? '대답함' : `대답 실패 (${r.error ?? '-'})`}  (받음 ${received}, 대답 ${replied})`);
  });
  await new Promise<void>((resolve, reject) => {
    ws.addEventListener('open', () => resolve(), { once: true });
    ws.addEventListener('error', () => reject(new UsageError('중계 소켓 연결 실패')), { once: true });
  });
  return {
    close() { closedByUs = true; ws.close(1000); },
    get received() { return received; },
    get replied() { return replied; },
    done,
  };
}

export async function testPcMain(base: string, code: string, name: string) {
  if (!/^[A-Za-z0-9._-]{1,40}$/.test(name)) throw new UsageError('--name 은 영문·숫자·._- 40자까지');
  console.log(`시험 PC: ${base} 에 코드로 연결합니다 (토큰은 메모리에만, 메시지 내용은 출력·저장하지 않음)`);
  const pair = await pairTestPc(base, code.trim().toUpperCase(), name);
  console.log(`연결됨: Slack 사용자 ${pair.userId}, 공용 봇 DM ${pair.dmChannelId}`);
  const pc = await runTestPc(base, pair, name);
  const stop = () => { pc.close(); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  await pc.done;
  console.log(`끝: 받음 ${pc.received}, 대답 ${pc.replied}. 이제 그 사람이 DM을 보내면 "PC가 꺼져 있어요" 안내가 갑니다.\n정리: 그 사람이 공용 봇 DM에 \`연결 해제\` (토큰 폐기)`);
}
