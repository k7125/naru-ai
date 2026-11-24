// 중계 ↔ Slack Socket Mode 연결 (진짜 App Token). 봉투를 받자마자 Slack에 ack하고 router로 넘긴다.
import WebSocket from 'ws';
import type { Logger } from './log.ts';
import type { SlackApi } from './slack-api.ts';

export interface Envelope {
  envelope_id?: string;
  type: string;
  payload?: Record<string, unknown>;
  accepts_response_payload?: boolean;
  retry_attempt?: number;
  retry_reason?: string;
  [k: string]: unknown;
}

export interface SlackSocketOptions {
  api: SlackApi;
  onEnvelope: (env: Envelope) => void | Promise<void>;
  log: Logger;
  pingIntervalMs?: number;
  /** 이만큼 pong이 없으면 끊고 다시 연결 */
  pongTimeoutMs?: number;
}

export class SlackSocket {
  private ws: WebSocket | null = null;
  private stopped = false;
  private failures = 0;
  private pingTimer: NodeJS.Timeout | undefined;
  private reconnectTimer: NodeJS.Timeout | undefined;
  private lastPong = 0;
  private readonly opts: Required<Omit<SlackSocketOptions, 'api' | 'onEnvelope' | 'log'>> & SlackSocketOptions;
  connected = false;

  constructor(opts: SlackSocketOptions) {
    this.opts = { pingIntervalMs: 15_000, pongTimeoutMs: 45_000, ...opts };
  }

  start(): void {
    this.stopped = false;
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.reconnectTimer);
    this.cleanup();
  }

  private cleanup(): void {
    clearInterval(this.pingTimer);
    this.connected = false;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.removeAllListeners();
      ws.on('error', () => {});
      ws.terminate();
    }
  }

  private scheduleReconnect(reason: string): void {
    this.cleanup();
    if (this.stopped) return;
    this.failures += 1;
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.failures - 1, 5));
    this.opts.log({ kind: 'slack_socket', state: 'reconnect', reason, delayMs: delay });
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => void this.connect(), delay);
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    let url: string;
    try {
      const r = await this.opts.api.call('apps.connections.open', {}, 'app');
      if (r.ok !== true || typeof r.url !== 'string') {
        this.scheduleReconnect(`connections_open_${String(r.error ?? 'no_url')}`);
        return;
      }
      url = r.url;
    } catch {
      this.scheduleReconnect('connections_open_failed');
      return;
    }
    if (this.stopped) return;
    const ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: 4 * 1024 * 1024 });
    this.ws = ws;
    ws.on('open', () => {
      this.lastPong = Date.now();
      clearInterval(this.pingTimer);
      this.pingTimer = setInterval(() => {
        if (Date.now() - this.lastPong > this.opts.pongTimeoutMs) {
          this.scheduleReconnect('pong_timeout');
          return;
        }
        try {
          ws.ping();
        } catch {
          this.scheduleReconnect('ping_failed');
        }
      }, this.opts.pingIntervalMs);
    });
    ws.on('pong', () => {
      this.lastPong = Date.now();
    });
    ws.on('ping', () => {
      this.lastPong = Date.now(); // ws가 자동으로 pong
    });
    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let env: Envelope;
      try {
        env = JSON.parse(data.toString()) as Envelope;
      } catch {
        return;
      }
      if (env.type === 'hello') {
        this.connected = true;
        this.failures = 0;
        this.opts.log({ kind: 'slack_socket', state: 'connected' });
        return;
      }
      if (env.type === 'disconnect') {
        this.scheduleReconnect(`slack_disconnect_${String(env.reason ?? '')}`.slice(0, 60));
        return;
      }
      if (env.envelope_id) {
        // Slack에는 바로 ack (PC가 늦거나 꺼져 있어도 Slack이 재전송하지 않게)
        ws.send(JSON.stringify({ envelope_id: env.envelope_id }));
      }
      Promise.resolve(this.opts.onEnvelope(env)).catch((err: unknown) => {
        this.opts.log({ kind: 'route_error', error: err instanceof Error ? err.name : 'unknown' });
      });
    });
    ws.on('close', () => this.scheduleReconnect('closed'));
    ws.on('error', () => this.scheduleReconnect('error'));
  }
}
