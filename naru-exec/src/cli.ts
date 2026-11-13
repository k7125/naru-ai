// 로컬 테스트용 CLI. HTTP 서버와 같은 핸들러(runAction)를 호출한다. 토큰은 쓰지 않는다.
//   node src/cli.ts check-config
//   node src/cli.ts sync_repos [--repos a,b]
// 설정 파일: NARU_EXEC_REPOS_CONFIG 또는 --config <경로>
import path from 'node:path';
import { parseArgs } from 'node:util';
import { InputError, runAction } from './actions.ts';
import { loadConfig } from './config.ts';
import { configPathFromEnv } from './env.ts';
import { buildGitEnv } from './git.ts';

const USAGE = `사용법:
  node src/cli.ts check-config             설정 검증 후 등록된 레포 출력
  node src/cli.ts sync_repos [--repos a,b] 동기화 (생략하면 default 레포)
옵션:
  --config <경로>  설정 파일 (기본: NARU_EXEC_REPOS_CONFIG)`;

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repos: { type: 'string' },
      config: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (values.help || !command || positionals.length > 1) {
    console.error(USAGE);
    return values.help ? 0 : 2;
  }

  const gitEnv = buildGitEnv(process.env);
  const configPath = values.config ? path.resolve(values.config) : configPathFromEnv();
  const config = await loadConfig(configPath, { gitEnv });

  if (command === 'check-config') {
    const repos = [...config.repos.values()].map((r) => ({
      name: r.name,
      dir: r.dir,
      updateLocal: r.updateLocal,
      default: r.default,
    }));
    console.log(JSON.stringify({ ok: true, repos }, null, 2));
    return 0;
  }
  if (command !== 'sync_repos') {
    console.error(`알 수 없는 동작: ${command}\n\n${USAGE}`);
    return 2;
  }
  const input = values.repos === undefined ? {} : { repos: values.repos.split(',').map((s) => s.trim()).filter(Boolean) };
  try {
    const result = await runAction('sync_repos', input, { config, gitEnv });
    console.log(JSON.stringify(result, null, 2));
    return 0;
  } catch (e) {
    if (e instanceof InputError) {
      console.error(JSON.stringify({ error: { code: e.code, message: e.message, ...e.details } }, null, 2));
      return 2;
    }
    throw e;
  }
}

main().then(
  (code) => process.exit(code),
  (e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(1);
  },
);
