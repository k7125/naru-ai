// 동작 공용 오류. HTTP 서버가 상태 코드로 바꾼다.

/** 요청이 잘못됨 (HTTP 400) */
export class InputError extends Error {
  readonly code: string;
  readonly details: Record<string, unknown>;
  constructor(code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'InputError';
    this.code = code;
    this.details = details;
  }
}

/** 같은 동작이 이미 실행 중 (HTTP 409) */
export class BusyError extends Error {
  constructor() {
    super('같은 동작이 실행 중');
    this.name = 'BusyError';
  }
}

/** 이 동작에 필요한 설정이 없음 (HTTP 503) */
export class NotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NotConfiguredError';
  }
}
