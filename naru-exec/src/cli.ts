// 로컬 테스트용 CLI. HTTP 서버와 같은 핸들러(runAction)를 호출한다. 토큰은 쓰지 않는다.
//   node src/cli.ts check-config
//   node src/cli.ts sync_repos [--repos a,b]
//   node src/cli.ts notify_conflict --file <겹침 JSON>
// 설정 파일: NARU_EXEC_REPOS_CONFIG 또는 --config <경로>, 알림 설정: NARU_EXEC_NOTIFY_CONFIG
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { InputError, runAction } from './actions.ts';
import { loadConfig } from './config.ts';
import { configPathFromEnv, notifyConfigPathFromEnv } from './env.ts';
import { buildGitEnv } from './git.ts';
import { NotifyError, buildNclEnv, defaultRouteFile, loadNotifyConfig } from './notify.ts';

const USAGE = `사용법:
  node src/cli.ts check-config             설정 검증 후 등록된 레포 출력
  node src/cli.ts sync_repos [--repos a,b] 동기화 (생략하면 default 레포)
  node src/cli.ts notify_conflict --file <겹침 JSON> | --sample
                                           나루 DM에 충돌 알림을 넣는다 (n8n 없이 확인용)
                                           --sample: 다음 평일 14:00 가짜 겹침 (캘린더에 없는 id라 옮겨지지 않음)
옵션:
  --config <경로>  설정 파일 (기본: NARU_EXEC_REPOS_CONFIG)
  --file <경로>    notify_conflict 입력 (watch-conflicts의 겹침 한 줄 모양)`;

/** 다음 평일(한국 시간) 14:00에 [나루] 일정과 회의가 겹치는 가짜 겹침. id가 캘린더에 없어 옮겨지지 않는다 */
function sampleConflict(now = Date.now()): Record<string, unknown> {
  const KST = 9 * 3600_000;
  let day = new Date(now + KST + 24 * 3600_000);
  while (day.getUTCDay() === 0 || day.getUTCDay() === 6) day = new Date(day.getTime() + 24 * 3600_000);
  const d = day.toISOString().slice(0, 10);
  return {
    date: d,
    changed: { id: 'naruSampleMeeting', title: '(시험) 결제 재시도 정책 논의', start: `${d}T14:00`, end: `${d}T14:30`, naru: false },
    other: { id: 'naruSampleReview', title: '[나루] (시험) PR 리뷰', start: `${d}T14:00`, end: `${d}T15:00`, naru: true },
    overlap: { start: `${d}T14:00`, end: `${d}T14:30`, minutes: 30 },
    movable: 'other',
  };
}

// notify_conflict는 레포 설정을 쓰지 않는다
const EMPTY_CONFIG = { root: '', timeouts: { fetchMs: 0, localMs: 0, totalMs: 0 }, repos: new Map() };

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      repos: { type: 'string' },
      config: { type: 'string' },
      file: { type: 'string' },
      sample: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const command = positionals[0];
  if (values.help || !command || positionals.length > 1) {
    console.error(USAGE);
    return values.help ? 0 : 2;
  }

  if (command === 'notify_conflict') {
    const notifyPath = notifyConfigPathFromEnv();
    if (!notifyPath) {
      console.error('NARU_EXEC_NOTIFY_CONFIG가 없음 (예: ../config/naru-notify.json)');
      return 2;
    }
    if (!values.file === !values.sample) {
      console.error(`--file 과 --sample 중 하나가 필요합니다\n\n${USAGE}`);
      return 2;
    }
    const notify = await loadNotifyConfig(notifyPath);
    const input: unknown = values.file ? JSON.parse(await readFile(path.resolve(values.file), 'utf8')) : sampleConflict();
    try {
      const result = await runAction('notify_conflict', input, { config: EMPTY_CONFIG, gitEnv: {}, notify, nclEnv: buildNclEnv(process.env), routeFile: defaultRouteFile() });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    } catch (e) {
      if (e instanceof InputError || e instanceof NotifyError) {
        console.error(JSON.stringify({ error: { code: e.code, message: e.message } }, null, 2));
        return 2;
      }
      throw e;
    }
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
      commitSubjects: r.commitSubjects,
      localFiles: r.localFiles,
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
