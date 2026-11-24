// PC 토큰·연결 코드·일회용 id. 토큰 원문은 저장하지 않고 해시만 둔다.
import { createHash, randomBytes, randomInt } from 'node:crypto';

export const PC_BOT_PREFIX = 'xoxb-naru-';
export const PC_APP_PREFIX = 'xapp-naru-';

export function newSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

/** Slack 토큰 모양(xoxb-/xapp- + 영숫자·대시)에 맞게: base64url 의 _ 는 대시로 */
export function newPcToken(prefix: string): string {
  return prefix + newSecret(32).replace(/_/g, '-');
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

// 헷갈리는 글자(I, L, O, 0, 1) 뺀 31자
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function newPairCode(): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

/** 사용자가 친 코드를 비교용으로: 대문자, 영숫자만 */
export function normalizeCode(input: string): string {
  return input.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

/** Authorization: Bearer … 에서 토큰만 */
export function bearer(header: string | undefined): string | undefined {
  const m = /^Bearer ([A-Za-z0-9_.-]+)$/.exec(header ?? '');
  return m?.[1];
}
