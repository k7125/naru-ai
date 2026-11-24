// Slack에서 온 봉투 → 주인 PC 찾기 → 넘기기. 등록 명령(`연결`, `연결 해제`)과 안내 문구도 여기서.
import type { FileProxy } from './files.ts';
import type { Logger } from './log.ts';
import { NoticeThrottle, type Pairing } from './pairing.ts';
import type { PcHub } from './pc-hub.ts';
import type { SlackApi } from './slack-api.ts';
import type { Envelope } from './slack-socket.ts';
import type { Store, UserRecord } from './store.ts';
import { PC_NAME_RE } from './store.ts';

export const NOTICE_INTERVAL_MS = 60 * 60 * 1000;

/** 사람이 쓴 메시지로 보는 subtype (없음 포함) */
const HUMAN_SUBTYPES = new Set([undefined, 'file_share', 'thread_broadcast']);

export const TEXT = {
  install: (installUrl?: string) =>
    '안녕하세요, 나루 공용 봇이에요. 아직 이 Slack 계정에 연결된 PC 나루가 없어요.\n' +
    '• 나루를 설치한 PC가 있으면 여기에 `연결`이라고 보내 주세요. 연결 코드를 드려요.\n' +
    (installUrl ? `• 설치 방법: ${installUrl}` : '• 설치 방법은 담당자에게 문의해 주세요.'),
  offline: (pcName: string) =>
    `연결된 PC(\`${pcName}\`)가 꺼져 있거나 연결이 끊겨 있어요. PC를 켠 뒤 다시 보내 주세요. 보낸 메시지는 저장하지 않아요.`,
  code: (code: string) =>
    `연결 코드: \`${code}\` (10분 동안 한 번만 쓸 수 있어요)\n` +
    `나루를 설치한 PC의 터미널에서:\n\`\`\`node scripts/naru.ts relay pair ${code}\`\`\`\n` +
    '이미 연결된 PC가 있으면 새 PC로 바뀌어요.',
  paired: (pcName: string) => `PC \`${pcName}\`와 연결됐어요. 이제 이 DM에 말하면 그 PC의 나루가 대답해요.`,
  unpaired: '연결을 해제했어요. 다시 연결하려면 `연결`이라고 보내 주세요.',
  notPaired: '연결된 PC가 없어요. 연결하려면 `연결`이라고 보내 주세요.',
};

export function commandOf(text: unknown): 'pair' | 'unpair' | undefined {
  if (typeof text !== 'string') return undefined;
  const t = text.trim().replace(/\s+/g, ' ');
  if (t === '연결') return 'pair';
  if (t === '연결 해제' || t === '연결해제') return 'unpair';
  return undefined;
}

export interface RouterDeps {
  store: Store;
  pairing: Pairing;
  hub: PcHub;
  files: FileProxy;
  api: SlackApi;
  log: Logger;
  teamId: () => string | undefined;
  installUrl?: string;
  now?: () => number;
}

type Obj = Record<string, unknown>;

function obj(v: unknown): Obj | undefined {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Obj) : undefined;
}

function s(v: unknown): string | undefined {
  return typeof v === 'string' ? v : undefined;
}

export class Router {
  private readonly d: RouterDeps;
  private readonly installThrottle: NoticeThrottle;
  private readonly offlineThrottle: NoticeThrottle;

  constructor(deps: RouterDeps) {
    this.d = deps;
    this.installThrottle = new NoticeThrottle(NOTICE_INTERVAL_MS, deps.now);
    this.offlineThrottle = new NoticeThrottle(NOTICE_INTERVAL_MS, deps.now);
    deps.hub.onChange = (userId, connected) => {
      if (connected) this.offlineThrottle.reset(userId);
    };
  }

  async route(env: Envelope): Promise<void> {
    const payload = obj(env.payload) ?? {};
    if (env.type !== 'events_api' && env.type !== 'interactive') {
      this.d.log({ kind: 'route', type: env.type, result: 'dropped_type' });
      return;
    }
    const team = s(payload.team_id) ?? s(obj(payload.team)?.id);
    const want = this.d.teamId();
    if (!team || (want && team !== want)) {
      this.d.log({ kind: 'route', type: env.type, result: 'dropped_team' });
      return;
    }
    if (env.type === 'interactive') return this.routeInteractive(env, payload);
    return this.routeEvent(env, payload);
  }

  private async routeEvent(env: Envelope, payload: Obj): Promise<void> {
    const ev = obj(payload.event) ?? {};
    const evType = s(ev.type);
    if (evType === 'message') {
      const channel = s(ev.channel);
      if (!channel?.startsWith('D')) {
        this.d.log({ kind: 'route', event: 'message', result: 'dropped_not_dm' });
        return;
      }
      const sender = s(ev.user);
      const human = sender !== undefined && !ev.bot_id && HUMAN_SUBTYPES.has(s(ev.subtype));
      const owner = this.d.store.byChannel(channel);
      if (human) {
        const cmd = !ev.thread_ts ? commandOf(ev.text) : undefined;
        if (cmd === 'pair') return this.issueCode(sender, channel);
        if (cmd === 'unpair') return this.unpairFromDm(sender, channel);
        if (!owner) {
          if (this.installThrottle.allow(sender)) await this.d.api.postMessage(channel, TEXT.install(this.d.installUrl));
          this.d.log({ kind: 'route', event: 'message', user: sender, result: 'not_paired' });
          return;
        }
        if (owner.userId !== sender) {
          this.d.log({ kind: 'route', event: 'message', user: sender, result: 'dropped_not_owner' });
          return;
        }
        return this.forward(owner, env, true);
      }
      // 봇 메시지(공용 봇 자신의 글 등)는 주인이 있을 때만 그대로 넘긴다
      if (!owner) return;
      return this.forward(owner, env, false);
    }
    // 그 밖의 이벤트(app_home_opened, assistant_thread_* 등): 주인이 연결돼 있을 때만 조용히 넘김
    const thread = obj(ev.assistant_thread);
    const channel = s(ev.channel) ?? s(thread?.channel_id);
    const userId = s(ev.user) ?? s(thread?.user_id);
    const owner = channel ? this.d.store.byChannel(channel) : userId ? this.d.store.get(userId) : undefined;
    if (!owner || (channel !== undefined && channel !== owner.dmChannelId)) {
      this.d.log({ kind: 'route', event: evType, result: 'dropped_no_owner' });
      return;
    }
    return this.forward(owner, env, false);
  }

  private async routeInteractive(env: Envelope, payload: Obj): Promise<void> {
    const userId = s(obj(payload.user)?.id);
    const owner = userId ? this.d.store.get(userId) : undefined;
    const channel = s(obj(payload.channel)?.id) ?? s(obj(payload.container)?.channel_id);
    if (!owner || (channel !== undefined && channel !== owner.dmChannelId)) {
      this.d.log({ kind: 'route', type: 'interactive', user: userId, result: 'dropped_no_owner' });
      return;
    }
    return this.forward(owner, env, true);
  }

  /** PC에 넘길 봉투: response_url 지우기, 파일 주소 바꾸기, 응답 payload 받지 않음 */
  toPc(env: Envelope, owner: UserRecord): Envelope {
    const payload = { ...(obj(env.payload) ?? {}) };
    delete payload.response_url;
    delete payload.response_urls;
    return {
      envelope_id: env.envelope_id,
      type: env.type,
      payload: this.d.files.rewriteDownloads(payload, owner.userId),
      accepts_response_payload: false,
      ...(env.retry_attempt !== undefined ? { retry_attempt: env.retry_attempt, retry_reason: env.retry_reason } : {}),
    };
  }

  private async forward(owner: UserRecord, env: Envelope, notifyIfOffline: boolean): Promise<void> {
    const sent = this.d.hub.send(owner.userId, this.toPc(env, owner));
    if (sent) {
      this.d.log({ kind: 'route', type: env.type, user: owner.userId, result: 'forwarded' });
      return;
    }
    this.d.log({ kind: 'route', type: env.type, user: owner.userId, result: 'offline' });
    if (notifyIfOffline && this.offlineThrottle.allow(owner.userId)) {
      await this.d.api.postMessage(owner.dmChannelId, TEXT.offline(owner.pcName));
    }
  }

  private async issueCode(userId: string, channel: string): Promise<void> {
    const code = this.d.pairing.issue(userId, channel);
    await this.d.api.postMessage(channel, TEXT.code(code));
    this.d.log({ kind: 'pair', user: userId, result: 'code_issued' });
  }

  private async unpairFromDm(userId: string, channel: string): Promise<void> {
    this.d.pairing.cancel(userId);
    const owner = this.d.store.get(userId);
    if (!owner) {
      await this.d.api.postMessage(channel, TEXT.notPaired);
      return;
    }
    this.unpair(userId);
    await this.d.api.postMessage(owner.dmChannelId, TEXT.unpaired);
  }

  /** 토큰 폐기 + 연결 끊기 + 파일 주소 지우기 */
  unpair(userId: string): boolean {
    const rec = this.d.store.unpair(userId);
    if (!rec) return false;
    this.d.hub.disconnect(userId, 'unpaired');
    this.d.files.forget(userId);
    this.d.log({ kind: 'pair', user: userId, result: 'unpaired' });
    return true;
  }

  /** POST /pair: 코드가 맞으면 새 토큰 발급 (이전 PC는 끊김) */
  async completePair(code: string, pcName: string): Promise<{ userId: string; dmChannelId: string; botToken: string; appToken: string } | 'bad_code' | 'bad_name'> {
    if (!PC_NAME_RE.test(pcName)) return 'bad_name';
    const p = this.d.pairing.consume(code);
    if (!p) return 'bad_code';
    if (this.d.store.get(p.userId)) this.d.hub.disconnect(p.userId, 'replaced');
    this.d.files.forget(p.userId);
    const { botToken, appToken } = this.d.store.pair(p.userId, p.dmChannelId, pcName);
    this.d.log({ kind: 'pair', user: p.userId, result: 'paired' });
    await this.d.api.postMessage(p.dmChannelId, TEXT.paired(pcName));
    return { userId: p.userId, dmChannelId: p.dmChannelId, botToken, appToken };
  }
}
