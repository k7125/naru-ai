// naru.ts — 내 맥의 나루 관리 명령 (로드맵 2단계, docs/maintenance.md). Node 22가 .ts를 바로 실행, 의존성 없음
//
// 사용 (저장소 어디서나):
//   node scripts/naru.ts service <install [--dry-run] | status | restart | uninstall> [--port N]
//       naru-exec 를 LaunchAgent(com.naru-ai.naru-exec)로 등록·관리 (R2-1). Linux·WSL2 는 systemd 사용자 유닛 naru-ai-naru-exec.service (S-4)
//   node scripts/naru.ts doctor [--mcp]          읽기만 하는 점검 (R2-2)
//   node scripts/naru.ts mark google-relogin [--at YYYY-MM-DD]  n8n 구글 자격 증명 다시 로그인한 날 기록 (doctor가 7일 만료 경고)
//
//   node scripts/naru.ts snapshot [이름] [--no-n8n-data] | snapshot list
//       ~/naru-backups/<시각>[-이름]/ 에 저장소·나노클로·이미지·n8n·나루 그룹 상태를 남긴다 (R2-3)
//
//   node scripts/naru.ts rollback <스냅샷 id | latest> [--only repo,provider,workflows,group,image,n8n-data,nanoclaw] [--dry-run] [--yes]
//       스냅샷에서 고른 것만 되돌림. 먼저 지금 상태를 *-before-rollback 스냅샷으로 남기고, 끝나면 doctor (R2-4)
//   node scripts/naru.ts update [--dry-run] [--yes]
//       origin/main 을 앞으로만(ff) 받아 바뀐 종류별로 적용. 먼저 *-before-update 스냅샷, 끝나면 doctor --mcp (R2-5)
//   node scripts/naru.ts preflight               설치 전 점검: OS·도구·바깥 주소 (2-B S-1)
//   node scripts/naru.ts profile [show] | set <키> <값> | unset <키>   이 PC에서만 다른 값 ~/.naru/profile.json (2-B S-1)
//   node scripts/naru.ts setup [--yes] | setup status | setup done <단계>   새 PC 설치를 단계별로 확인·진행 (2-B S-2, macOS)
//   node scripts/naru.ts model show | model use claude|gemini [--model google/<id>] [--yes] [--no-snapshot]   나루 모델 바꾸기 (2-B S-2)
//   node scripts/naru.ts install repos            동기화 레포만 다시 고르기 (11/28)
//   node scripts/naru.ts install                  동료 설치: 질문에 답하면 setup 단계를 이 터미널에서 끝까지 (11/27, docs/install-colleague.md)
//   node scripts/naru.ts uninstall [--yes] [--all] [--keep-profile]   설치 시험한 PC에서 지우기 (--yes 없으면 목록만, 집 맥은 거부)
//   node scripts/naru.ts wake status | wake install [--lead 분] [--dry-run] [--force] | wake remove [--dry-run] [--force]
//       아침 브리핑 N분 전(기본 5분) 맥 깨우기 예약(sudo pmset repeat) + 깨어난 뒤 붙잡기 LaunchAgent (결선 준비 12/10, macOS)
//   node scripts/naru.ts build-ca [--dry-run]
//       나노클로 이미지 빌드에 회사 루트 인증서 자리(패치)·인증서 넣기 — 회사 유선랜(HTTPS 검사)에서도 이미지 빌드 (12/14)
//   node scripts/naru.ts relay pair <코드> [--url https://…] [--name <PC>] | relay status | relay notify [personal|shared] | relay audit | relay test-pc <코드> | relay unpair   공용 봇 중계 서버 연결 (로드맵 3단계 R3-2·R3-5)
// 원칙: .env 는 열지 않는다. 비밀값을 출력하지 않는다. 시연 동작(지시문·워크플로·naru-exec 코드)은 바꾸지 않는다.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { doctorMain, markMain } from './naru/doctor.ts';
import { rollbackMain } from './naru/rollback.ts';
import { preflightMain } from './naru/preflight.ts';
import { profileMain, readProfileSync } from './naru/profile.ts';
import { modelMain } from './naru/model.ts';
import { setupMain } from './naru/setup.ts';
import { installMain } from './naru/install.ts';
import { uninstallMain } from './naru/uninstall.ts';
import { relayMain } from './naru/relay.ts';
import { snapshotMain } from './naru/snapshot.ts';
import { updateMain } from './naru/update.ts';
import { wakeMain } from './naru/wake.ts';
import { buildCaMain } from './naru/build-ca.ts';
import { UsageError, serviceMain } from './naru/service.ts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const USAGE = `사용법:
  node scripts/naru.ts service <install [--dry-run] | status | restart | uninstall> [--port N]
  node scripts/naru.ts doctor [--mcp]
  node scripts/naru.ts mark google-relogin [--at YYYY-MM-DD]
  node scripts/naru.ts snapshot [이름] [--no-n8n-data] | snapshot list
  node scripts/naru.ts rollback <스냅샷 id | latest> [--only 부분,…] [--dry-run] [--yes]
  node scripts/naru.ts update [--dry-run] [--yes]
  node scripts/naru.ts preflight
  node scripts/naru.ts profile [show] | set <키> <값> | unset <키>
  node scripts/naru.ts setup [--yes] | setup status | setup done <단계>
  node scripts/naru.ts model show | model use claude|gemini [--model google/<id>] [--yes] [--no-snapshot]
  node scripts/naru.ts install
  node scripts/naru.ts uninstall [--yes] [--all] [--keep-profile]
  node scripts/naru.ts relay pair <코드> [--url https://…] [--name <PC>] | relay status | relay notify [personal|shared] [--dry-run] [--yes] | relay audit | relay test-pc <코드> [--name …] | relay unpair
  node scripts/naru.ts wake status | wake install [--lead 분] [--dry-run] [--force] | wake remove [--dry-run] [--force]
  node scripts/naru.ts build-ca [--dry-run]`;

export async function main(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case 'service': return serviceMain(REPO_ROOT, rest);
    case 'doctor': return doctorMain(REPO_ROOT, rest);
    case 'mark': return markMain(rest);
    case 'snapshot': return snapshotMain(REPO_ROOT, rest);
    case 'rollback': return rollbackMain(REPO_ROOT, rest);
    case 'update': return updateMain(REPO_ROOT, rest);
    case 'preflight': return preflightMain(REPO_ROOT, rest);
    case 'profile': return profileMain(REPO_ROOT, rest);
    case 'setup': return setupMain(REPO_ROOT, rest);
    case 'model': return modelMain(REPO_ROOT, rest);
    case 'install': return installMain(REPO_ROOT, rest);
    case 'uninstall': return uninstallMain(REPO_ROOT, rest);
    case 'relay': return relayMain(REPO_ROOT, rest);
    case 'wake': return wakeMain(REPO_ROOT, rest);
    case 'build-ca': return buildCaMain(REPO_ROOT, rest);
    default: throw new UsageError(USAGE);
  }
}

/**
 * 회사 HTTPS 검사 망 PC(profile caCert): 이 명령을 회사 인증서를 넣은 새 프로세스로 다시 실행할 pem 경로.
 * Node 는 NODE_EXTRA_CA_CERTS 를 시작할 때만 읽고, 로그인 LaunchAgent(launchctl setenv)는 그 뒤에 연
 * 앱에만 들어가서 setup 전에 열어 둔 터미널의 doctor·relay 가 중계 서버를 SELF_SIGNED_CERT_IN_CHAIN 으로
 * 못 보던 문제(12/2). install 은 스스로 같은 일을 한다. 인증서 시험(setup)은 env -u 로 따로 뺀다.
 */
export function caReexecPem(argv: string[], env: NodeJS.ProcessEnv = process.env, caCert = readProfileSync().caCert, exists = existsSync): string | undefined {
  if (argv[0] === 'install' || env.NODE_EXTRA_CA_CERTS || env.NARU_CA_REEXEC || !caCert) return undefined;
  const pem = caCert === '~' || caCert.startsWith('~/') ? path.join(os.homedir(), caCert.slice(1)) : caCert;
  return exists(pem) ? pem : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let pem: string | undefined;
  try { pem = caReexecPem(process.argv.slice(2)); } catch { pem = undefined; }
  if (pem) {
    const r = spawnSync(process.execPath, process.argv.slice(1), { stdio: 'inherit', env: { ...process.env, NODE_EXTRA_CA_CERTS: pem, NARU_CA_REEXEC: '1' } });
    process.exit(r.status ?? 1);
  }
  main(process.argv.slice(2)).then(
    () => process.exit(process.exitCode ?? 0),
    (e) => {
      console.error(e instanceof UsageError ? `오류: ${e.message}` : e);
      process.exit(e instanceof UsageError ? 1 : 2);
    },
  );
}
