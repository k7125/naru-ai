# 내 맥 관리: 상시 서비스·점검·스냅샷·되돌리기·업데이트 (로드맵 2단계)

지금 맥에 깔린 나루를 **명령 몇 개로 점검하고, 바꾸기 전 상태를 남기고, 문제가 생기면 되돌리고, 저장소의 새 버전을 안전하게 적용**할 수 있게 한다. 새 PC 설치(`setup`)와 Windows는 이 단계 다음이다.

- 결정: 범위는 내 맥 관리부터, 기간 11/23~11/30, 12/1부터 미뤄 둔 11/28~30 작업(연속 테스트·대본·영상)으로 돌아간다 (11/22)
- 계획 표: docs/naru-ai-plan.md "로드맵 2단계"
- 결정 이유: docs/naru-ai-decisions.md 9장 "배포"

## 원칙

- **시연 동작은 바꾸지 않는다.** 나루 지시문, n8n 워크플로, naru-exec 코드는 건드리지 않는다. 이 단계에서 만드는 것은 그 바깥의 관리 명령이다.
- **비밀값을 읽거나 출력하지 않는다.** `.env`(루트, `naru-exec/.env`, `~/nanoclaw/.env`)는 열지 않는다. 필요하면 "서비스가 뜨는가"로 간접 확인한다.
- **제품과 내 데이터를 나눈다.** 업데이트는 제품만 바꾸고, 내 데이터는 스냅샷·되돌리기 대상이다.
- **되돌릴 수 있는 것만 자동으로 한다.** 지우기·덮어쓰기 전에는 스냅샷을 먼저 만든다.
- 명령은 `node scripts/naru.ts <명령>` 하나로 모은다. 의존성 없이 Node 22가 `.ts`를 바로 실행한다 (briefing.ts와 같은 방식).

## 무엇이 어디 있나

| 구성 요소 | 위치 | 실행 방식 (지금) | 제품 / 내 데이터 |
|---|---|---|---|
| naru-ai 저장소 | `~/naru-ai` | — | 제품 (지시문, 워크플로 JSON, naru-exec, 설정 파일, 스크립트) |
| 비밀값 | `~/naru-ai/.env`, `~/naru-ai/naru-exec/.env`, `~/nanoclaw/.env`, OneCLI 볼트 | — | 내 데이터 (스냅샷에도 넣지 않음, 비밀번호 관리자에 따로 백업) |
| n8n | docker 컨테이너 `naru-n8n`, 볼륨 `n8n_data` | `docker compose up -d`, `restart: unless-stopped` | 워크플로는 제품, 자격 증명·데이터 테이블(naru_conflicts)은 내 데이터 |
| naru-exec | `~/naru-ai/naru-exec` | **터미널에서 `npm start` (직접)** → R2-1에서 LaunchAgent로 | 제품 |
| 나노클로 | `~/nanoclaw` | LaunchAgent `com.nanoclaw-v2-ad32e9f1` | upstream 그대로 (버전 고정 대상) |
| 나루 그룹 폴더 | `~/nanoclaw/groups/naru` | — | 지시문 복사본은 제품(briefing.ts sync), `memory/`·`meetings/`·`instructions.prepend.md` 표시 구간 밖은 내 데이터 |
| 그룹 설정·예약 작업 | 나노클로 DB (`ncl groups config`, `ncl tasks`) | — | 내 데이터 |
| 에이전트 이미지 | docker `nanoclaw-agent-v2-ad32e9f1:latest` (+ `before-opencode` 백업) | 나노클로가 빌드 | 제품 (버전 고정 대상) |
| 시연용 레포 | `~/naru-demo-repos` | — | 내 데이터 (시연 데이터) |

## 명령 (계획)

| 명령 | 하는 일 | 언제 |
|---|---|---|
| `service install\|status\|restart\|uninstall` | naru-exec를 LaunchAgent(`com.naru-ai.naru-exec`)로 등록·관리. 로그인하면 자동 시작, 죽으면 다시 시작 | R2-1 |
| `doctor` | 읽기만 하는 점검. 버전 고정 목록(`config/versions.json`)과 실제 버전 대조, 서비스 3개 상태, n8n MCP 도구 목록, 나루 그룹 provider = claude, 예약 작업, 지시문 동기화 여부, 구글 자격 증명 재로그인 경과일 | R2-2 |
| `snapshot [이름]` | `~/naru-backups/<시각>-<이름>/`(저장소 밖, 권한 700)에 남김: 저장소 커밋·태그, 나노클로 태그, 이미지 백업 태그, n8n 워크플로 내보내기, n8n 볼륨 백업, 나루 그룹 폴더, 그룹 설정, 예약 작업 목록 | R2-3 |
| `rollback <스냅샷> [--only …]` | 스냅샷에서 고른 것만 되돌림 → 끝나면 doctor | R2-4 |
| `update` | 자동 snapshot → `git pull --ff-only` → 바뀐 파일 종류별로 적용(아래 표) → doctor. 실패하면 rollback 명령을 알려 줌 | R2-5 |

**update가 바뀐 파일에 따라 하는 일**

| 바뀐 곳 | 적용 |
|---|---|
| `naru/`, `config/briefing.json` | `briefing.ts sync` → `ncl groups restart` |
| `config/briefing-sources.json` | `docker compose restart n8n` |
| `docker-compose.yml` (이미지 버전) | `docker compose pull && docker compose up -d` |
| `naru-exec/` | `service restart` |
| `n8n/workflows/*.json` | n8n CLI로 가져오기·게시 (R2-3에서 n8n 2.47 CLI의 export·import·게시 방법을 먼저 확인. 안 되면 바뀐 파일 목록만 보여 주고 사람이 가져옴) |
| `config/repos.demo.json`, `config/naru-notify.json` | `service restart` (naru-exec가 시작할 때 읽음) |
| `docs/`, `scripts/*.test.ts` 등 | 아무것도 안 함 |

## R2-1: naru-exec 상시 서비스

지금은 터미널에서 `npm start`로 띄워 두고 있어서, 터미널을 닫거나 맥을 재시작하면 소스 동기화·충돌 알림이 멈춘다. LaunchAgent로 등록해 로그인하면 자동으로 뜨고, 죽으면 다시 뜨게 한다.

> Linux·WSL2(11/30, S-4)에서는 같은 명령이 systemd 사용자 유닛 `~/.config/systemd/user/naru-ai-naru-exec.service`를 만든다 (`systemctl --user`, 같은 실행 명령·재시작 30초, 로그 `~/.local/state/naru-ai/`, linger 켬). 맥은 아래 그대로 — docs/setup.md "Windows (WSL2)"

**만드는 plist** (`~/Library/LaunchAgents/com.naru-ai.naru-exec.plist`, `service install`이 만든다)

- 실행: `<node 절대 경로> --env-file=<저장소>/naru-exec/.env <저장소>/naru-exec/src/server.ts` (= `npm start`와 같다. npm을 거치지 않아 종료 신호가 바로 간다)
  - node 경로는 install을 실행한 node(`process.execPath`, nvm이면 `~/.nvm/versions/node/v22.x/bin/node`)로 고정한다. Node를 올리면 `service install`을 다시 한다 (doctor가 알려 줄 예정)
- `PATH`: node 폴더 + `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` (launchd 기본 PATH에는 node가 없다. notify_conflict가 부르는 ncl이 node를 찾는다)
- `RunAtLoad`, `KeepAlive`(죽으면 다시 시작), `ThrottleInterval` 30초 (설정 오류로 바로 죽을 때 계속 재시작하지 않게)
- 로그: `~/Library/Logs/naru-ai/naru-exec.log`(표준 출력, 한 줄 JSON), `naru-exec.err.log`(오류). naru-exec는 토큰·URL·일정 제목을 로그에 남기지 않는다
- 비밀값은 plist에 넣지 않는다. 토큰은 지금처럼 `naru-exec/.env`에서 읽는다

**확인 방법 (`service status`)**: launchd 상태(state, pid, 마지막 종료 코드)와, 토큰 없이 `POST /actions/sync_repos`를 보내 **401**이 오는지(= 떠서 인증을 확인하고 있음)를 본다. 토큰을 읽지 않으므로 비밀값을 건드리지 않는다.

**install 전에 확인하는 것**

- `naru-exec/.env`가 있는지 (내용은 읽지 않음)
- 포트(기본 8790)에 이미 무언가 떠 있으면(= 터미널의 `npm start`) 멈추고 "먼저 Ctrl+C로 끄라"고 알린다. `NARU_EXEC_PORT`를 바꿔 썼으면 `--port`로 알려 준다
- node 버전이 22.18 이상인지

### 맥에서 적용 (R2-1)

결과는 아래 "결과 기록"에 남긴다.

1. 준비
   ```bash
   cd ~/naru-ai && git pull
   node --version                                  # v22.18 이상
   node scripts/naru.ts service status
   #   → launchd: 등록 안 됨
   #   → 응답: 401 (터미널의 npm start가 떠 있음)  또는  연결 안 됨
   ```
2. 터미널에서 돌던 `npm start`가 있으면 그 창에서 **Ctrl+C**로 끈다
3. 등록
   ```bash
   node scripts/naru.ts service install --dry-run   # 만들 plist를 화면에만 보여 줌 (경로 확인)
   node scripts/naru.ts service install --dry-run | sed 1,2d > /tmp/naru-exec.plist && plutil -lint /tmp/naru-exec.plist
   #   → /tmp/naru-exec.plist: OK
   node scripts/naru.ts service install
   #   → plist 작성: ~/Library/LaunchAgents/com.naru-ai.naru-exec.plist
   #   → launchctl bootstrap … 완료
   #   → 응답: 401 (정상)
   ```
4. 상태와 로그
   ```bash
   node scripts/naru.ts service status
   #   → launchd: running (pid …)
   #   → 응답: 401 (정상)
   tail -n 3 ~/Library/Logs/naru-ai/naru-exec.log      # "naru-exec 시작" 줄, notify_conflict: on
   ```
5. 기능 확인
   - Slack DM "레포 동기화해줘" → sync_repos 결과로 답 (auth_failed·network_unreachable 없이)
   - `cd ~/naru-ai/naru-exec && npm run notify -- --sample` → 나루 DM에 가짜 충돌 버튼 카드 → [그대로 둬]
     (CLI는 서버를 거치지 않으므로, 서버 경로 확인은 아래)
   - 나루 데모 캘린더에 겹치는 회의를 하나 만들어 1분 안에 버튼 카드가 오는지 (docs/conflict-watch.md 확인 절차 1번) → [그대로 둬] → 만든 회의 지우기
6. 죽어도 다시 뜨는지
   ```bash
   kill $(launchctl print gui/$(id -u)/com.naru-ai.naru-exec | awk '/pid =/{print $3}')
   sleep 35
   node scripts/naru.ts service status            # 새 pid로 running
   ```
7. 재부팅(또는 로그아웃·로그인) 뒤 `service status`가 running인지 — 할 수 있을 때

**되돌리기**: `node scripts/naru.ts service uninstall` → 예전처럼 터미널에서 `npm start`.

## R2-2: doctor (읽기만 하는 점검)

`node scripts/naru.ts doctor [--mcp] [--all]` — 아무것도 바꾸지 않는다. ❌가 하나라도 있으면 종료 코드 1.

**짧게 보기 (12/14)**: 기본은 ✅ 줄을 숨기고 첫 줄에 `✅ 정상 N개 · ℹ️ 참고 M개` 개수만, 그 아래 ⚠️·❌·ℹ️ 줄만 해결 명령과 함께 보여 준다. 늘 나오는 참고 줄(그 밖의 루틴 개수, MCP 건너뜀, 공용 봇 안 씀)도 숨긴다. 모두 정상이면 `✅ 모두 정상 (N개)` 한 줄. **특정 줄이 ✅인지 볼 때는 `--all`** (예전처럼 모든 줄). update·rollback·setup 끝의 doctor 도 짧게 나온다. 판정·종료 코드는 그대로

| 항목 | 보는 것 | ❌/⚠️ 일 때 |
|---|---|---|
| Node | 지금 셸의 node ≥ 22.18 | nvm으로 22 |
| Docker | `docker info` | Docker Desktop 켜기 (로그인 시 자동 시작) |
| n8n 컨테이너 | `naru-n8n` running, 이미지 = docker-compose.yml의 image | `docker compose up -d` / 이미지가 다르면 pull·up |
| n8n 포트 | 5678이 127.0.0.1에만 열림 | 0.0.0.0이면 ❌ (보안 원칙) |
| n8n 응답 | `GET /healthz` 200 | |
| naru-exec 서비스·응답 | LaunchAgent running, 토큰 없는 POST → 401 | `service install` / `service restart` |
| naru-exec node | plist의 node 경로가 있는지 | Node를 바꿨으면 `service install` 다시 |
| 나노클로 서비스 | `launchctl list`의 com.nanoclaw* running | `launchctl kickstart -k …` |
| 나노클로 버전 | `git describe --tags --match 'v*'` = config/versions.json `nanoclaw.tag`, 바뀐 파일 수 | 처음엔 고정값이 비어 있어 ⚠️ → 나온 값을 적는다. `v*` 태그만 본다 (snapshot이 다는 `naru-snap-*`, 11/21의 `naru-before-opencode`는 버전이 아님) |
| OpenCode | 설치돼 있으면 SDK 버전 (정보) | |
| 나루 모델 | 그룹 provider가 claude(또는 기본값), 그룹 모델이 비었는지 | opencode거나 모델이 남았으면 ⚠️ (gemini-provider.md 7단계) |
| 아침 브리핑·예약 작업 | `morning-briefing-*` 하나(멈춤이면 ℹ️ — DM으로 멈춘 것일 수 있음), 회의 목표 작업 유무, 그 밖의 루틴 수 | 없으면 `briefing.ts install-task` |
| 내 브리핑 (11/25) | 그룹 폴더 `briefing/my-briefing.json` 검사 요약 / 없음 → full / 형식 오류 → full 로 나감 ⚠️ | 나루 DM "브리핑 처음 상태로" 또는 `briefing.ts template use full --force` |
| 지시문 동기화 | `briefing.ts sync --dry-run`에서 바뀌는 파일이 없는지 | `briefing.ts sync` + `groups restart` |
| 인젝션 시험 메일 | `data/mock/mails/inbox.test-*.json`이 없는지 | `scripts/mail-test.sh off` |
| 회의 목표 | 그룹 폴더 `meetings/goal.json` 유무 (정보, 시연 전엔 없어야 함) | |
| 구글 재로그인 | `~/.naru/state.json`에 적은 날로부터 며칠 (5일 ⚠️, 7일 ❌) | 다시 로그인 후 `node scripts/naru.ts mark google-relogin` (지난 날짜는 `--at YYYY-MM-DD`, 한국 시간) |
| n8n MCP 도구 (`--mcp`) | `check-mcp-tools.sh`의 tools/list = 저장소 mcp_naru.json 도구 노드 이름 | 노드 이름·Publish 확인. 이 스크립트만 .env에서 N8N_MCP_TOKEN 한 줄을 읽는다 |
| 로그 크기 | naru-exec 로그가 20MB를 넘는지 | |

### 맥에서 확인 (R2-2)

```bash
cd ~/naru-ai && git pull
node scripts/naru.ts doctor
```

예상: 대부분 ✅. 처음에는 아래 두 개가 ⚠️로 나오는 것이 정상이다.

- **나노클로 버전 — 고정값 없음** → 화면에 나온 값을 알려 주면 `config/versions.json`에 적는다
- **구글 재로그인 — 기록 없음** → 마지막으로 다시 로그인한 날을 알려 주거나, 지금 다시 로그인한 뒤 `node scripts/naru.ts mark google-relogin`

그다음 MCP 도구까지:

```bash
node scripts/naru.ts doctor --mcp
#   ✅ n8n MCP 도구     9개 (저장소 mcp_naru.json 과 같음)
```

## R2-3: snapshot

`node scripts/naru.ts snapshot [이름] [--no-n8n-data]` → `~/naru-backups/<YYYYMMDD-HHMMSS>[-이름]/` (폴더 권한 700). `snapshot list`로 목록.

| 남기는 것 | 방법 | 되돌릴 때 (R2-4) |
|---|---|---|
| naru-ai 커밋 | git 태그 `naru-snap-<id>` (로컬만, push 안 함) + 커밋 안 된 변경은 `naru-ai.diff` | 태그로 checkout·reset |
| 나노클로 소스 | git 태그 `naru-snap-<id>` + 바뀐 파일은 `nanoclaw.diff` | 태그 + diff |
| 에이전트 이미지 | `nanoclaw-agent-…:naru-snap-<id>` 태그 (용량 거의 안 씀) | 태그를 :latest로 |
| n8n 워크플로 | 컨테이너 안에서 `n8n export:workflow --backup` → `n8n/workflows/*.json` | `import:workflow` + `publish:workflow` |
| n8n 전체 데이터 | `n8n export:entities` → `n8n/entities/` (자격 증명·데이터 테이블 포함, **n8n 암호화 키로 암호화**돼 있어 같은 .env 키로만 풀림) | `import:entities` (n8n 멈추고) |
| 나루 그룹 폴더 | `group-naru.tar.gz` (기억, 회의 목표, 지시문 복사본) | 풀기 |
| 그룹 설정·예약 작업 | `group-config.json`, `tasks.json` | provider·model 되돌리기, 작업은 비교만 |

- n8n 2.47.3 소스로 확인 (11/22): `export:workflow --backup`(= --all --pretty --separate), `export:entities --outputDir`(실행 기록은 기본 제외, 데이터 테이블 행 포함), `import:workflow`, `publish:workflow --id`(--all은 더 이상 안 됨). n8n을 켜 둔 채로 export한다
- **넣지 않는 것**: `.env` 파일들, OneCLI 볼트, n8n 볼륨 원본. 비밀값은 비밀번호 관리자에 따로
- 오래된 스냅샷은 폴더째 지우면 된다. git 태그(`git tag -l 'naru-snap-*'`)·이미지 태그는 남으니 필요하면 지운다
- 문제가 있어도 남길 수 있는 것은 남기고 끝에 ⚠️로 알린다 (종료 코드 1)

### 맥에서 확인 (R2-3)

```bash
cd ~/naru-ai && git pull
node scripts/naru.ts snapshot first
```

예상 (1~2분):
```
스냅샷 20261122-HHMMSS-first  (…)
  naru-ai     xxxxxxx (main) 태그 naru-snap-20261122-HHMMSS-first
  나노클로    v2026.x.x 태그 naru-snap-…, 바뀐 파일 N개 → nanoclaw.diff
  이미지      nanoclaw-agent-v2-ad32e9f1:latest → :naru-snap-…
  n8n         docker.n8n.io/n8nio/n8n:2.47.3, 워크플로 16개 안팎, 전체 데이터 있음(암호화)
  나루 그룹   폴더 있음, 설정 있음, 예약 작업 N개

위치: /Users/…/naru-backups/20261122-HHMMSS-first
```

확인:
```bash
node scripts/naru.ts snapshot list
ls -la ~/naru-backups/*-first/ ~/naru-backups/*-first/n8n/
ls ~/naru-backups/*-first/n8n/workflows | head            # 워크플로 JSON 파일들
du -sh ~/naru-backups/*-first                              # 크기
docker image ls | grep naru-snap                            # 이미지 태그 1줄 이상
git -C ~/naru-ai tag -l 'naru-snap-*'; git -C ~/nanoclaw tag -l 'naru-snap-*'
```

n8n export가 실패하면(⚠️ `n8n export:workflow 실패: …`) 그 줄을 알려 준다. 나머지는 남는다.

## R2-4: rollback

`node scripts/naru.ts rollback <스냅샷 id | latest> [--only 부분,…] [--dry-run] [--yes]`

- `latest` = 가장 최근 스냅샷 (rollback이 자동으로 만든 `*-before-rollback`은 뺀다)
- **되돌리기 전에 항상 지금 상태를 `*-before-rollback` 스냅샷으로 남긴다** → 되돌리기를 되돌릴 수 있다
- `yes`를 입력해야 진행한다 (`--yes`로 건너뜀). 끝나면 doctor를 돌린다

| 부분 | 기본 | 하는 일 |
|---|---|---|
| repo | ✅ | naru-ai 추적 파일에 변경이 있으면 **시작 전에 멈춤** → `git reset --hard <스냅샷 태그>` → `briefing.ts sync` → naru-exec `service restart` → `docker compose up -d` (compose 이미지가 바뀌었으면 옛 이미지로) |
| provider | ✅ | 그룹 provider·model을 스냅샷 값으로 (`ncl groups config update`) |
| workflows | ✅ | 스냅샷 워크플로 JSON을 컨테이너로 복사 → `n8n import:workflow --separate` (n8n 2.47은 가져온 것을 **모두 게시 해제**) → 스냅샷에서 게시돼 있던 것만 `publish:workflow --id` (실패하면 5초 뒤 한 번 더) → `docker compose restart n8n` → `/healthz` 응답까지 기다림. 내 맥의 n8n은 게시 서비스가 켜져 있어 재시작 없이도 적용되지만, 꺼진 환경을 위해 재시작은 남겨 둔다 |
| group | 골라야 함 | 그룹 폴더를 스냅샷 것으로. 지금 폴더는 before-rollback 스냅샷 안 `group-naru.replaced/`로 옮김 (기억·회의 목표까지 되돌아가므로 신중히) |
| image | 골라야 함 | 에이전트 이미지 태그를 스냅샷 때 것으로 |
| n8n-data | 골라야 함 | n8n 멈춤 → `docker compose run … import:entities --truncateTables=true` → 시작. 자격 증명·데이터 테이블·워크플로 전부 스냅샷 것 (workflows 대신) |
| nanoclaw | 골라야 함 | 실행하지 않고 할 명령만 보여 줌 (나노클로는 다시 빌드·재시작이 필요해서) |

그룹 재시작(`ncl groups restart`)은 마지막에 한 번만 한다.

### 맥에서 확인 (R2-4)

시연 상태를 깨지 않게, **방금 만든 스냅샷(지금과 같은 상태)으로 되돌려** 경로만 시험한다.

1. 계획만 보기
   ```bash
   cd ~/naru-ai && git pull
   node scripts/naru.ts rollback latest --dry-run
   #   되돌릴 스냅샷: 2026…-first
   #   • repo / provider / workflows  (워크플로 N개 가져오기 → 게시돼 있던 M개 다시 게시)
   #   (dry-run: 아무것도 바꾸지 않음)
   ```
   - git pull로 저장소가 스냅샷보다 앞서 있으므로 repo 줄의 커밋이 지금과 다르다. 그래서 2번에서는 **repo를 빼고** 시험한다
2. provider·workflows만 실제로
   ```bash
   node scripts/naru.ts rollback latest --only provider,workflows
   #   … yes 입력
   #   지금 상태를 남김: ~/naru-backups/…-before-rollback
   #   ✅ provider: claude
   #   ✅ workflows: N개 가져옴
   #   ✅ workflows: M/M개 다시 게시
   #   ✅ n8n 재시작 (게시 적용)
   #   ✅ 나루 그룹 재시작
   #   --- doctor ---  (✅ 대부분)
   ```
   n8n 재시작으로 30초쯤 n8n이 멈춘다
3. 확인
   - `node scripts/naru.ts doctor --mcp --all` → n8n MCP 도구 ✅
   - n8n 화면(Workflows)에서 게시돼 있던 것(mcp_naru, tool-*, watch-conflicts, meeting-reminders, notify-slack, error-alert)이 그대로 Published인지, seed-meetings는 그대로 게시 안 됨인지
   - DM "오늘 일정 알려줘" → 도구로 답
   - 겹치는 회의 하나 → 1분 안에 버튼 카드 → [그대로 둬] → 회의 지우기 (watch-conflicts가 다시 게시됐는지)
4. repo는 R2-6 리허설에서 update와 함께 시험한다

## R2-5: update

`node scripts/naru.ts update [--dry-run] [--yes]`

1. 멈추는 경우: main 브랜치가 아님 / 추적 파일에 커밋 안 된 변경 / 로컬에 origin에 없는 커밋이 있어 앞으로만 갈 수 없음 (merge·rebase 하지 않음)
2. `git fetch origin main` → 들어올 커밋과 바뀐 파일을 종류별로 보여 준다 (`--dry-run`은 여기까지)
3. `yes` 확인 → **`*-before-update` 스냅샷** → `git merge --ff-only origin/main`
4. 종류별 적용 (위 "update가 바뀐 파일에 따라 하는 일" 표). 워크플로는 **바뀐 파일만** 같은 id로 가져오고 JSON의 `active: true`인 것만 다시 게시한다 (seed-meetings는 게시 안 함). 저장소에서 지운 워크플로는 n8n에서 지우지 않고 알려만 준다. n8n·그룹 재시작은 한 번씩만
5. `doctor --mcp`. ❌나 확인할 것이 있으면 `rollback <before-update id> --only repo[,workflows]` 명령을 알려 준다

나노클로(upstream)는 건드리지 않는다. 관리 명령 자체(scripts/naru*)가 바뀌면 다음 실행부터 새 것이 쓰인다.

### 맥에서 확인 (R2-5 + R2-6 리허설)

update → rollback → update를 한 바퀴 돌린다. 문서만 바뀌는 커밋 하나를 일부러 한 칸 뒤로 물려 놓고 받는다.

1. 받고, 한 칸 뒤로
   ```bash
   cd ~/naru-ai && git pull
   git log --oneline -2          # 맨 위 커밋 하나를 물렸다가 update 로 다시 받는다
   git reset --hard HEAD~1       # 맨 위 커밋 하나만 물림 (origin 에는 그대로 있음)
   ```
2. 계획만
   ```bash
   node scripts/naru.ts update --dry-run
   #   들어올 커밋: (맨 위 커밋 하나)
   #   할 일: • 관리 명령(scripts/naru*) … / 그 밖에 … (문서·시험 등) — 할 일 없음
   ```
3. 적용
   ```bash
   node scripts/naru.ts update          # yes
   #   지금 상태를 남김: ~/naru-backups/…-before-update
   #   ✅ naru-ai xxxxxxx → yyyyyyy
   #   --- doctor --- (✅ 대부분, MCP 도구 포함)
   ```
4. 되돌리기 (repo만)
   ```bash
   node scripts/naru.ts rollback latest --dry-run          # latest = …-before-update
   node scripts/naru.ts rollback latest --only repo        # yes
   #   ✅ repo: yyyyyyy → xxxxxxx, 지시문 sync, naru-exec 재시작, docker compose up -d, 나루 그룹 재시작
   git log --oneline -1          # 리허설용 커밋 바로 앞
   ```
5. 다시 최신으로
   ```bash
   node scripts/naru.ts update --yes
   git status -sb                # ## main...origin/main (뒤처짐 없음)
   ```
6. 시연 상태 확인: DM "오늘 일정 알려줘", "레포 동기화해줘", `node scripts/naru.ts doctor --mcp`
7. 스냅샷 정리 (선택): `node scripts/naru.ts snapshot list` 뒤 필요 없는 폴더를 지운다

> 리허설용 커밋: 이 줄만 더한 문서 커밋이다. 1번의 `git reset --hard HEAD~1`로 물리는 대상.

## 깨우기 예약 (12/10, 결선 준비)

맥이 잠들어 있으면 08:30 브리핑은 **깨어날 때까지 밀린다** (12/4 회사 맥: 금 10시에 잠들어 월 09:28 깨어날 때까지 멈춤, troubleshooting 23번). 그래서 브리핑 몇 분 전에 맥을 깨운다.

```bash
node scripts/naru.ts wake status                 # 브리핑 시각·지금 반복 예약·붙잡기 상태
node scripts/naru.ts wake install --dry-run      # 무엇을 할지만 (sudo 명령·plist)
node scripts/naru.ts wake install [--lead 분]    # 브리핑 N분 전(기본 5분) 깨우기. sudo 비밀번호 한 번
node scripts/naru.ts wake remove [--dry-run]     # 나루가 건 예약만 지움
```

- **깨우기**: `sudo pmset repeat wakeorpoweron <요일> <시각>`. 브리핑 시각은 나노클로 예약 작업의 recurrence(DM으로 바꾼 값)를 먼저 읽고, 못 읽으면 `config/briefing.json`. 자정을 넘겨 앞당기면 요일도 하루 앞으로
- **붙잡기**: LaunchAgent `com.naru-ai.wake-hold`가 깨우기 시각에 `caffeinate -i -s -t <앞당긴 분+15분>`을 띄운다. 예약으로 깨어난 맥이 브리핑을 다 보내기 전에 다시 잠들지 않게 (Gemini 브리핑 약 3분). launchd는 잠든 사이 지난 시각의 작업을 깨어나면 바로 돌린다. sudo 필요 없음
- **pmset 반복 예약은 맥 전체에 "켜기 하나 + 끄기 하나"뿐**이고 명령 한 번에 통째로 바뀐다
  - 나루가 걸지 않은 반복 켜기 예약이 있으면 멈춘다 (`--force`로 덮어씀)
  - 반복 끄기 예약(sleep·shutdown)은 같은 명령에 다시 넣어 그대로 둔다 (요일을 못 읽으면 멈춤)
  - 나루가 건 것인지는 `~/.naru/state.json`의 `wake` 기록(시각·요일)으로 안다
- **브리핑 시각을 DM으로 바꾸면 따라가지 않는다** (나루는 컨테이너 안이라 sudo 를 못 씀) → doctor "깨우기 예약"이 ⚠️ "안 맞음"으로 알려 주면 `wake install`을 다시
- **한계 (시험 전)**: 덮개를 닫은 노트북은 깨워도 바로 다시 잠들 수 있다(클램셸은 외부 모니터·전원 필요). 꺼진 맥을 켜는 것(poweron)은 데스크톱만 확실하다. macOS 15에서 깊은 잠자기 뒤 예약 깨우기가 안 된다는 사용자 보고가 있어 하룻밤 시험으로 확인한다
- uninstall 은 붙잡기 LaunchAgent만 지운다. pmset 예약은 sudo 라 목록 끝에 지우는 방법을 안내한다
- 맥 전용. Windows(WSL2)는 작업 스케줄러 깨우기 타이머 (S-5 때)

**doctor 에 더한 줄 (맥만)**

| 줄 | ✅ | ⚠️ |
|---|---|---|
| 잠자기 설정 | 전원 연결 중 `sleep 0` | 전원 연결 중에도 N분 뒤 잠듦(`sudo pmset -c sleep 0`), 지금 배터리 |
| 깨우기 예약 | 브리핑 1~30분 전·브리핑 요일 모두·붙잡기 있음 | 없음 / 시각·요일 안 맞음 / 붙잡기 없음 |
| Docker 자동 시작 | 로그인할 때 Docker Desktop 시작 | 꺼짐 — 재부팅·다시 로그인 뒤 n8n·나루 컨테이너가 안 뜸 |

### 맥에서 확인 (깨우기 예약)

1. 받기: `cd ~/naru-ai` → `node scripts/naru.ts update` → 끝의 doctor에 새 줄 3개 (`깨우기 예약 ⚠️ 없음`이 정상)
2. 미리 보기: `node scripts/naru.ts wake install --dry-run` → `sudo pmset repeat wakeorpoweron MTWRF 08:25:00`과 plist
3. 걸기: `node scripts/naru.ts wake install` → 맥 비밀번호 → `✅ 깨우기 예약: wakepoweron 08:25 평일 (브리핑 평일 08:30 5분 전)`
4. 확인: `pmset -g sched` → `Repeating power events:` 아래 `wakepoweron at 8:25AM weekdays only` / `node scripts/naru.ts doctor --all` → 깨우기 예약 ✅ (짧게 보기에서는 ⚠️ 깨우기 예약 줄이 사라지면 됨)
5. 하룻밤 시험: 자기 전 `pmset sleepnow` → 다음 평일 아침 Slack에 08:30 무렵 브리핑이 왔는지 → `pmset -g log | grep -E ' (Wake|Sleep|DarkWake) ' | tail -n 5`에 08:25 무렵 `Wake` 줄, `pmset -g log | grep -i caffeinate | tail -n 3`에 붙잡기 흔적

## 결과 기록

| 항목 | 결과 | 메모 |
|---|---|---|
| R2-1 service | 완료 (11/22) | 터미널 npm start → LaunchAgent로 옮김. DM 레포 동기화·겹치는 회의 → 1분 안 버튼 카드(서비스에서 git 인증·ncl 정상), kill 뒤 새 pid로 다시 뜸. 재부팅 뒤 자동 시작은 다음 재부팅 때 확인 (시연 전 필수) |
| R2-2 doctor | 완료 (11/22) | 나노클로 버전 고정값 `v2026.11.0-beta.1-11-g9cceb160` 기록 (정식 릴리스가 아닌 beta.1 뒤 커밋 11개 — 배포 단계에서 릴리스 태그로) / 구글 재로그인은 `mark google-relogin --at` 으로 11/19 기록. update·rollback 뒤 doctor --mcp 전부 ✅ |
| R2-3 snapshot | 완료 (11/22) | `20261122-173713-first`: 워크플로 17개(저장소 15 + n8n에만 있는 확인용), 전체 데이터(암호화), 나노클로 바뀐 파일 14개 → nanoclaw.diff, 예약 작업 2개, ⚠️ 없음 |
| R2-4 rollback | 완료 (11/22) | `--only provider,workflows`: 17개 가져옴, 14개 중 13개 다시 게시 — **watch-conflicts(PUslAxRW0W5HCY4D) 게시 실패** → 손으로 `publish:workflow --id=…` 하니 성공("A running n8n applies this change shortly" = 이 n8n은 게시 서비스가 켜져 있어 CLI 게시도 재시작 없이 적용). 그 순간만의 실패로 보고 실패하면 5초 뒤 한 번 더 시도하게 고침. 직후 doctor의 n8n 응답 ❌은 재시작 직후라 — 재시작 뒤 /healthz 를 90초까지 기다리게 고침, 게시 실패 때 n8n 메시지도 보여 주게 고침 |
| R2-5 update | 완료 (11/22) | IntelliJ로 먼저 pull 해서 `git reset --hard ba4f4ff`로 두 칸 물린 뒤 update: 관리 명령·문서만 들어옴 → before-update 스냅샷 → ff → doctor --mcp ✅. 주의: IDE pull은 지시문 sync·워크플로 가져오기를 하지 않으니 앞으로는 update로 받는다 |
| R2-6 리허설 | 완료 (11/22) | update → `rollback latest --only repo`(before-update로, sync·naru-exec 재시작·compose up·그룹 재시작) → `update --yes`로 다시 최신. watch-conflicts Published, DM 일정·레포 동기화, 겹치는 회의 → 버튼 카드 모두 정상 |
