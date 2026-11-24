// 시험용 가짜 Slack: Web API(/api/<메서드>) + Socket Mode(/link) + 파일 업로드·내려받기.
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { WebSocketServer, type WebSocket } from 'ws';

export const BOT = 'xoxb-1-real-bot-token';
export const APP = 'xapp-1-real-app-token';
export const TEAM = 'T0TEST01';
export const BOT_USER = 'UBOT00001';

export interface ApiCall {
  method: string;
  token: string | undefined;
  contentType: string;
  params: Record<string, string>;
}

export interface FakeSlack {
  apiUrl: string;
  origin: string;
  calls: ApiCall[];
  uploads: { path: string; token: string | undefined; contentType: string; body: Buffer }[];
  acks: string[];
  socketCount: () => number;
  emit: (envelope: unknown) => void;
  posted: (channel: string) => string[];
  waitPosted: (channel: string, n: number, timeoutMs?: number) => Promise<string[]>;
  fileBytes: Buffer;
  /** files.slack.com 주소를 가짜로 돌리는 fetch */
  fetchImpl: typeof fetch;
  close: () => Promise<void>;
}

export async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const p = (s.address() as AddressInfo).port;
      s.close(() => resolve(p));
    });
  });
}

export async function waitFor<T>(fn: () => T | undefined | false, timeoutMs = 3000, label = 'condition'): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`기다리다 시간 초과: ${label}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

function readAll(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });
}

export async function startFakeSlack(): Promise<FakeSlack> {
  const calls: ApiCall[] = [];
  const uploads: FakeSlack['uploads'] = [];
  const acks: string[] = [];
  const sockets = new Set<WebSocket>();
  const fileBytes = Buffer.from('PNGDATA-for-test');
  let origin = '';

  const server = http.createServer(async (req, res) => {
    const body = await readAll(req);
    const url = new URL(req.url ?? '/', 'http://x');
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1];
    const reply = (data: unknown) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(data));
    };
    if (url.pathname.startsWith('/upload/v1/')) {
      uploads.push({ path: url.pathname, token, contentType: String(req.headers['content-type'] ?? ''), body });
      res.writeHead(token === BOT ? 200 : 401);
      res.end('OK');
      return;
    }
    if (url.pathname.startsWith('/files-pri/')) {
      if (token !== BOT) {
        res.writeHead(403);
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(fileBytes);
      return;
    }
    const method = url.pathname.replace(/^\/api\//, '');
    const ct = String(req.headers['content-type'] ?? '');
    const params = ct.startsWith('application/json')
      ? (JSON.parse(body.toString() || '{}') as Record<string, string>)
      : Object.fromEntries(new URLSearchParams(body.toString()));
    calls.push({ method, token, contentType: ct, params });
    if (method === 'apps.connections.open') {
      if (token !== APP) return reply({ ok: false, error: 'invalid_auth' });
      return reply({ ok: true, url: `${origin.replace('http', 'ws')}/link` });
    }
    if (token !== BOT) return reply({ ok: false, error: 'invalid_auth' });
    switch (method) {
      case 'auth.test':
        return reply({ ok: true, user_id: BOT_USER, team_id: TEAM, bot_id: 'B0BOT0001', user: 'naru-shared' });
      case 'chat.postMessage':
        return reply({ ok: true, channel: params.channel, ts: `${Date.now() / 1000}`, message: { text: params.text } });
      case 'conversations.open':
        return reply({ ok: true, channel: { id: `D${String(params.users).slice(1)}` } });
      case 'users.info':
        return reply({ ok: true, user: { id: params.user, is_bot: params.user === BOT_USER } });
      case 'files.getUploadURLExternal':
        return reply({ ok: true, upload_url: `${origin}/upload/v1/abc${calls.length}`, file_id: 'F0FILE001' });
      case 'files.completeUploadExternal':
        return reply({ ok: true, files: [{ id: 'F0FILE001', url_private: 'https://files.slack.com/files-pri/T0TEST01-F0FILE001/chart.png' }] });
      default:
        return reply({ ok: true });
    }
  });
  const wss = new WebSocketServer({ server, path: '/link' });
  wss.on('connection', (ws) => {
    sockets.add(ws);
    ws.on('message', (d) => {
      const m = JSON.parse(d.toString()) as { envelope_id?: string };
      if (m.envelope_id) acks.push(m.envelope_id);
    });
    ws.on('close', () => sockets.delete(ws));
    ws.send(JSON.stringify({ type: 'hello', num_connections: 1 }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const posted = (channel: string) => calls.filter((c) => c.method === 'chat.postMessage' && c.params.channel === channel).map((c) => c.params.text ?? '');

  const fetchImpl: typeof fetch = (input, init) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const mapped = u.startsWith('https://files.slack.com/') ? `${origin}${new URL(u).pathname}` : u;
    return fetch(mapped, init);
  };

  return {
    apiUrl: `${origin}/api/`,
    origin,
    calls,
    uploads,
    acks,
    socketCount: () => sockets.size,
    emit: (envelope) => {
      for (const s of sockets) s.send(JSON.stringify(envelope));
    },
    posted,
    waitPosted: (channel, n, timeoutMs = 3000) => waitFor(() => (posted(channel).length >= n ? posted(channel) : undefined), timeoutMs, `posted ${channel} x${n}`),
    fileBytes,
    fetchImpl,
    close: () =>
      new Promise((resolve) => {
        for (const s of sockets) s.terminate();
        wss.close();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

let seq = 0;

export function messageEnvelope(user: string, channel: string, text: string, extra: Record<string, unknown> = {}, team = TEAM): Record<string, unknown> {
  seq += 1;
  return {
    envelope_id: `env-${seq}`,
    type: 'events_api',
    accepts_response_payload: false,
    payload: {
      team_id: team,
      api_app_id: 'A0APP0001',
      type: 'event_callback',
      event: { type: 'message', channel, channel_type: 'im', user, text, ts: `${1700000000 + seq}.000100`, ...extra },
    },
  };
}

export function actionEnvelope(user: string, channel: string, actionId: string, team = TEAM): Record<string, unknown> {
  seq += 1;
  return {
    envelope_id: `env-${seq}`,
    type: 'interactive',
    accepts_response_payload: true,
    payload: {
      type: 'block_actions',
      team: { id: team },
      user: { id: user },
      channel: { id: channel },
      container: { type: 'message', channel_id: channel },
      response_url: 'https://hooks.slack.com/actions/T/1/secret',
      actions: [{ action_id: actionId, value: 'yes' }],
    },
  };
}
