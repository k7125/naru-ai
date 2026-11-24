// 사용자 ↔ PC 연결 기록. 저장하는 것: 사용자 ID, DM 대화방 id, PC 이름, 토큰 해시, 연결 시각뿐.
// 메시지 내용은 어디에도 저장하지 않는다.
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PC_APP_PREFIX, PC_BOT_PREFIX, hashToken, newPcToken } from './tokens.ts';

export interface UserRecord {
  userId: string;
  dmChannelId: string;
  pcName: string;
  botTokenHash: string;
  appTokenHash: string;
  pairedAt: string;
}

interface FileShape {
  version: 1;
  users: Record<string, UserRecord>;
}

export const USER_ID_RE = /^[UW][A-Z0-9]{5,20}$/;
export const DM_ID_RE = /^D[A-Z0-9]{5,20}$/;
export const PC_NAME_RE = /^[A-Za-z0-9._-]{1,40}$/;

export class Store {
  readonly file: string;
  private users = new Map<string, UserRecord>();
  private byBot = new Map<string, string>();
  private byApp = new Map<string, string>();
  private byDm = new Map<string, string>();

  private constructor(file: string) {
    this.file = file;
  }

  static open(dataDir: string): Store {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const store = new Store(path.join(dataDir, 'users.json'));
    let raw: string | undefined;
    try {
      raw = readFileSync(store.file, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
    }
    if (raw !== undefined) {
      const data = JSON.parse(raw) as FileShape;
      if (data.version !== 1 || typeof data.users !== 'object') throw new Error('users.json 형식이 아님');
      for (const rec of Object.values(data.users)) store.index(rec);
    }
    return store;
  }

  private index(rec: UserRecord): void {
    this.users.set(rec.userId, rec);
    this.byBot.set(rec.botTokenHash, rec.userId);
    this.byApp.set(rec.appTokenHash, rec.userId);
    this.byDm.set(rec.dmChannelId, rec.userId);
  }

  private unindex(rec: UserRecord): void {
    this.users.delete(rec.userId);
    this.byBot.delete(rec.botTokenHash);
    this.byApp.delete(rec.appTokenHash);
    this.byDm.delete(rec.dmChannelId);
  }

  private save(): void {
    const data: FileShape = { version: 1, users: Object.fromEntries(this.users) };
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.file);
  }

  get(userId: string): UserRecord | undefined {
    return this.users.get(userId);
  }

  byChannel(channelId: string): UserRecord | undefined {
    const id = this.byDm.get(channelId);
    return id ? this.users.get(id) : undefined;
  }

  byBotToken(token: string | undefined): UserRecord | undefined {
    if (!token?.startsWith(PC_BOT_PREFIX)) return undefined;
    const id = this.byBot.get(hashToken(token));
    return id ? this.users.get(id) : undefined;
  }

  byAppToken(token: string | undefined): UserRecord | undefined {
    if (!token?.startsWith(PC_APP_PREFIX)) return undefined;
    const id = this.byApp.get(hashToken(token));
    return id ? this.users.get(id) : undefined;
  }

  count(): number {
    return this.users.size;
  }

  /** 새로 연결. 같은 사용자의 이전 토큰은 버린다. 토큰 원문은 이때 한 번만 돌려준다 */
  pair(userId: string, dmChannelId: string, pcName: string, now = new Date()): { record: UserRecord; botToken: string; appToken: string } {
    if (!USER_ID_RE.test(userId)) throw new Error('사용자 ID 형식이 아님');
    if (!DM_ID_RE.test(dmChannelId)) throw new Error('DM id 형식이 아님');
    if (!PC_NAME_RE.test(pcName)) throw new Error('PC 이름 형식이 아님');
    const old = this.users.get(userId);
    if (old) this.unindex(old);
    // 같은 DM을 다른 사용자가 가질 수 없다 (DM은 사람마다 하나)
    const other = this.byChannel(dmChannelId);
    if (other) this.unindex(other);
    const botToken = newPcToken(PC_BOT_PREFIX);
    const appToken = newPcToken(PC_APP_PREFIX);
    const record: UserRecord = {
      userId,
      dmChannelId,
      pcName,
      botTokenHash: hashToken(botToken),
      appTokenHash: hashToken(appToken),
      pairedAt: now.toISOString(),
    };
    this.index(record);
    this.save();
    return { record, botToken, appToken };
  }

  unpair(userId: string): UserRecord | undefined {
    const rec = this.users.get(userId);
    if (!rec) return undefined;
    this.unindex(rec);
    this.save();
    return rec;
  }
}
