// 실행: npm start (= node --env-file=.env src/main.ts). systemd 유닛도 같은 명령.
import { ConfigError, loadConfig } from './config.ts';
import { consoleLogger } from './log.ts';
import { createRelay } from './server.ts';

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`[naru-relay] 설정 오류: ${err.message}`);
      process.exit(2);
    }
    throw err;
  }
  const relay = createRelay(config, { log: consoleLogger });
  const port = await relay.listen();
  consoleLogger({ kind: 'listen', host: '127.0.0.1', port });
  await relay.start();

  const shutdown = (signal: string) => {
    consoleLogger({ kind: 'stop', signal });
    void relay.stop().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err: unknown) => {
  console.error(`[naru-relay] 시작 실패: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
