// 진짜 Slack Web API 호출. 진짜 토큰은 이 파일 밖으로 나가지 않는다.

export const SLACK_TIMEOUT_MS = 15_000;

export interface ForwardResult {
  status: number;
  contentType: string;
  retryAfter?: string;
  body: Buffer;
}

export class SlackApi {
  readonly baseUrl: string;
  private readonly botToken: string;
  private readonly appToken: string;
  private readonly fetchImpl: typeof fetch;

  constructor(baseUrl: string, botToken: string, appToken: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = baseUrl;
    this.botToken = botToken;
    this.appToken = appToken;
    this.fetchImpl = fetchImpl;
  }

  /** 우리 서버가 직접 부르는 호출 (안내 문구, auth.test 등) */
  async call(method: string, params: Record<string, string> = {}, which: 'bot' | 'app' = 'bot'): Promise<Record<string, unknown>> {
    const res = await this.fetchImpl(this.baseUrl + method, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${which === 'bot' ? this.botToken : this.appToken}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(SLACK_TIMEOUT_MS),
    });
    const data = (await res.json()) as Record<string, unknown>;
    return data;
  }

  async postMessage(channel: string, text: string): Promise<boolean> {
    try {
      const r = await this.call('chat.postMessage', { channel, text });
      return r.ok === true;
    } catch {
      return false;
    }
  }

  /** PC 요청을 진짜 Bot Token으로 바꿔 그대로 보낸다 */
  async forward(method: string, body: Buffer, contentType: string): Promise<ForwardResult> {
    return this.send(this.baseUrl + method, body, contentType);
  }

  /** files.getUploadURLExternal 이 준 업로드 주소로 파일 바이트를 보낸다 */
  async upload(url: string, body: Buffer, contentType: string): Promise<ForwardResult> {
    return this.send(url, body, contentType, 60_000);
  }

  /** 파일 내려받기 (url_private) */
  async download(url: string, maxBytes: number): Promise<ForwardResult> {
    const res = await this.fetchImpl(url, {
      headers: { Authorization: `Bearer ${this.botToken}` },
      signal: AbortSignal.timeout(60_000),
    });
    const len = Number(res.headers.get('content-length') ?? 0);
    if (len > maxBytes) return { status: 413, contentType: 'text/plain', body: Buffer.from('too large') };
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) return { status: 413, contentType: 'text/plain', body: Buffer.from('too large') };
    return { status: res.status, contentType: res.headers.get('content-type') ?? 'application/octet-stream', body: buf };
  }

  private async send(url: string, body: Buffer, contentType: string, timeout = SLACK_TIMEOUT_MS): Promise<ForwardResult> {
    const res = await this.fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.botToken}`, 'Content-Type': contentType },
      body: new Uint8Array(body),
      signal: AbortSignal.timeout(timeout),
    });
    return {
      status: res.status,
      contentType: res.headers.get('content-type') ?? 'application/json',
      retryAfter: res.headers.get('retry-after') ?? undefined,
      body: Buffer.from(await res.arrayBuffer()),
    };
  }
}
