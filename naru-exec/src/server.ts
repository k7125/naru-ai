// naru-exec HTTP 서버 실행 진입점
//   npm start   (= node --env-file=.env src/server.ts, naru-exec 폴더에서)
import { validateToken } from './auth.ts';
import { ConfigError, loadConfig } from './config.ts';
import { configPathFromEnv, portFromEnv } from './env.ts';
import { buildGitEnv } from './git.ts';
import { HOST, createServer, listen } from './http.ts';

async function main(): Promise<void> {
  const token = validateToken(process.env.NARU_EXEC_TOKEN);
  const port = portFromEnv();
  const gitEnv = buildGitEnv(process.env);
  const config = await loadConfig(configPathFromEnv(), { gitEnv });

  const server = createServer({ token, config, gitEnv });
  server.requestTimeout = config.timeouts.totalMs + 30_000;
  const addr = await listen(server, port);
  console.log(
    JSON.stringify({
      t: new Date().toISOString(),
      msg: 'naru-exec 시작',
      listen: `http://${HOST}:${addr.port}`,
      repos: [...config.repos.keys()],
    }),
  );

  const stop = () => server.close(() => process.exit(0));
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e: unknown) => {
  console.error(e instanceof ConfigError || e instanceof Error ? e.message : String(e));
  process.exit(1);
});
