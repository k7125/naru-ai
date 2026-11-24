// PC 쪽 Socket Mode 흉내: apps.connections.open → 일회용 ticket → wss /socket?ticket=…
// 연결되면 hello를 보내고, 10초마다 ping(@slack/socket-mode는 30초 안에 서버 ping이 없으면 끊음).
// 한 사람에 연결 하나: 새 연결이 오면 이전 연결을 닫는다.
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Logger } from './log.ts';
import { newSecret } from './tokens.ts';

export const TICKET_TTL_MS = 30_000;

interface Conn {
  ws: WebSocket;
  alive: boolean;
}

export interface PcHubOptions {
  log: Logger;
  pingIntervalMs?: number;
  appId?: string;
  now?: () => number;
}

export class PcHub {
  private tickets = new Map<string, { userId: string; expires: number }>();
  private conns = new Map<string, Conn>();
  private readonly wss: WebSocketServer;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly appId: string;
  private readonly timer: NodeJS.Timeout;
  /** 연결이 생기거나 끊길 때 (router가 안내 간격을 되돌리는 데 씀) */
  onChange: (userId: string, connected: boolean) => void = () => {};

  constructor(opts: PcHubOptions) {
    this.log = opts.log;
    this.now = opts.now ?? Date.now;
    this.appId = opts.appId ?? 'A0NARURELAY';
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024, perMessageDeflate: false });
    this.timer = setInterval(() => this.heartbeat(), opts.pingIntervalMs ?? 10_000);
    this.timer.unref();
  }

  issueTicket(userId: string): string {
    this.purge();
    const ticket = newSecret(24);
    this.tickets.set(ticket, { userId, expires: this.now() + TICKET_TTL_MS });
    return ticket;
  }

  isConnected(userId: string): boolean {
    return this.conns.has(userId);
  }

  connectedCount(): number {
    return this.conns.size;
  }

  /** 봉투를 그 사람 PC로. 연결이 없으면 false */
  send(userId: string, envelope: unknown): boolean {
    const c = this.conns.get(userId);
    if (!c || c.ws.readyState !== c.ws.OPEN) return false;
    c.ws.send(JSON.stringify(envelope));
    return true;
  }

  disconnect(userId: string, reason: string): void {
    const c = this.conns.get(userId);
    if (!c) return;
    this.conns.delete(userId);
    c.ws.close(4001, reason.slice(0, 60));
    this.onChange(userId, false);
  }

  /** http 서버의 upgrade 이벤트에서 부른다 */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url ?? '/', 'http://relay');
    const ticket = url.searchParams.get('ticket') ?? '';
    this.purge();
    const t = this.tickets.get(ticket);
    if (url.pathname !== '/socket' || !t) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      this.log({ kind: 'pc_socket', state: 'rejected' });
      return;
    }
    this.tickets.delete(ticket); // 한 번만
    this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(t.userId, ws));
  }

  private attach(userId: string, ws: WebSocket): void {
    const prev = this.conns.get(userId);
    if (prev) {
      this.conns.delete(userId);
      prev.ws.close(4000, 'replaced');
    }
    const conn: Conn = { ws, alive: true };
    this.conns.set(userId, conn);
    ws.on('pong', () => {
      conn.alive = true;
    });
    ws.on('ping', () => {
      conn.alive = true;
    });
    ws.on('message', () => {
      // PC의 ack({envelope_id, payload}). Slack에는 이미 ack했으므로 버린다
      conn.alive = true;
    });
    ws.on('close', () => {
      if (this.conns.get(userId) === conn) {
        this.conns.delete(userId);
        this.log({ kind: 'pc_socket', state: 'closed', user: userId });
        this.onChange(userId, false);
      }
    });
    ws.on('error', () => {});
    ws.send(JSON.stringify({
      type: 'hello',
      num_connections: 1,
      debug_info: { host: 'naru-relay' },
      connection_info: { app_id: this.appId },
    }));
    this.log({ kind: 'pc_socket', state: 'connected', user: userId });
    this.onChange(userId, true);
  }

  private heartbeat(): void {
    for (const [userId, c] of this.conns) {
      if (!c.alive) {
        this.conns.delete(userId);
        c.ws.terminate();
        this.log({ kind: 'pc_socket', state: 'timeout', user: userId });
        this.onChange(userId, false);
        continue;
      }
      c.alive = false;
      try {
        c.ws.ping();
      } catch {
        // 다음 박동에서 정리
      }
    }
  }

  private purge(): void {
    const t = this.now();
    for (const [k, v] of this.tickets) if (v.expires <= t) this.tickets.delete(k);
  }

  close(): void {
    clearInterval(this.timer);
    for (const c of this.conns.values()) c.ws.terminate();
    this.conns.clear();
    this.wss.close();
  }
}
