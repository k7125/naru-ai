// HTTP 서버와 부품 조립. 127.0.0.1 에만 바인딩하고 Caddy가 앞에서 HTTPS를 받는다.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RelayConfig } from './config.ts';
import { HOST } from './config.ts';
import { FileProxy, MAX_UPLOAD_BYTES } from './files.ts';
import { consoleLogger, type Logger } from './log.ts';
import { FailLimiter, Pairing } from './pairing.ts';
import { PcHub } from './pc-hub.ts';
import { Router } from './router.ts';
import { SlackApi } from './slack-api.ts';
import { SlackSocket } from './slack-socket.ts';
import { Store } from './store.ts';
import { bearer } from './tokens.ts';
import { handleApiCall } from './web-api.ts';

export const MAX_API_BODY = 1024 * 1024;
const MAX_PAIR_BODY = 1024;

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function readBody(req: http.IncomingMessage, max: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    if (Number(req.headers['content-length'] ?? 0) > max) {
      reject(new HttpError(413, 'payload too large'));
      req.resume();
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let failed = false;
    req.on('data', (c: Buffer) => {
      if (failed) return;
      size += c.length;
      if (size > max) {
        failed = true;
        reject(new HttpError(413, 'payload too large'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!failed) resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
  });
}

function send(res: http.ServerResponse, status: number, body: string | Buffer, headers: Record<string, string> = {}): void {
  res.writeHead(status, { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...headers });
  res.end(body);
}

function sendJson(res: http.ServerResponse, status: number, data: unknown): void {
  send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8' });
}

/** Caddy가 붙인 X-Forwarded-For 의 마지막 값 (우리는 127.0.0.1 에만 바인딩하므로 앞단은 Caddy뿐) */
function clientIp(req: http.IncomingMessage): string {
  const xff = req.headers['x-forwarded-for'];
  const last = (Array.isArray(xff) ? xff.join(',') : xff ?? '').split(',').map((x) => x.trim()).filter(Boolean).pop();
  return last ?? req.socket.remoteAddress ?? 'unknown';
}

export interface RelayOptions {
  log?: Logger;
  fetchImpl?: typeof fetch;
  /** 시험용: 소켓 박동 간격 */
  pcPingIntervalMs?: number;
}

export interface Relay {
  server: http.Server;
  store: Store;
  hub: PcHub;
  router: Router;
  socket: SlackSocket;
  /** auth.test 로 봇·워크스페이스 정보를 받고 Slack 소켓을 연다 */
  start(): Promise<void>;
  listen(port?: number): Promise<number>;
  stop(): Promise<void>;
}

export function createRelay(config: RelayConfig, opts: RelayOptions = {}): Relay {
  const log = opts.log ?? consoleLogger;
  const store = Store.open(config.dataDir);
  const api = new SlackApi(config.slackApiUrl, config.botToken, config.appToken, opts.fetchImpl);
  const files = new FileProxy(config.publicUrl);
  const pairing = new Pairing();
  const pairLimiter = new FailLimiter(10, 10 * 60 * 1000);
  let botUserId: string | undefined;
  let teamId = config.teamId;

  const hub = new PcHub({ log, pingIntervalMs: opts.pcPingIntervalMs });
  const router = new Router({ store, pairing, hub, files, api, log, teamId: () => teamId, installUrl: config.installUrl });
  const socket = new SlackSocket({ api, log, onEnvelope: (env) => router.route(env) });
  const deps = { store, api, files, hub, publicUrl: config.publicUrl, botUserId: () => botUserId, log };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://relay');
    const path = url.pathname;
    try {
      if (req.method === 'GET' && path === '/healthz') {
        sendJson(res, 200, { ok: true, slack: socket.connected });
        return;
      }
      const apiMatch = /^\/api\/([A-Za-z.]{3,80})$/.exec(path);
      if (req.method === 'POST' && apiMatch) {
        const body = await readBody(req, MAX_API_BODY);
        const r = await handleApiCall(apiMatch[1]!, body, String(req.headers['content-type'] ?? ''), req.headers.authorization, deps);
        send(res, r.status, r.body, r.headers);
        return;
      }
      if (req.method === 'POST' && path === '/pair') {
        const ip = clientIp(req);
        if (pairLimiter.blocked(ip)) {
          sendJson(res, 429, { ok: false, error: 'too_many_attempts' });
          return;
        }
        let input: { code?: unknown; pcName?: unknown };
        try {
          input = JSON.parse((await readBody(req, MAX_PAIR_BODY)).toString('utf8')) as typeof input;
        } catch (err) {
          if (err instanceof HttpError) throw err;
          sendJson(res, 400, { ok: false, error: 'invalid_json' });
          return;
        }
        const r = await router.completePair(String(input.code ?? ''), String(input.pcName ?? ''));
        if (r === 'bad_name') {
          sendJson(res, 400, { ok: false, error: 'invalid_pc_name' });
          return;
        }
        if (r === 'bad_code') {
          pairLimiter.fail(ip);
          log({ kind: 'pair', result: 'bad_code' });
          sendJson(res, 400, { ok: false, error: 'invalid_code' });
          return;
        }
        sendJson(res, 200, { ok: true, userId: r.userId, dmChannelId: r.dmChannelId, teamId, apiUrl: `${config.publicUrl}/api/`, botToken: r.botToken, appToken: r.appToken });
        return;
      }
      if (req.method === 'POST' && path === '/unpair') {
        const user = store.byBotToken(bearer(req.headers.authorization));
        if (!user) {
          sendJson(res, 401, { ok: false, error: 'invalid_auth' });
          return;
        }
        router.unpair(user.userId);
        await api.postMessage(user.dmChannelId, '연결을 해제했어요 (PC에서 요청). 다시 연결하려면 `연결`이라고 보내 주세요.');
        sendJson(res, 200, { ok: true });
        return;
      }
      const upMatch = /^\/upload\/([A-Za-z0-9_-]{20,64})$/.exec(path);
      if (req.method === 'POST' && upMatch) {
        const user = store.byBotToken(bearer(req.headers.authorization));
        const slot = user ? files.takeUpload(upMatch[1]!, user.userId) : undefined;
        if (!user || !slot) {
          sendJson(res, 404, { ok: false, error: 'upload_not_found' });
          return;
        }
        // 멀티파트 머리말 여유 64KB
        const body = await readBody(req, Math.min(slot.maxBytes, MAX_UPLOAD_BYTES) + 64 * 1024);
        const r = await api.upload(slot.url, body, String(req.headers['content-type'] ?? 'application/octet-stream'));
        log({ kind: 'upload', user: user.userId, status: r.status, bytes: body.length });
        send(res, r.status, r.body, { 'Content-Type': r.contentType });
        return;
      }
      const fileMatch = /^\/files\/([A-Za-z0-9_-]{20,64})$/.exec(path);
      if (req.method === 'GET' && fileMatch) {
        const user = store.byBotToken(bearer(req.headers.authorization));
        const slot = user ? files.download(fileMatch[1]!, user.userId) : undefined;
        if (!user || !slot) {
          send(res, 404, 'not found', { 'Content-Type': 'text/plain' });
          return;
        }
        const r = await api.download(slot.url, slot.maxBytes);
        log({ kind: 'download', user: user.userId, status: r.status, bytes: r.body.length });
        send(res, r.status, r.body, { 'Content-Type': r.contentType });
        return;
      }
      send(res, 404, 'not found', { 'Content-Type': 'text/plain' });
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      log({ kind: 'http_error', path: path.slice(0, 40).replace(/[^A-Za-z0-9/._-]/g, '?'), status });
      if (!res.headersSent) send(res, status, status === 413 ? 'payload too large' : 'error', { 'Content-Type': 'text/plain' });
      else res.destroy();
    }
  });

  server.on('upgrade', (req, sock, head) => hub.handleUpgrade(req, sock, head));

  return {
    server,
    store,
    hub,
    router,
    socket,
    async start() {
      const r = await api.call('auth.test');
      if (r.ok !== true) throw new Error(`auth.test 실패: ${String(r.error)}`);
      botUserId = typeof r.user_id === 'string' ? r.user_id : undefined;
      const team = typeof r.team_id === 'string' ? r.team_id : undefined;
      if (teamId && team && teamId !== team) throw new Error('SLACK_TEAM_ID 가 봇 토큰의 워크스페이스와 다름');
      teamId = teamId ?? team;
      log({ kind: 'start', team: teamId, bot: botUserId, paired: store.count() });
      socket.start();
    },
    listen(port = config.port) {
      return new Promise((resolve) => {
        server.listen(port, HOST, () => resolve((server.address() as AddressInfo).port));
      });
    },
    async stop() {
      socket.stop();
      hub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
