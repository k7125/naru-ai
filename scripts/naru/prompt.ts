// 터미널 질문 (naru.ts install 이 쓴다). 시험에서는 IO 를 바꿔 끼운다.
//
// - ask: 한 줄 입력 (빈 입력이면 기본값)
// - secret: 화면에 안 보이게 입력 (토큰·비밀번호). 값은 돌려주기만 하고 출력·저장하지 않는다
// - choose: 번호로 고르기
// - pause: Enter 를 기다림 (브라우저에서 할 일을 끝낼 때까지)

import { createInterface } from 'node:readline/promises';

export interface IO {
  print(s: string): void;
  ask(q: string): Promise<string>;
  secret(q: string): Promise<string>;
}

export const terminalIO: IO = {
  print: (s) => console.log(s),
  async ask(q) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { return (await rl.question(q)).trim(); } finally { rl.close(); }
  },
  secret(q) {
    return new Promise((resolve, reject) => {
      const stdin = process.stdin;
      if (!stdin.isTTY) { reject(new Error('비밀값 입력은 터미널에서만 됩니다')); return; }
      process.stdout.write(q);
      let buf = '';
      stdin.setRawMode(true);
      stdin.resume();
      stdin.setEncoding('utf8');
      const done = (v: string | null) => {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        if (v === null) reject(new Error('입력을 그만둠 (Ctrl-C)'));
        else resolve(v.trim());
      };
      const onData = (chunk: string) => {
        for (const ch of chunk) {
          if (ch === '\r' || ch === '\n') return done(buf);
          if (ch === '\u0003') return done(null); // Ctrl-C
          if (ch === '\u007f' || ch === '\b') { if (buf.length) { buf = buf.slice(0, -1); process.stdout.write('\b \b'); } continue; }
          if (ch < ' ') continue;
          buf += ch;
          process.stdout.write('•');
        }
      };
      stdin.on('data', onData);
    });
  },
};

/** 한 줄 입력. check 가 문자열을 돌려주면 그 이유를 보여 주고 다시 묻는다 (3번까지) */
export async function askValue(io: IO, q: string, opts: { def?: string; check?: (v: string) => string | undefined; secret?: boolean } = {}): Promise<string> {
  for (let i = 0; i < 3; i++) {
    const shown = opts.def && !opts.secret ? `${q} [${opts.def}]: ` : `${q}: `;
    const raw = opts.secret ? await io.secret(shown) : await io.ask(shown);
    const v = raw === '' && opts.def !== undefined ? opts.def : raw;
    const bad = opts.check?.(v);
    if (!bad) return v;
    io.print(`  ⚠️ ${bad}`);
  }
  throw new Error(`${q}: 세 번 모두 형식이 맞지 않아 그만둡니다`);
}

/** 번호로 고르기. 기본값은 def 번째 (1부터) */
export async function choose<T extends string>(io: IO, q: string, items: { value: T; label: string }[], def = 1): Promise<T> {
  io.print(q);
  // 여러 줄 설명이면 기본값 표시는 첫 줄 끝에 ("기본" 템플릿과 헷갈리지 않게 'Enter = 이것')
  items.forEach((it, i) => {
    const [first, ...rest] = it.label.split('\n');
    io.print([`  ${i + 1}) ${first}${i + 1 === def ? '  ← Enter = 이것' : ''}`, ...rest].join('\n'));
  });
  const n = await askValue(io, '  번호', { def: String(def), check: (v) => (/^\d+$/.test(v) && +v >= 1 && +v <= items.length ? undefined : `1~${items.length} 중 하나`) });
  return items[Number(n) - 1]!.value;
}

export async function yesNo(io: IO, q: string, def = true): Promise<boolean> {
  const v = await askValue(io, `${q} (y/n)`, { def: def ? 'y' : 'n', check: (x) => (/^(y|n|yes|no|예|아니오)$/i.test(x) ? undefined : 'y 또는 n') });
  return /^(y|yes|예)$/i.test(v);
}

export async function pause(io: IO, q = '끝나면 Enter'): Promise<void> {
  await io.ask(`  ${q} `);
}

/**
 * 오래 걸리는 일 동안 한 줄짜리 진행 표시 (⠋ 나노클로 받는 중 (12초)). 터미널이 아니면(시험·로그 파일) 아무것도 안 그림.
 * 끝나면 그 줄을 지운다 — 결과 줄은 부르는 쪽이 찍는다
 */
export function startSpinner(label: string): () => void {
  if (!process.stdout.isTTY || process.env.NARU_NO_SPINNER) return () => {};
  const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
  const t0 = Date.now();
  let i = 0;
  const draw = () => {
    const sec = Math.floor((Date.now() - t0) / 1000);
    const time = sec >= 60 ? `${Math.floor(sec / 60)}분 ${sec % 60}초` : `${sec}초`;
    process.stdout.write(`\r  ${frames[i++ % frames.length]} ${label} (${time})\x1b[K`);
  };
  draw();
  const h = setInterval(draw, 120);
  return () => { clearInterval(h); process.stdout.write('\r\x1b[K'); };
}

export async function withSpinner<T>(label: string, fn: () => Promise<T>): Promise<T> {
  const stop = startSpinner(label);
  try { return await fn(); } finally { stop(); }
}
