// naru-exec HTTP 서버 실행 진입점
//   npm start   (= node --env-file=.env src/server.ts, naru-exec 폴더에서)
import { validateToken } from './auth.ts';
import { ConfigError, loadConfig } from './config.ts';
import { configPathFromEnv, notifyConfigPathFromEnv, portFromEnv } from './env.ts';
import { buildGitEnv } from './git.ts';
import { HOST, createServer, listen } from './http.ts';
import { buildNclEnv, defaultRouteFile, loadNotifyConfig } from './notify.ts';

async function main(): Promise<void> {
  const token = validateToken(process.env.NARU_EXEC_TOKEN);
  const port = portFromEnv();
  const gitEnv = buildGitEnv(process.env);
  const config = await loadConfig(configPathFromEnv(), { gitEnv });
  const notifyPath = notifyConfigPathFromEnv();
  const notify = notifyPath ? await loadNotifyConfig(notifyPath) : undefined;

  const server = createServer({ token, config, gitEnv, notify, nclEnv: buildNclEnv(process.env), routeFile: defaultRouteFile() });
  server.requestTimeout = config.timeouts.totalMs + 30_000;
  const addr = await listen(server, port);
  console.log(
    JSON.stringify({
      t: new Date().toISOString(),
      msg: 'naru-exec 시작',
      listen: `http://${HOST}:${addr.port}`,
      repos: [...config.repos.keys()],
      notify_conflict: notify ? 'on' : 'off (NARU_EXEC_NOTIFY_CONFIG 없음)',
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
