// Bearer 토큰 확인. 두 값을 sha256으로 같은 길이로 만든 뒤 상수 시간 비교한다.
import { createHash, timingSafeEqual } from 'node:crypto';

export const MIN_TOKEN_LENGTH = 32;

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

export function validateToken(token: string | undefined): string {
  if (!token || token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
    throw new Error(`NARU_EXEC_TOKEN이 없거나 ${MIN_TOKEN_LENGTH}자보다 짧음 (공백 불가)`);
  }
  return token;
}

export function makeTokenChecker(token: string): (header: string | undefined) => boolean {
  const expected = digest(validateToken(token));
  return (header) => {
    const match = /^Bearer ([^\s]+)$/.exec(header ?? '');
    const given = digest(match?.[1] ?? '');
    // 헤더가 없어도 같은 비교를 거친다
    return timingSafeEqual(given, expected) && match !== null;
  };
}
