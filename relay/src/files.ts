// 파일 주소 바꾸기: PC가 files.slack.com 에 직접 가지 않게 한다.
// - 내려받기: 이벤트·응답 안의 url_private(_download)를 중계 /files/<id> 로 (그 사람만, 1시간)
// - 올리기: files.getUploadURLExternal 의 upload_url 을 중계 /upload/<id> 로 (그 사람만, 10분, 한 번)
import { newSecret } from './tokens.ts';

export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const DOWNLOAD_TTL_MS = 60 * 60 * 1000;
const UPLOAD_TTL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 5000;
const FILE_URL_KEYS = new Set(['url_private', 'url_private_download']);

interface Slot {
  url: string;
  userId: string;
  expires: number;
  maxBytes: number;
}

function isSlackFileUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && (u.hostname === 'files.slack.com' || u.hostname === 'slack-files.com' || u.hostname.endsWith('.slack-files.com'));
  } catch {
    return false;
  }
}

export class FileProxy {
  private downloads = new Map<string, Slot>();
  private uploads = new Map<string, Slot>();
  private readonly publicUrl: string;
  private readonly now: () => number;

  constructor(publicUrl: string, now: () => number = Date.now) {
    this.publicUrl = publicUrl;
    this.now = now;
  }

  /** 객체 안의 Slack 파일 주소를 중계 주소로 바꾼 사본 (그 사람 전용) */
  rewriteDownloads<T>(value: T, userId: string): T {
    const walk = (v: unknown, depth: number): unknown => {
      if (depth > 12 || v === null || typeof v !== 'object') return v;
      if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
      const out: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
        if (FILE_URL_KEYS.has(k) && typeof x === 'string' && isSlackFileUrl(x)) {
          out[k] = this.addDownload(x, userId);
        } else {
          out[k] = walk(x, depth + 1);
        }
      }
      return out;
    };
    return walk(value, 0) as T;
  }

  private addDownload(url: string, userId: string): string {
    this.purge();
    const id = newSecret(24);
    this.downloads.set(id, { url, userId, expires: this.now() + DOWNLOAD_TTL_MS, maxBytes: MAX_DOWNLOAD_BYTES });
    return `${this.publicUrl}/files/${id}`;
  }

  addUpload(url: string, userId: string, maxBytes: number): string {
    this.purge();
    const id = newSecret(24);
    this.uploads.set(id, { url, userId, expires: this.now() + UPLOAD_TTL_MS, maxBytes });
    return `${this.publicUrl}/upload/${id}`;
  }

  download(id: string, userId: string): Slot | undefined {
    const s = this.downloads.get(id);
    if (!s || s.expires <= this.now() || s.userId !== userId) return undefined;
    return s;
  }

  /** 한 번만 */
  takeUpload(id: string, userId: string): Slot | undefined {
    const s = this.uploads.get(id);
    if (!s || s.expires <= this.now() || s.userId !== userId) return undefined;
    this.uploads.delete(id);
    return s;
  }

  forget(userId: string): void {
    for (const m of [this.downloads, this.uploads]) for (const [k, s] of m) if (s.userId === userId) m.delete(k);
  }

  private purge(): void {
    const t = this.now();
    for (const m of [this.downloads, this.uploads]) {
      for (const [k, s] of m) if (s.expires <= t) m.delete(k);
      while (m.size > MAX_ENTRIES) {
        const first = m.keys().next().value;
        if (first === undefined) break;
        m.delete(first);
      }
    }
  }
}
