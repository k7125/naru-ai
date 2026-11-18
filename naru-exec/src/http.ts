// HTTP 서버: 127.0.0.1 전용, POST /actions/<동작>만 받는다.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { BusyError, InputError, NotConfiguredError, isActionName, runAction, type ActionContext, type ActionResult } from './actions.ts';
import { makeTokenChecker } from './auth.ts';
import { redact } from './git.ts';
import { NotifyError } from './notify.ts';

export const HOST = '127.0.0.1'; // 설정으로 바꿀 수 없다
export const MAX_BODY_BYTES = 4096;

export interface ServerOptions extends ActionContext {
  token: string;
  log?: (entry: Record<string, unknown>) => void;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: Record<string, unknown>;
  readonly headers: Record<string, string>;
  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

function readBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length'] ?? 0);
    if (declared > MAX_BODY_BYTES) {
      reject(new HttpError(413, 'payload_too_large', `본문은 ${MAX_BODY_BYTES}바이트까지`));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new HttpError(413, 'payload_too_large', `본문은 ${MAX_BODY_BYTES}바이트까지`));
        req.pause();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** 로그에 남길 경로: 경로 부분만, 안전한 글자만, 길이 제한 */
function safePath(url: string | undefined): string {
  const pathname = (url ?? '').split('?')[0] ?? '';
  return pathname.replace(/[^A-Za-z0-9/_.-]/g, '?').slice(0, 100);
}

/** 로그에 남길 결과 요약. 제목·메시지 내용은 남기지 않는다 */
function summarize(result: ActionResult): Record<string, unknown> {
  if (result.action === 'notify_conflict') {
    return { notify: { status: result.status, movable: result.movable } };
  }
  return { repos: result.repos.map((r) => ({
    name: r.name,
    status: r.status,
    ...(r.reason ? { reason: r.reason } : {}),
    branches: r.branches.map((b) => `${b.branch}:${b.status}${b.reason ? `(${b.reason})` : ''}`),
  })) };
}

export function createServer(opts: ServerOptions): http.Server {
  const checkToken = makeTokenChecker(opts.token);
  const log = opts.log ?? ((entry) => console.log(JSON.stringify(entry)));

  return http.createServer(async (req, res) => {
    const started = Date.now();
    let status = 500;
    let extra: Record<string, unknown> = {};
    try {
      // 1. 인증이 먼저. 인증 없는 요청에는 경로가 있는지도 알려주지 않는다.
      if (!checkToken(req.headers.authorization)) {
        throw new HttpError(401, 'unauthorized', '인증 필요', {}, { 'WWW-Authenticate': 'Bearer' });
      }
      // 2. 경로와 메서드
      const match = /^\/actions\/([a-z_]{1,40})$/.exec((req.url ?? '').split('?')[0] ?? '');
      const name = match?.[1];
      if (!name || !isActionName(name)) throw new HttpError(404, 'unknown_action', '알 수 없는 동작');
      if (req.method !== 'POST') throw new HttpError(405, 'method_not_allowed', 'POST만 허용', {}, { Allow: 'POST' });
      // 3. 본문
      const type = req.headers['content-type'] ?? '';
      if (!/^application\/json(\s*;|$)/i.test(type)) throw new HttpError(415, 'unsupported_media_type', 'Content-Type은 application/json');
      const text = await readBody(req);
      let input: unknown = {};
      if (text.trim() !== '') {
        try {
          input = JSON.parse(text);
        } catch {
          throw new HttpError(400, 'invalid_json', 'JSON 형식이 아님');
        }
      }
      // 4. 실행
      const result = await runAction(name, input, opts);
      status = 200;
      extra = { action: name, ...summarize(result) };
      send(res, 200, result);
    } catch (e) {
      let err: HttpError;
      if (e instanceof HttpError) err = e;
      else if (e instanceof InputError) err = new HttpError(400, e.code, e.message, e.details);
      else if (e instanceof BusyError) err = new HttpError(409, 'busy', e.message);
      else if (e instanceof NotConfiguredError) err = new HttpError(503, 'not_configured', e.message);
      else if (e instanceof NotifyError) {
        err = new HttpError(502, e.code, e.message);
        extra = { error: e.code };
      }
      else {
        err = new HttpError(500, 'internal_error', '내부 오류');
        extra = { error: redact(String((e as Error)?.message ?? e)).slice(0, 300) };
      }
      status = err.status;
      send(res, err.status, { error: { code: err.code, message: err.message, ...err.details } }, err.headers, status !== 409);
    } finally {
      log({ t: new Date().toISOString(), method: req.method, path: safePath(req.url), status, ms: Date.now() - started, ...extra });
    }
  });
}

function send(res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}, close = false): void {
  if (res.headersSent) return;
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
    'Cache-Control': 'no-store',
    ...(close && status >= 400 ? { Connection: 'close' } : {}),
    ...headers,
  });
  res.end(text);
}

/** 127.0.0.1에만 바인딩해서 띄운다. port 0이면 빈 포트. */
export function listen(server: http.Server, port: number): Promise<AddressInfo> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.off('error', reject);
      resolve(server.address() as AddressInfo);
    });
  });
}
