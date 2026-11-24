// 연결 코드(일회용, 10분)와 실패 횟수 제한. 메모리에만 둔다 (재시작하면 코드는 사라짐 → 다시 `연결`).
import { newPairCode, normalizeCode } from './tokens.ts';

export const CODE_TTL_MS = 10 * 60 * 1000;

interface Pending {
  userId: string;
  dmChannelId: string;
  expires: number;
}

export class Pairing {
  private codes = new Map<string, Pending>(); // 정규화한 코드 → 대기
  private byUser = new Map<string, string>();
  private readonly now: () => number;

  constructor(now: () => number = Date.now) {
    this.now = now;
  }

  /** 사용자마다 코드 하나. 새로 받으면 이전 코드는 무효 */
  issue(userId: string, dmChannelId: string): string {
    this.purge();
    const prev = this.byUser.get(userId);
    if (prev) this.codes.delete(prev);
    let code = newPairCode();
    while (this.codes.has(normalizeCode(code))) code = newPairCode();
    const key = normalizeCode(code);
    this.codes.set(key, { userId, dmChannelId, expires: this.now() + CODE_TTL_MS });
    this.byUser.set(userId, key);
    return code;
  }

  /** 맞으면 쓰고 지운다 (한 번만) */
  consume(input: string): { userId: string; dmChannelId: string } | undefined {
    this.purge();
    const key = normalizeCode(input);
    if (key.length !== 8) return undefined;
    const p = this.codes.get(key);
    if (!p) return undefined;
    this.codes.delete(key);
    this.byUser.delete(p.userId);
    return { userId: p.userId, dmChannelId: p.dmChannelId };
  }

  cancel(userId: string): void {
    const key = this.byUser.get(userId);
    if (key) this.codes.delete(key);
    this.byUser.delete(userId);
  }

  private purge(): void {
    const t = this.now();
    for (const [k, p] of this.codes) {
      if (p.expires <= t) {
        this.codes.delete(k);
        if (this.byUser.get(p.userId) === k) this.byUser.delete(p.userId);
      }
    }
  }
}

/** 키(IP 등)마다 창 안의 실패 횟수 제한 */
export class FailLimiter {
  private fails = new Map<string, number[]>();
  private readonly max: number;
  private readonly windowMs: number;
  private readonly now: () => number;

  constructor(max: number, windowMs: number, now: () => number = Date.now) {
    this.max = max;
    this.windowMs = windowMs;
    this.now = now;
  }

  blocked(key: string): boolean {
    return this.recent(key).length >= this.max;
  }

  fail(key: string): void {
    const list = this.recent(key);
    list.push(this.now());
    this.fails.set(key, list);
  }

  private recent(key: string): number[] {
    const t = this.now();
    const list = (this.fails.get(key) ?? []).filter((x) => t - x < this.windowMs);
    if (list.length) this.fails.set(key, list);
    else this.fails.delete(key);
    return list;
  }
}

/** 사용자마다 안내 문구를 정해진 간격에 한 번만 */
export class NoticeThrottle {
  private last = new Map<string, number>();
  private readonly intervalMs: number;
  private readonly now: () => number;

  constructor(intervalMs: number, now: () => number = Date.now) {
    this.intervalMs = intervalMs;
    this.now = now;
  }

  allow(key: string): boolean {
    const t = this.now();
    const prev = this.last.get(key);
    if (prev !== undefined && t - prev < this.intervalMs) return false;
    this.last.set(key, t);
    return true;
  }

  reset(key: string): void {
    this.last.delete(key);
  }
}
