# 새 PC에 나루 설치 (로드맵 2-B)

집 맥(시연 기준)과 같은 나루를 **다른 PC에 설치**한다. 먼저 회사 맥북(macOS), 다음 집 Windows PC(WSL2). 공용 봇·중계 서버(3단계)는 이것 뒤로 미룬다 (11/22 결정).

- 계획 표: docs/naru-ai-plan.md "로드맵 2-B"
- 관리 명령: docs/maintenance.md (`node scripts/naru.ts`)

## 결정 (11/22)

| 항목 | 결정 | 이유 |
|---|---|---|
| Slack | PC마다 **나루 앱을 따로** (naru-dev에 "나루-회사맥" 같은 앱을 매니페스트로 하나 더) | 같은 앱(Socket Mode)을 PC 두 대가 동시에 쓰면 Slack이 이벤트를 두 연결에 나눠 보내 DM이 아무 PC로나 간다. 계획의 "파일럿: 사용자별 Slack 앱"과도 같은 방식 |
| 캘린더 | PC마다 **데모 캘린더를 따로** (같은 개인 계정에 "나루 데모 2") | 같은 캘린더를 두 대가 보면 충돌 알림·10분 전 알림이 두 번씩 온다 |
| Windows | 집 Windows PC에 **WSL2 + Docker Desktop**으로 | 나노클로 upstream이 Windows는 WSL2로 지원한다 (README: "macOS or Linux (Windows via WSL2)"). 나노클로·n8n·naru-exec 모두 WSL2 리눅스 안에서 돈다 → 우리 관리 명령은 리눅스(systemd) 지원이 필요 |
| 모델 | setup이 **Claude / Gemini를 고르게** 한다. 고른 값은 profile(`provider`)에 남기고 doctor가 그것과 비교한다. 설치 뒤 바꾸기는 `naru.ts model use claude\|gemini`(스냅샷 → 그룹 provider·`OPENCODE_MODEL`·`OPENCODE_SMALL_MODEL` 함께 → 재시작). 회사 맥은 먼저 Claude로 setup을 검증하고, 회사 Gemini 키를 받으면 거기서 R1-3을 잇는다 | 로드맵 "설치 시 모델 선택". Gemini는 11/22 시험이 개인 키 무료 등급으로 첫 대화에서 멈춰 아직 검증 전 |
| 나노클로 버전 | 집 맥과 **같은 커밋** (`config/versions.json`의 태그, 지금 `v2026.11.0-beta.1-11-g9cceb160` = 커밋 `9cceb160`) | 버전 고정 원칙 |

## PC마다 다른 값 → `~/.naru/profile.json`

저장소 파일에는 집 맥 값이 들어 있다. 다른 PC에서는 **바뀌는 값만** `~/.naru/profile.json`에 적고, 관리 명령이 쓸 때 덮어쓴다. **profile이 없으면 저장소 값 그대로** → 집 맥은 아무것도 안 해도 지금과 같다.

| 키 | 저장소(집 맥) 값이 있는 곳 | 쓰는 곳 |
|---|---|---|
| `calendarId` | 워크플로 JSON 14곳 (그대로·`%40` 인코딩 두 가지) | 워크플로를 가져올 때 이 PC 캘린더로 바꿔 넣음 (update, setup) |
| `slackOwnerId` | notify-slack 워크플로, config/naru-notify.json | 같은 워크스페이스면 같은 값이라 보통 비워 둠 |
| `slackDmPlatformId` | config/naru-notify.json `platformId` | 이 PC 나루 앱과의 DM (`slack:D…`) → naru-exec 충돌 알림 설정을 PC용으로 만듦 (setup) |
| `nanoclawDir` | config/briefing.json | briefing.ts·관리 명령 (그룹 폴더도 따라감) |
| `agentGroupId` | config/briefing.json | briefing.ts·doctor·snapshot·rollback·update |
| `destination` | config/briefing.json | 아침 브리핑 예약 작업이 보낼 대화방 |
| `name` | — | 이 PC 이름 (예: company-mac). **있으면 새 PC** → setup이 돈다. 집 맥은 비워 둔다 (setup이 멈춤) |
| `provider` | — (없으면 claude) | 이 PC 나루 모델 `claude` / `gemini`. doctor가 그룹 provider와 비교, `model use`가 맞춰 씀 |
| `geminiModel` | — | provider가 gemini일 때 `google/<모델 id>` (본·보조 모델 둘 다 이 값) |
| `caCert` | — (해당 없음) | 회사 HTTPS 검사 망의 회사 루트 인증서 pem (`~/.naru/corp-ca.pem`). setup corp-ca 단계가 키체인에서 만들어 채움 |
| `groupFolder` | — (없으면 naru) | 나루 그룹 폴더 `~/nanoclaw/groups/<이것>`. 새 마법사는 `dm-with-…`로 만든다 (11/23 회사 맥 `dm-with-unnamed`) → setup 10번이 채움, 지시문 복사·snapshot이 이 폴더를 씀 |
| `reposConfig` | — (없으면 config/repos.demo.json) | 이 PC 동기화 레포 목록 (저장소 밖, 예: `~/.naru/repos.json`) → naru-exec/.env `NARU_EXEC_REPOS_CONFIG` |

```bash
node scripts/naru.ts profile                     # 지금 쓰는 값과 출처(profile / 저장소 값)
node scripts/naru.ts profile set calendarId xxx@group.calendar.google.com
node scripts/naru.ts profile unset calendarId
```

- 키·값 형식을 검사한다 (예: `ag-…`, `slack:D…`, `…@group.calendar.google.com`). 비밀값은 넣지 않는다 (id·경로만), 파일 권한 600
- **워크플로의 자격 증명은 바꿀 필요가 없다**: n8n 2.47은 가져올 때 자격 증명 id가 없으면 **같은 이름·같은 종류**를 찾아 연결한다 (`replaceInvalidCredentials`, 11/22 소스 확인). 새 PC에서 아래 이름 그대로 만들면 된다
  - `Google Calendar account` (Google Calendar OAuth2), `naru-slack-bot` (Slack API, 이 PC 나루 앱의 Bot Token), `naru-exec-bearer` (Bearer, naru-exec/.env의 토큰), `naru-mcp-bearer` (Bearer, .env의 N8N_MCP_TOKEN)
  - 데이터 테이블은 이름(`naru_conflicts`)으로 찾는다 → 같은 이름·열(`key`)로 만든다
  - 하위 워크플로 호출은 워크플로 id로 한다 → 가져올 때 id가 그대로 유지되므로 그대로 된다

## 단계

| 단계 | 하는 일 |
|---|---|
| S-1 | `preflight`(설치 전 점검) + `profile`(PC별 값) + 관리 명령·briefing.ts가 profile을 따르게 + update가 워크플로를 이 PC 값으로 바꿔 가져오게 |
| S-2 | `setup`(macOS): 자동으로 할 수 있는 것(.env 만들기, n8n 띄우기, 워크플로를 이 PC 값으로 가져오기·게시, naru-exec .env·서비스, 충돌 알림 설정, 브리핑 sync·예약, doctor)과 사람이 할 것(나노클로를 같은 커밋으로 설치, 새 Slack 앱, OneCLI 키, n8n 소유자 계정·자격 증명 4개·데이터 테이블, 새 캘린더, 시연 레포 접근)을 단계별로 확인. 멈춘 곳부터 이어서 |
| S-3 | 회사 맥북에 실제 설치 (직접) |
| S-4 | 리눅스(WSL2) 지원: naru-exec 서비스를 systemd 사용자 유닛으로, doctor·snapshot의 launchctl 부분을 OS별로 — **11/30 코드 완료, 실제 Windows PC 확인 전** (아래 "Windows (WSL2)") |
| S-5 | 집 Windows PC에 WSL2로 설치 (직접) |

## S-1: preflight

`node scripts/naru.ts preflight` — 아무것도 설치·변경하지 않는다. `.env`를 읽지 않는다. macOS·리눅스(WSL2 포함).

- 이 PC: OS·칩(Intel 맥이면 Node를 미리 빌드된 것으로), Node ≥ 22.18, git, curl, Docker CLI·엔진(메모리)·compose, pnpm, jq, gitleaks(커밋할 PC만), 디스크(10GB 미만 ❌, 20GB 미만 ⚠️), 프록시 환경 변수
- 바깥 주소 (curl, 프록시 환경 변수를 따름. **HTTP 코드가 무엇이든 닿으면 ✅**): Claude API, Slack API·소켓, 구글 로그인·캘린더, GitHub, npm, Docker Hub, n8n 이미지 — 필수 / ghcr.io, Open-Meteo, Gemini, Vertex, 뉴스 피드 호스트 — 선택
- 닿지 않으면 이유를 나눠 보여 준다: DNS, 시간 초과, 연결 거부, **프록시가 막음(403 등)**, **인증서 오류(회사 SSL 검사 장비일 수 있음)**

> 이 작업 공간(클라우드)에서 돌려 보니 프록시가 Slack·Docker Hub·뉴스 등을 403으로 막는 것을 그대로 잡아냈다 (11/22). 회사망에서도 같은 모양으로 보인다.

### 집 맥에서 확인 (S-1)

profile이 없으니 **아무것도 바뀌지 않아야** 한다.

```bash
cd ~/naru-ai && node scripts/naru.ts update        # yes (관리 명령·문서만 들어옴, IDE pull 말고 이것으로)
node scripts/naru.ts profile
#   파일: …/.naru/profile.json — 없음 (전부 저장소 값 = 집 맥)
#   calendarId  5b94d2…@group.calendar.google.com   (저장소 값)  …
node scripts/briefing.ts sync --dry-run            # 전부 unchanged
node scripts/naru.ts doctor --mcp                  # 전과 같이 전부 ✅
node scripts/naru.ts preflight                     # 집 네트워크: 필수 주소 전부 ✅
```

### 회사 맥북에서 먼저 (S-3 준비)

Node·저장소가 아직 없으면 preflight를 못 돌리니, 아래를 터미널에서 먼저 본다 (아무것도 설치하지 않음).

```bash
sw_vers; uname -m                          # macOS 버전, arm64(Apple Silicon) / x86_64(Intel)
for u in https://api.anthropic.com https://slack.com https://wss-primary.slack.com https://github.com \
         https://registry.npmjs.org https://registry-1.docker.io/v2/ https://docker.n8n.io/v2/ \
         https://oauth2.googleapis.com https://nodejs.org https://raw.githubusercontent.com; do
  printf '%-40s ' "$u"; curl -sS -o /dev/null -w '%{http_code}\n' --max-time 10 -I "$u" 2>&1 | tail -1
done
#   숫자(200·301·401·403·404 등)가 나오면 닿는 것. 000 이나 curl: (…) 오류면 막힘
docker --version 2>/dev/null || echo "Docker 없음"
```

- `api.anthropic.com`이 막혀 있으면 회사 맥에서는 Claude 나루를 못 돌린다 → 회사 Gemini 키(로드맵 1단계) 또는 사외망(테더링 등)으로 시험할지 정한다
- Docker Desktop 설치가 회사 정책상 되는지, 보안 프로그램(EDR)이 막지 않는지 확인한다
- 회사 맥은 회사 자산이다. 개인 GitHub·개인 Slack 워크스페이스·개인 구글 계정을 써도 되는지는 회사 정책을 따른다 (결정 문서 7장: 개인 GitHub 비공개 저장소는 별도 정책 없음 확인)

## S-2: setup (macOS)

```bash
node scripts/naru.ts setup            # 처음 막힌 단계까지 ✅로 지나가고, 거기서 자동이면 계획을 보여 주고 yes 뒤 실행, 사람이면 할 일을 보여 주고 멈춤
node scripts/naru.ts setup status     # 확인만 (아무것도 안 바꿈)
node scripts/naru.ts setup done <n8n-owner | slack-app | n8n-datatable>   # 기계로 확인 못 하는 사람 단계를 끝냈다고 기록 (~/.naru/setup-state.json)
node scripts/naru.ts install          # (11/27) 질문 한 번 → 사람 단계도 이 터미널에서 묻고 대신 함 — 아래 "동료 설치"
node scripts/naru.ts model show       # profile·그룹·OpenCode 본/보조 모델
node scripts/naru.ts model use claude|gemini [--model google/<id>] [--yes] [--no-snapshot]
```

- 사람 단계를 끝내고 `setup`을 다시 치면 이어서 간다. 이미 된 것은 다시 하지 않는다 (상태는 매번 실제로 확인)
- **집 맥에서는 돌지 않는다**: profile에 `name`이 없으면 멈춘다 (`setup status`는 됨)
- 비밀값을 출력하지 않는다. 자동으로 넣는 값은 무작위 토큰뿐이고(.env 권한 600), API 키·Slack 토큰은 사람이 마법사·n8n 화면에 직접 붙여 넣는다

| # | 단계 | 종류 | 확인하는 것 | 하는 일 |
|---|---|---|---|---|
| 1 | preflight | 사람 | preflight 필수 ❌ 없음 | ❌ 줄 해결 |
| 2 | profile | 사람 | `name`·`provider` 있음 | `profile set name …`, `profile set provider claude`, (선택) `profile set briefingTemplate basic\|developer\|full` — 아침 브리핑 시작 템플릿, 없으면 basic (11/25) |
| 3 | git-hooks | 자동 | `core.hooksPath = .githooks` | git config |
| 4 | env | 자동 | .env의 `N8N_ENCRYPTION_KEY`·`N8N_MCP_TOKEN` 값 있음 | .env.example로 만들고 빈 두 값만 무작위로. n8n 볼륨이 이미 있는데 키가 비었으면 멈춤 |
| 5 | n8n | 자동 | 컨테이너 running, `/healthz` 200 | `docker compose up -d` |
| 6 | n8n-owner | 사람(기록 가능) | `/rest/settings`의 `showSetupOnFirstLoad=false` (n8n이 막 떴으면 몇 번 기다림). 그래도 "확인 못 함"이면 `setup done n8n-owner` | 브라우저로 소유자 계정 — 이 n8n 안에만 있는 로컬 계정이라 집 맥과 같은 이메일·비밀번호여도 됨 |
| 7 | calendar | 사람 | profile `calendarId` | "나루 데모 2" 만들고 ID 넣기 |
| 8 | slack-app | 사람(기록) | `setup done slack-app` | 매니페스트로 이 PC 앱, 토큰 두 개 |
| 9 | nanoclaw | 사람 | 같은 커밋, `bin/ncl`, 서비스 `com.nanoclaw*` | clone·checkout·`bash nanoclaw.sh` |
| 9-1 | corp-ca | 자동 | Node로 바깥 HTTPS 시험(셸 설정 빼고). 정상이면 해당 없음. 검사 망이면 `caCert`·LaunchAgent `com.naru-ai.ca-env`·나노클로 plist·n8n 컨테이너에 다 들어갔는지 | 키체인 → `~/.naru/corp-ca.pem` → 다시 시험 → profile `caCert` → 로그인 LaunchAgent(`launchctl setenv NODE_EXTRA_CA_CERTS`)·지금 세션·나노클로 plist(다시 띄움)·`docker-compose.override.yml`(커밋 안 함, 읽기 전용 마운트) → n8n 다시 띄움 |
| 10 | naru-group | 자동 | profile `agentGroupId` 그룹의 folder = `groupFolder`(없으면 naru) | folder naru, 없으면 이름 "나루"인 그룹이 하나면 profile `agentGroupId`·`groupFolder` |
| 11 | slack-dm | 자동 | DM 대화방 있음·strict | Slack DM 후보가 하나면 profile `slackDmPlatformId`·`destination`(ncl destinations). strict가 아니면 경고만 |
| 12 | model | 자동 | 그룹 provider = profile, 그룹 모델 비움 | `model use` (스냅샷 없이) |
| 13 | naru-exec-env | 자동 | naru-exec/.env 토큰·설정 경로, `reposConfig`가 있으면 레포 목록 경로가 같은지 | 빈 값만: 무작위 토큰, 8790, 레포 목록(`reposConfig` 또는 `../config/repos.demo.json`), `~/.naru/naru-notify.json`. `reposConfig`가 있으면 레포 목록 경로는 바꾸고 naru-exec 재시작 |
| 14 | notify-config | 자동 | `~/.naru/naru-notify.json` = 저장소 설정 + profile | 이 PC DM·나노클로 위치로 씀 |
| 15 | naru-exec-service | 자동 | LaunchAgent, 401 | `service install` (있으면 restart) |
| 16 | n8n-credentials | 사람 | `export:credentials` 목록에 4개 이름·종류, 겹침 없음 (값은 안 봄) | n8n 화면에서 이름 그대로 |
| 17 | n8n-datatable | 사람(기록) | `setup done n8n-datatable` | `naru_conflicts`, 열 `key` |
| 18 | workflows | 자동 | 저장소 워크플로가 모두 있고 active인 것은 게시됨 (`list:workflow`) | profile 값으로 바꿔 가져오기 → active만 게시 → n8n 재시작 |
| 19 | mcp | **자동 (11/27)** | 그룹 설정에 `…/mcp/naru` + 연결 기록 | OneCLI 비밀값(파일로만)·에이전트(없으면 `agents create`)·attach-secret → add-mcp-server → restart (`scripts/naru/onecli.ts`) |
| 20 | repos | 사람 | naru-exec `check-config` 통과 (목록·clone·origin) | 시연: `scripts/demo-repos-setup.sh k7125` / 업무: 아래 "동기화 레포" |
| 21 | briefing | 자동 | `briefing.ts sync --dry-run` 같음, 예약 작업 있음 (내 브리핑 설정은 확인만 — 이미 설치한 PC는 바꾸지 않음) | sync → install-task → `template use <briefingTemplate, 기본 basic>`(이미 있으면 그대로) → 그룹 재시작 |
| 21-1 | seed-meetings | 자동 (11/27) | 기록 | `docker exec -e N8N_RUNNERS_BROKER_PORT=5690 naru-n8n n8n execute --id=…` (MODE reset, 회의 분석 시연용) |
| 22 | google-relogin | 자동 | `~/.naru/state.json` | `mark google-relogin` |
| 끝 | doctor --mcp | 자동 | | 마지막에 Slack에서 할 확인 안내 |

**model use** (설치 뒤 언제든)
- 먼저 스냅샷 `*-before-model-<claude|gemini>` (`--no-n8n-data`) → 되돌리기는 `rollback <id> --only provider`
- claude: 그룹 `--provider claude --model ""` → 그룹 재시작
- gemini: OpenCode가 설치돼 있어야 한다 (`~/nanoclaw/src/providers/index.ts`에 opencode). 없으면 `pnpm exec tsx setup/index.ts --step provider-auth opencode`를 알려 주고 멈춤. `OPENCODE_PROVIDER=google`인지 보고, `~/nanoclaw/.env`의 **`OPENCODE_MODEL`·`OPENCODE_SMALL_MODEL` 두 줄만** 같은 모델로 바꾼다 → 나노클로 서비스 재시작 → 그룹 `--provider opencode --model ""` → 그룹 재시작
- 끝나면 profile `provider`(·`geminiModel`)를 맞춘다. doctor "나루 모델" 줄이 이 값과 비교한다 (집 맥은 profile이 없으니 claude가 정상, 지금과 같음)
- 새 PC profile에 `agentGroupId`가 없으면 멈춘다 (config/briefing.json의 집 맥 그룹을 건드리지 않게)

### 동기화 레포: 시연 레포 → 업무 레포 (11/22)

회사 맥에서는 시연용 GitHub 레포 대신 실제 업무 레포(Bitbucket)를 동기화할 수 있다. 동작 규칙(fast-forward만, 작업 중 변경·갈라짐은 건드리지 않음, checkout·reset·force 안 씀)은 그대로다.

- **밖으로 나가는 것**: 레포 이름, 브랜치 이름, 새 커밋의 제목(최대 3개), 개수·상태. 코드·diff·작성자는 나가지 않는다. 받는 곳은 나루 모델(Claude API, Gemini면 Google)과 이 PC Slack 워크스페이스. 11/22 판단: 레포·브랜치·커밋 제목은 보안상 문제없음 (적용 전에 회사 정책 확인)
- 커밋 제목도 빼고 싶은 레포는 `"commitSubjects": false` → 개수·상태만
- 목록 파일은 **저장소 밖**(`~/.naru/repos.json`)에 두고 커밋하지 않는다 (회사 레포 이름·경로). snapshot에도 들어가지 않으니 따로 보관한다
- Bitbucket 인증은 이 맥의 git 설정 그대로 (SSH 키 또는 키체인). naru-exec는 프롬프트를 끄므로 비밀번호를 묻는 방식은 안 된다 → `auth_failed`

```bash
mkdir -p ~/.naru && chmod 700 ~/.naru
cat > ~/.naru/repos.json <<'JSON'
{
  "root": "~/work",
  "timeouts": { "fetchSec": 60, "localSec": 15, "totalSec": 300 },
  "repos": {
    "my-api":   { "dir": "my-api",   "updateLocal": ["main", "develop"], "default": true },
    "my-admin": { "dir": "my-admin", "updateLocal": ["develop"],          "default": true }
  }
}
JSON
#   이름(키)은 소문자·숫자·._- — 나루에게 "my-api 동기화해줘"처럼 부르는 이름. dir은 root 안 clone 폴더
ssh -T git@bitbucket.org                 # SSH면 처음 한 번 (사내 Bitbucket 서버면 그 주소). 호스트 키 확인
node scripts/naru.ts profile set reposConfig ~/.naru/repos.json
node scripts/naru.ts setup               # 13번(레포 목록 경로 바꿈·naru-exec 재시작) → 20번(check-config)
cd naru-exec && npm run check-config     # 레포 이름 목록
npm run sync                             # 실제 fetch + ff. auth_failed면 SSH 키·권한, network_unreachable면 사내망·VPN
cd .. && node scripts/naru.ts doctor     # "동기화 레포 N개 (…)" ✅
```

- 목록을 고친 뒤에는 `node scripts/naru.ts service restart` (naru-exec는 시작할 때 목록을 읽는다)
- 시연 레포로 돌아가기: `profile unset reposConfig` 후 naru-exec/.env의 `NARU_EXEC_REPOS_CONFIG`를 `../config/repos.demo.json`으로 (setup은 profile에 값이 없으면 이미 있는 값을 바꾸지 않는다)

### 집 맥에서 확인 (S-2)

```bash
cd ~/naru-ai        # 저장소 위치
node scripts/naru.ts update --dry-run && node scripts/naru.ts update --yes
node scripts/naru.ts setup
#   오류: 이 PC의 profile 에 name 이 없습니다 … 집 맥(시연 기준)에서는 setup 을 쓰지 않습니다   ← 정상 (아무것도 안 바뀜)
node scripts/naru.ts setup status
#   ✅/⬜ 22줄. 집 맥은 profile·calendar·slack-app 등이 ⬜로 나와도 정상 (setup 은 새 PC용). n8n·naru-exec·워크플로·briefing 줄은 ✅여야 함
node scripts/naru.ts model show
#   profile.provider   claude (기본값)
#   나루 그룹          claude(기본값)
#   OpenCode           google / 본 google/gemini-3.8-flash / 보조 google/gemini-3.7-flash  ⚠️ 둘이 다름   ← R1-3 시험 흔적. 지금은 그룹이 claude라 영향 없음
node scripts/naru.ts doctor --mcp      # 나루 모델 ✅ claude (지금과 같음)
```

## 동료 설치: `naru.ts install` + 공용 봇만 (11/27)

목적: 동료 1명이 **혼자 따라 해서** 설치하고 기능 피드백을 준다. 회사 맥 첫 설치(11/23)는 1시간+ 걸렸다 — 사람 단계 10개마다 멈춤·`profile set`·`setup done`·다시 `setup`, 자동 단계마다 yes, 토큰 복사 붙여 넣기 여러 번, 공용 봇 연결(패치·pair·owner·wiring·shared)은 setup 밖 문서로.

- 동료용 안내 한 장: [docs/install-colleague.md](install-colleague.md)
- 11/27 결정: AI 키는 **내 키를 나눠 씀**(동료용으로 따로 만들어 한도·나중에 삭제), 코드는 **GitHub 읽기 권한 초대**(naru-ai·naru-nanoclaw), 캘린더는 **동료 구글 계정 + 내 GCP OAuth 클라이언트**(테스트 사용자 추가), 우선 **1명**

### 바뀐 것

| 전 | 후 |
|---|---|
| 0단계 brew·nvm·Docker·gh 를 문서 보고 | `scripts/bootstrap-mac.sh` (이미 된 것은 건너뜀, Docker Desktop 설치만 손으로) |
| `profile set` 명령 여러 번 | `install` 처음 질문 (PC 이름·Slack 방식·모델·브리핑 템플릿·업무 레포 폴더 → `~/.naru/repos.json` 자동 생성, 커밋 제목 기본 안 보냄) |
| 자동 단계마다 yes | 처음에 한 번 |
| 사람 단계마다 멈춤 → 다시 setup | 이 터미널에서 묻고 이어서 (`Step.ask`). 회사 인증서를 이번에 만들었으면 install 이 `NODE_EXTRA_CA_CERTS` 를 넣은 새 프로세스로 이어서 함 (Node 는 시작할 때만 읽음 — 중계 HTTPS 용) |
| PC별 Slack 앱 만들기 | **공용 봇만**(`profile slackMode=shared`): `slack-app`·`slack-dm` 단계 ➖, 대신 `relay-pair`(코드만 입력 → 토큰을 나노클로 .env 에 덧붙임·n8n `naru-relay-bot`·재시작) → `relay-owner`(users create·roles grant) → `relay-dm`(DM `안녕` 기다림 → strict·known·destination·notifyVia shared·notify-route.json) |
| 나노클로 clone·패치 7단계(B-3) | `config/install.json` 의 `nanoclaw.sharedRef`(집 맥 고정 커밋 + add-slack + naru 패치 태그)로 clone → 마법사를 `NANOCLAW_SKIP=channel,slack-reminder,cli-agent,first-chat`, `NANOCLAW_AGENT_PROVIDER`, `NANOCLAW_DISPLAY_NAME`, (회사 HTTPS 검사면) `NODE_EXTRA_CA_CERTS` 로 이 터미널에서 |
| n8n 소유자·데이터 테이블 브라우저 | `POST /rest/owner/setup` → 쿠키로 `POST /rest/projects/:id/data-tables` (n8n 2.47.3 소스 확인) |
| 자격 증명 4개 브라우저 | Bearer 2개·Slack/공용 봇 토큰은 `.env` 값으로 `n8n import:credentials`(평문 data → n8n 이 암호화, 고정 id 라 다시 넣으면 덮어씀). 구글은 클라이언트 ID·비밀번호만 넣고 **Sign in with Google 한 번** |
| MCP(OneCLI) 명령 6줄 | 자동 |
| seed-meetings 화면에서 Execute | 자동 |

왜 마법사의 Slack 단계를 건너뛰나: 나노클로 `add-slack` 스킬이 토큰을 `https://slack.com/api/auth.test`에 **직접** 검사해서(중계 PC 토큰 `xoxb-naru-…`는 거기서 실패), 그리고 기본 Slack 토큰이 없으면 나노클로는 기본 인스턴스를 띄우지 않으므로(`createSlackBridge`가 null) `slack-relay` 인스턴스 하나로 돈다 (upstream df750f67·channels 브랜치 소스 확인).

### 담당자가 미리 할 것 (동료에게 보내기 전, 한 번)

**준비 1. 집 맥 나노클로를 동료용 태그로 올리기** (집 맥, 2분)

```bash
cd ~/nanoclaw
git log --oneline -3              # 맨 위가 naru: 공용 봇 패치, 그 아래 setup: apply add-slack 이어야 함
git status --short | wc -l        # 커밋 안 된 변경은 올라가지 않음 (올리지 않는 게 맞음)
grep -c 'SLACK_API_URL${suffix}' src/channels/slack.ts    # 1 이상 = 패치 들어 있음
git tag naru-shared-v1
git push naru naru-shared-v1
git ls-remote --tags naru | grep naru-shared-v1          # 한 줄 나오면 끝
```

- 이 태그 = 고정 커밋 `9cceb160`(add-onecli·add-opencode) + `c427fe4a setup: apply add-slack` + `31f5e9cb naru: 패치`. 시연 상태는 안 바뀐다 (태그만 추가)
- `git ls-files | grep -iE '(^|/)\.env|keys\.json'` 가 비어 있는지 한 번 더 (비밀값 파일이 추적되지 않음)

**준비 2. GitHub 초대**: github.com/k7125/naru-ai → Settings → Collaborators → Add people → 동료 GitHub 계정, 같은 것을 **naru-nanoclaw** 에도.
- ⚠️ **개인 계정 저장소는 읽기 전용 초대가 없다** — 협업자는 push 도 할 수 있다 (읽기만 주려면 조직(Organization) 저장소여야 함). 이번 1명 시험은 동료에게 "push 하지 말 것"을 말해 두고, 끝나면 Collaborators 에서 Remove. 비공개 저장소의 main 브랜치 보호(rulesets)는 GitHub 유료 요금제에서만 된다
- 동료는 `install`·`update` 로 받기만 하고 커밋하지 않는다 (gitleaks 훅도 필요 없음)

**준비 3. 구글**: console.cloud.google.com → 프로젝트 **naru-ai** → API 및 서비스 → OAuth 동의 화면(대상) → **테스트 사용자**에 동료 구글 이메일 추가. 사용자 인증 정보 → 웹 클라이언트의 **클라이언트 ID** 와 **보안 비밀번호** (가려져 있으면 "Add secret"으로 새로 — 기존 것은 집 맥·회사 맥이 씀, 지우지 않음) → 동료에게 **Slack DM 말고** 따로(예: 사내 메신저 비밀 메시지, 받으면 지우게)

**준비 4. AI 키**: 동료가 유선랜이면 Gemini, Wi-Fi 면 Claude 도 됨.
- Claude: console.anthropic.com → API keys → **새 키 "naru-colleague"** (내 키를 그대로 주지 않음 — 나중에 이 키만 지움). Limits 에서 월 한도 확인
- Gemini: aistudio.google.com → API 키 만들기(같은 Tier 1 프로젝트) → 키 제한 Generative Language API 하나
- 받은 동료가 마법사에 붙여 넣으면 동료 맥 OneCLI 볼트에만 들어간다

**준비 5. 중계**: 콘솔 SSH 로 `sudo naru-relay-switch status` → `* corp` 이어야 동료가 회사 Slack "나루 비서"로 연결된다 (지금 corp)

### 회사 맥 리허설 (동료에게 보내기 전)

회사 맥은 이미 shared 라 공용 봇만 모드로 다시 설치해 보며 시간을 잰다. 개인봇 앱("나루-회사맥")은 이번 설치에서는 안 쓴다.

```bash
cd ~/naru-ai && node scripts/naru.ts update
node scripts/naru.ts uninstall                              # 목록만
node scripts/naru.ts uninstall --yes --all --keep-profile   # profile·repos.json·corp-ca.pem 은 남김 (그룹·DM·공용 봇 값은 profile 에서 뺌)
rm -rf ~/nanoclaw                                           # 나노클로 제거기가 남긴 checkout (끝에 안내됨)
node scripts/naru.ts profile set slackMode shared           # 리허설은 동료와 같은 모드로
node scripts/naru.ts install
```

- `--keep-profile` 이라 처음 질문은 건너뛰고 "이어서 설치"로 간다 (질문까지 재 보려면 `~/.naru/profile.json` 을 지우고)
- 캘린더 "나루 데모 2"·업무 레포 목록은 그대로 쓴다 → 캘린더 질문 없음
- 구글: n8n 데이터를 지웠으므로 클라이언트 ID·비밀번호를 다시 넣고 Sign in

### 결과 기록

| 항목 | 결과 | 메모 |
|---|---|---|
| install 코드 | 완료 (11/27, 11/28 보강) | `naru.ts install`, setup 28단계(11/28 cjk-fonts)(공용 봇 3·seed 추가, mcp 자동), n8n-api·onecli·prompt, uninstall `--keep-profile`, bootstrap-mac.sh, 시험 scripts 242개 |
| 준비 1~5 | |  |
| 회사 맥 리허설 | ✅ 설치·대화·일정 (11/28) | 걸린 시간: **약 20분** (회사 Wi-Fi, Gemini). 첫 DM 실패 2건(남은 OneCLI 볼트) → 키 다시 넣기·MCP 비밀값 다시 만들기·그룹 재시작 뒤 인사·오늘 일정 정상. 남은 확인: 회의 분석·아침 루틴·내 브리핑·충돌 카드 |

#### 리허설 뒤 고친 것 (11/28 밤, 담당자 의견 4가지)

| 의견 | 고친 것 |
|---|---|
| 공용 봇의 `연결` 대답에 `node scripts/naru.ts relay pair …` 안내는 이제 필요 없음 | 중계 문구: "나루 설치 화면의 "연결 코드" 질문에 이 코드를 붙여 넣어 주세요" (relay/src/router.ts — **VM 다시 배포 필요**, relay.md "다시 배포") |
| 레포 고르기에 stage 브랜치 레포가 안 보임, `ncms/ncms-admin-api`처럼 폴더 안 레포가 안 보임 | 동기화 브랜치에 `stage` 추가, 고른 폴더 **한 단계 안쪽**까지 찾음(node_modules·build 등 건너뜀), 레포 이름은 마지막 폴더 이름. 설치한 뒤 다시 고르기: `node scripts/naru.ts install repos` |
| 회의 분석 차트 한글 | 마법사 전에 나노클로 .env 에 `INSTALL_CJK_FONTS=true` (마법사 이미지 빌드에 글꼴 포함) + 새 자동 단계 `cjk-fonts`(이미지로 `fc-list :lang=ko` 확인 → 없으면 .env → `container/build.sh` → 그룹 재시작) → setup 28단계 |
| 오래 걸리는 단계에 로딩 표시 | 자동 단계 실행·나노클로 받기·자격 증명 넣기·나노클로 재시작·`안녕` 기다리기·시연 레포 받기에 한 줄 진행 표시(⠋ … (12초)), 터미널일 때만 |

#### 리허설에서 만난 것 (11/28, 회사 맥)

| 증상 | 원인 | 대처 |
|---|---|---|
| 첫 DM에 "Sorry, something went wrong…" — 컨테이너 로그 `API key not valid` (generativelanguage 400) | uninstall 뒤에도 **OneCLI 볼트가 남아**(예전 `Anthropic` 비밀값도 그대로) 예전 `OpenCode google` 값이 쓰임. 구글에 직접 물어본 새 키는 200 | `cd ~/nanoclaw && pnpm exec tsx setup/index.ts --step provider-auth opencode`로 키를 다시 → 그룹 재시작 → 대답 옴 |
| 고친 뒤에도 나루가 계속 같은 링크를 권함 | 같은 대화 세션이 앞선 "연결 안 됨" 답을 기억 | `ncl groups restart --id <그룹 id>` → 새 세션에서 정상 |
| "오늘 일정 알려줘"에 대답이 없다가, 나루가 OneCLI 앱 연결 링크(`127.0.0.1:10254/…connect=google-calendar`)를 줌 | 같은 이유: 남은 볼트의 `n8n-mcp` 비밀값(예전 설치의 N8N_MCP_TOKEN)이 지금 .env 와 달라 n8n MCP 가 거절 → 나루가 n8n 도구를 못 봄. install mcp 단계는 이름이 같으면 그대로 썼음 | 코드: mcp 단계가 같은 이름의 비밀값을 **지우고 새로 만듦**. uninstall 이 OneCLI 가 남았으면 지우는 명령을 안내. **OneCLI 앱 연결 링크는 누르지 않는다** (구글 캘린더 전체 권한을 나루에 직접 주게 됨 — n8n·"나루 데모"만 원칙) |
| 동료 설치 | | 걸린 시간·막힌 곳: |

#### 유선(HTTPS 검사)에서 이미지 빌드 실패 (12/1)

동료가 회사 유선랜에서 install → 나노클로 마법사가 `Container build failed exitCode=1` / `Couldn't build the sandbox`. corp-ca 는 잘 잡혔지만(`회사 인증서 ~/.naru/corp-ca.pem (26개)`) 그것은 **호스트 Node** 용이고, 에이전트 이미지 빌드 안의 `curl https://bun.sh/install`·`corepack prepare pnpm`·`npm install -g` 는 회사 인증서를 모른다(나노클로 Dockerfile·build.sh 에 추가 인증서를 넣는 자리가 없음). 동료 안내가 "Gemini 키는 유선에서도 돼요"라고 해서 유선에서 설치한 것.
- **확정 (동료 빌드 로그)**: `[stage-0 3/16] RUN curl -fsSL https://bun.sh/install …` → `curl: (60) SSL certificate problem: self-signed certificate in certificate chain`. (11/23 내 회사 맥은 유선에서 마법사를 돌렸지만 그때 기록은 호스트 Node `fetch failed`뿐 — 이미지 빌드는 그 뒤 Wi-Fi 에서였던 것으로 본다)
- nanoclaw 단계: 지금 망이 HTTPS 검사(인증서 없이 Node 접속 → 가로채기 오류)면 인증서를 꺼내 둔 뒤 **마법사를 띄우기 전에 멈추고** Wi-Fi 로 바꾸라고 안내(`INSPECTED_BUILD_MESSAGE`). profile 에 caCert 가 이미 있어도 인증서 없이 다시 재서 판단. 억지로: `NARU_ALLOW_INSPECTED_BUILD=1`
- 동료 안내: "설치는 꼭 회사 Wi-Fi", 이상할 때 한 줄, 마법사의 "debug with OpenCode?"(Gemini 면 이렇게 물음)도 No
- 설치 뒤 유선: Gemini 는 됨, Claude 는 안 됨(OneCLI 게이트웨이, 11/23)

**12/14 고침 — 이미지 빌드에 회사 인증서** (`scripts/naru/build-ca.ts`, 나노클로 패치 `scripts/naru/nanoclaw-patches/build-extra-ca.patch`):
- 패치: Dockerfile 의 패키지 설치(ca-certificates·curl) 뒤·bun 받기 앞에 `COPY naru-extra-ca/` → `update-ca-certificates`(curl 이 읽는 시스템 번들) → `ARG NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt`(bun install·corepack·npm·pnpm). **ARG 라 빌드 단계에만** 쓰이고 이미지 실행 환경 변수로는 안 남는다(실행 때 인증서는 OneCLI 가 정함). `container/naru-extra-ca/.gitignore` 가 넣은 인증서를 git 에서 빼서 나노클로 작업 트리는 깨끗하다. 인증서가 없으면 아무것도 바뀌지 않는다
- install(nanoclaw 단계): 마법사 전에 패치를 늘 적용·커밋하고, profile.caCert 가 있으면 `~/.naru/corp-ca.pem` 을 인증서 하나씩 `corp-ca-NN.crt` 로 나눠 넣는다. 넣었으면 HTTPS 검사 망이어도 멈추지 않고 마법사로 간다. 패치·인증서를 못 넣었을 때만 예전처럼 Wi-Fi 안내로 멈춤
- 이미 설치된 PC: `node scripts/naru.ts build-ca` (패치·커밋·upgrade-state set·인증서. 이미지 빌드·재시작은 안 함, `--dry-run`). 효과는 다음에 이미지를 다시 만들 때(cjk-fonts 의 `build.sh`, 나노클로 업데이트). doctor "이미지 빌드 인증서" 줄(회사 인증서를 쓰는 PC 만)
- 작업 공간에서 확인한 것: 가짜 HTTPS 검사(가짜 루트로 서명한 localhost)로 인증서 없으면 bun fetch·bun install·npm·corepack 이 모두 `UNABLE_TO_VERIFY_LEAF_SIGNATURE`/요청 오류, `NODE_EXTRA_CA_CERTS` 를 주면 모두 통과(404 까지 감), curl 은 `update-ca-certificates` 가 하위 폴더 `.crt` 를 시스템 번들에 넣은 뒤 통과. bun 1.4.4(이미지와 같은 판). 패치는 naru-nanoclaw main·naru-shared-v1 둘 다 적용됨
- 확인 전: 실제 회사 유선에서 이미지 빌드 끝까지(이 작업 공간에는 Docker 데몬이 없어 전체 빌드는 못 함). bun 다음의 다운로드(npm 레지스트리, agent-browser·claude-code postinstall)도 Node 라 같은 방법으로 덮일 것으로 봄. 나루가 쓰는 이미지를 안 건드리는 시험: `cd ~/nanoclaw/container && docker build -t naru-ca-test .` → 끝나면 `docker rmi naru-ca-test`
- 남는 것: 설치만 푼다. 설치 뒤 유선에서 Claude 는 계속 안 됨(OneCLI 게이트웨이)

#### 설치 공간 (12/1)

동료 설치가 나노클로 이미지 빌드 중 공간 부족으로 실패. 회사 맥 실측(설치 뒤, 12/1):

| 항목 | 크기 |
|---|---|
| `docker system df` 이미지 | 9.6GB (5개, 그중 6.1GB는 쓰지 않는 것 — `naru-snap-*` 스냅샷 태그·글꼴 넣기 전 이미지) |
| 빌드 캐시 | 7.2GB |
| 볼륨·컨테이너 | 0.2GB |
| `Docker.raw` 실제 크기 | 약 16GB (`ls -ls` 첫 칸 31854560 × 512바이트. 겉보기 460G는 Disk usage limit이라 실제 차지하는 공간이 아님) |
| `~/nanoclaw` | 0.25GB |

새 설치는 스냅샷 태그가 없어 이미지 약 6GB + 빌드 캐시 수 GB → **약 15GB**로 본다.
- preflight `디스크`(맥 남은 공간): ❌ 20GB 미만 / ⚠️ 30GB 미만 (전에는 10·20)
- preflight `Docker 디스크`(새): Docker 엔진이 응답하면 `docker run --rm --network none busybox:1.37 df -k /`로 Docker 안 남은 공간(Disk usage limit과 맥 공간 중 작은 쪽) → ❌ 15GB 미만 / ⚠️ 25GB 미만, 힌트는 Settings → VM resources → Advanced → Disk usage limit 또는 `docker system prune -a`
- `install`이 처음 질문 **전에** 둘을 재고 ❌면 할 일을 보여 주고 멈춤, 안내문에 "저장 공간: 약 15GB" 한 줄
- 설치 뒤 공간을 되찾으려면: `docker builder prune -f`(빌드 캐시, 다음 이미지 빌드가 느려질 뿐), 오래된 `naru-snap-*` 이미지 태그는 `docker image ls | grep naru-snap`으로 보고 필요 없는 것만 `docker image rm`(그 스냅샷으로 이미지 되돌리기를 못 하게 됨)

#### 실패 안내 한국어 (11/29)

11/29 새벽 회사 맥에서 DM이 다시 "Sorry, something went wrong…"만 옴 → 컨테이너 로그 `402 Your prepayment credits are depleted` (개인 Gemini Tier 1 선불 크레딧 소진). 영어 일반 문구만 와서 이유를 알 수 없었음 → 나노클로 에이전트 러너 패치 `scripts/naru/nanoclaw-patches/korean-failure-notice.patch`:

- 제공자 오류 본문으로 원인만 고르고 **고정 한국어 문구**를 보냄 (원문·주소는 채널에 안 나감): 크레딧 부족(402, Anthropic billing) / 키 오류(401·403·API key not valid) / 사용 한도(429) / 과부하(503·529) / 모델 없음(404) / 연결 실패(OneCLI 게이트웨이·502·ECONNREFUSED — "회사 유선망이면 Wi-Fi로") / 그 밖은 일반 문구. 어느 AI인지(Gemini·Claude)는 오류 본문으로 붙임
- `container/agent-runner/src/naru-failure-notice.ts`(+시험 4개) + `poll-loop.ts` 8줄. 러너 소스는 컨테이너에 읽기 전용으로 붙으므로 **이미지 재빌드 없이 그룹 재시작**으로 적용. upstream 시험 중 영어 문구를 그대로 비교하는 25개는 문구가 달라 실패(동작은 같음)
- 동료 설치(`install`, 공용 봇만): 나노클로를 받은 직후·마법사 전에 자동 적용·`naru:` 커밋
- doctor `실패 안내 한국어` 줄: 없으면 ⚠️와 적용 명령
- 예약 작업(아침 브리핑)은 나노클로가 원래 실패 안내를 보내지 않는다(작업 기록에만) — 그대로

이미 설치한 맥(집 맥·회사 맥)에 적용:

```bash
cd ~/nanoclaw
git apply ~/naru-ai/scripts/naru/nanoclaw-patches/korean-failure-notice.patch
git add -A container/agent-runner/src
git commit -qm "naru: 모델 실패 안내를 한국어로 (korean-failure-notice)"
pnpm exec tsx scripts/upgrade-state.ts set      # 다음 나노클로 재시작 때 tripwire 안 걸리게 (troubleshooting 21번)
~/nanoclaw/bin/ncl groups restart --id $(node -e "console.log(require(require('os').homedir()+'/.naru/profile.json').agentGroupId)")
cd ~/naru-ai && node scripts/naru.ts doctor --all | grep '실패 안내'   # ✅ 실패 안내 한국어
```

집 맥은 profile 이 없으므로 그룹 id 를 `~/nanoclaw/bin/ncl groups list` 에서 본다.

**덧패치 (12/11, troubleshooting 22)**: `korean-failure-notice-stall.patch` — OpenCode 실행기 멈춤(`event stream silent`)을 "같은 질문을 한 번 더 보내 주세요"로, 응답 대기 60초 → 180초(Gemini만). 첫 패치 위에 얹힌다. `install`은 둘 다 자동, 이미 설치한 맥은:

```bash
cd ~/nanoclaw
git apply ~/naru-ai/scripts/naru/nanoclaw-patches/korean-failure-notice-stall.patch
git add -A container/agent-runner/src
git commit -qm "naru: 실행기 멈춤 안내, 응답 대기 180초 (korean-failure-notice-stall)"
pnpm exec tsx scripts/upgrade-state.ts set
# 그룹 재시작 (위와 같음) → doctor --all 의 "실패 안내 한국어" ✅ …·응답 멈춤을 DM에 한국어로 알림
```

## S-3: 회사 맥북 설치 순서

### 명령은 어디서 치나

| 명령 | 실행 위치 |
|---|---|
| `node scripts/naru.ts …` (preflight, profile, setup, doctor, model, service …) | **naru-ai 저장소 맨 위** `~/naru-ai` (`scripts/…`가 상대 경로라서). 다른 데서 치려면 `node ~/naru-ai/scripts/naru.ts …` |
| `node scripts/briefing.ts …`, `scripts/demo-repos-setup.sh` | `~/naru-ai` |
| `npm run check-config`, `npm run sync` (naru-exec 확인) | `~/naru-ai/naru-exec` |
| `bash nanoclaw.sh`, `pnpm exec tsx …` (나노클로 마법사·프로바이더) | `~/nanoclaw` |
| `ncl …` | 어디서나 `~/nanoclaw/bin/ncl …` (setup 안내에 전체 경로로 나옴) |
| `onecli …` | 어디서나 (나노클로 설치가 PATH에 넣음) |
| 나노클로 clone | 어디서나: `git clone https://github.com/k7125/naru-nanoclaw.git ~/nanoclaw && git -C ~/nanoclaw checkout -b naru 9cceb160` |
| `brew`, `nvm`, `ssh -T`, `git clone` | 어디서나 |

### 집 맥에서 먼저: 나노클로를 개인 비공개 저장소로 (한 번)

회사 맥도 집 맥과 같은 나노클로 커밋(`config/versions.json`, 지금 `9cceb160`)으로 설치한다. 11/23 확인: 이 커밋은 **upstream(`https://github.com/nanocoai/nanoclaw.git`)에 없다**. upstream `df750f67`(11/10) 위에 집 맥 설치 마법사가 만든 로컬 커밋 2개가 얹혀 있다.

```
9cceb160 setup: apply add-opencode     ← 11/21 OpenCode 프로바이더 설치 (집 맥 로컬)
07aa37e9 setup: apply add-onecli       ← 11/12 설치 마법사 (집 맥 로컬)
df750f67 fix(onecli): warn when …      ← 여기까지 upstream main
```

그래서 GitHub에 **새 비공개 저장소** `naru-nanoclaw`를 만들어(포크 말고 빈 저장소, README·.gitignore 없이) 집 맥 나노클로를 올리고, 회사 맥은 거기서 받는다. CLAUDE.md "직접 수정이 생기면 개인 비공개 저장소로 push"와 같은 방식이다.

```bash
# 집 맥, ~/nanoclaw
git status --short | wc -l                # 커밋 안 된 변경 수 — 올리지 않는다 (doctor "바뀐 파일 14개", 회사 맥 Claude엔 필요 없음)
git remote add naru https://github.com/k7125/naru-nanoclaw.git
git push naru HEAD:refs/heads/main        # 커밋만 올라감 (.env*·groups/·data/·store/·logs/ 는 nanoclaw .gitignore 대상)
git push naru v2026.11.0-beta.1           # doctor 가 버전을 v… 태그로 읽음
git branch -r --contains HEAD             # 이제 naru/main 이 나와야 함
```

- push 전에 `git ls-files | grep -iE '(^|/)\.env|keys\.json|secret'`으로 비밀값 파일이 추적되고 있지 않은지 한 번 본다 (출력 없어야 정상. 코드 파일 이름에 secret이 들어간 것은 괜찮음)
- push가 `Repository not found`면 저장소를 아직 안 만들었거나 토큰이 그 저장소에 접근 못 함. `refusing to allow a Personal Access Token … without workflow scope`면 토큰에 workflow 권한이 없음 → `brew install gh && gh auth login -h github.com -p https -w -s workflow && gh auth setup-git` (또는 토큰에 workflow 추가). 새 저장소는 Settings → Actions → Disable actions (upstream CI가 돌지 않게)
- 회사 맥에서도 비공개 저장소를 받으려면 GitHub 인증이 필요하다 (`gh auth login` 후 `gh auth setup-git`, naru-ai clone과 같은 인증)
- upstream 쪽은 그대로(`origin` = nanocoai). 나중에 나노클로를 올릴 때는 집 맥에서 upstream을 받아 시험한 뒤 `naru`로 push하고 versions.json 고정값을 바꾼다
- 회사 맥에서 마법사가 그 위에 `setup: apply …` 커밋을 더 만들어도 된다: setup은 고정 커밋이 이력에 있으면 통과한다 (doctor 버전 줄은 "로컬 커밋 더 있음"으로 ⚠️일 수 있음)

### 순서

0. 준비 (한 번, 어디서나): Homebrew 도구, Node 22, Docker
   ```bash
   brew install git jq gitleaks pnpm gh
   ```
   **Node 22** — 집 맥과 같은 22 줄로 맞춘다 (nvm으로 따로 깔고, 원래 있던 Node는 지우지 않아도 됨)
   ```bash
   curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
   # 터미널을 닫고 새로 연다
   nvm install 22
   nvm alias default 22            # 새 터미널도 22
   node -v                         # v22.23.4 이상
   which node                      # ~/.nvm/versions/node/v22.…/bin/node
   ```
   - 왜 22인가: 나노클로 설치 마법사는 줄마다 최소값이 있다 (고정 커밋 기준 22.23.4 / 24.22.1 / 26.12.1). 예를 들어 26.3.0은 거절된다 (11/23 회사 맥). naru-exec 서비스·나노클로 서비스는 **설치할 때의 node 경로**로 등록되므로, 이후 `setup`·`bash nanoclaw.sh`도 `node -v`가 22인 터미널에서 한다
   - preflight가 이 규칙으로 확인한다 (26.12.1 이상·24.22.1 이상은 ⚠️, 그보다 낮으면 ❌)

   **Docker Desktop (Apple Silicon)** — 명령이 아니라 앱 설치
   1. docker.com → Docker Desktop → **Download for Mac – Apple Silicon** → .dmg 열어 Applications로 (또는 `brew install --cask docker`)
   2. Docker 앱을 한 번 실행 → Docker Subscription Service Agreement **Accept** → 고래 아이콘이 "running"이 될 때까지 기다림 (로그인은 안 해도 됨)
   3. Settings → **Advanced** → **CLI tools installation: System** → Apply → 맥 비밀번호 (4.89 이후 기본값은 User = `~/.docker/bin`이라 launchd 서비스가 docker를 못 찾음. 4.88 이하는 첫 실행 설치 창의 "Use recommended settings (requires password)"가 같은 일)
   4. Settings → **VM resources** → **Advanced** → **Memory limit** 4GB 이상 → Apply (4.88 이하: Resources → Advanced)
   5. Settings → General → "Start Docker Desktop when you sign in to your computer" 켜기 (재부팅 뒤 n8n·나루가 뜨게)
   6. 확인: `docker version` (Client·Server 둘 다 나와야 함), `docker compose version`, `ls -l /usr/local/bin/docker`
   - **라이선스**: Docker Desktop은 직원 250명 이상 **또는** 매출 1천만 달러 이상인 회사가 업무로 쓰면 유료 구독(Pro·Team·Business)이 필요하다. 회사에 Docker 구독(사내 라이선스)이 있는지 먼저 확인. 없으면 다른 엔진(Colima 등)은 나노클로·`host.docker.internal` 동작을 시험해 본 뒤에 정한다 (아직 미확인)
0-1. 개인 GitHub 로그인 (한 번, 어디서나): naru-ai·naru-nanoclaw·시연 레포가 모두 비공개라 clone 전에 필요하다
   ```bash
   gh auth login -h github.com -p https -w        # 브라우저에 8자리 코드 입력 → Authorize (k7125 계정)
   gh auth setup-git                              # git clone/fetch 가 gh 로그인을 쓰게
   gh auth status                                 # Logged in to github.com account k7125
   ```
   - 회사 맥이라 git에 회사 계정 자격 증명이 이미 있으면 그걸 먼저 쓸 수 있다. clone이 `Repository not found`면 `gh auth setup-git`을 다시 하고, 키체인 접근 앱에서 `github.com` 항목을 지운 뒤 다시 시도
   - 이 맥에서 naru-nanoclaw로 push할 일이 생기면 `gh auth refresh -h github.com -s workflow` (`.github/workflows` 때문에 workflow 권한 필요). clone만이면 필요 없음
1. 저장소: `git clone https://github.com/k7125/naru-ai.git ~/naru-ai && cd ~/naru-ai`. **이후 `node scripts/…`는 모두 `~/naru-ai`에서**
2. `node scripts/naru.ts preflight` → 필수 ❌ 없게
3. profile
   ```bash
   node scripts/naru.ts profile set name company-mac
   node scripts/naru.ts profile set provider claude
   node scripts/naru.ts profile set briefingTemplate developer   # (선택) 아침 브리핑 시작 템플릿 — 목록: node scripts/briefing.ts template list, 없으면 basic
   ```
3-1. **업무 레포(Bitbucket)를 쓸 때만** — setup 전에 해 둔다 (안 하면 setup이 시연 레포로 설정을 만들고 20번에서 시연 레포 clone을 안내함). 형식·각 항목 뜻은 위 "동기화 레포"
   ```bash
   mkdir -p ~/.naru && chmod 700 ~/.naru
   # ~/.naru/repos.json 작성 (root·repos.<이름>.dir·updateLocal·default)
   ssh -T git@bitbucket.org                       # SSH면 처음 한 번 (사내 서버면 그 주소)
   # root 아래에 레포 clone, updateLocal 브랜치는 한 번씩 checkout 해 두기 (로컬 브랜치가 없으면 건너뜀)
   node scripts/naru.ts profile set reposConfig ~/.naru/repos.json
   ```
   시연 레포를 쓸 거면 건너뛴다 (20번에서 `scripts/demo-repos-setup.sh k7125`)
4. `node scripts/naru.ts setup`을 되풀이: 사람 단계가 나오면 안내대로 하고 다시 `setup`. 22단계가 모두 ✅면 끝에 doctor --mcp
   - 9번(나노클로)에서 멈추면 — 개인 비공개 저장소에서 같은 커밋으로 받고 마법사 실행:
     ```bash
     git clone https://github.com/k7125/naru-nanoclaw.git ~/nanoclaw
     git -C ~/nanoclaw checkout -b naru 9cceb160
     cd ~/nanoclaw && bash nanoclaw.sh               # 런타임 Docker, Anthropic 키, Slack(이 PC 앱 토큰 2개), 에이전트 "나루"·폴더 naru
     cd ~/naru-ai && node scripts/naru.ts setup
     ```
   - 업무 레포면 20번이 `check-config`로 목록을 확인한다. 인증까지 보려면 `cd naru-exec && npm run sync` (fetch + ff만) → `cd ..`
5. Slack(이 PC 나루 앱 DM)에서 확인: "나루 안녕" → "오늘 일정 알려줘"(나루 데모 2) → "레포 동기화해줘"(업무 레포면 그 이름들, `dirty`·`diverged`는 건너뛰었다고 나와야 함) → "지금 아침 루틴 실행" → 나루 데모 2에 `[나루]` 일정과 겹치는 회의 만들기 → 1분 안에 버튼 카드
6. 회사 Gemini 키를 받으면: `cd ~/nanoclaw && pnpm exec tsx setup/index.ts --step provider-auth opencode` → `cd ~/naru-ai && node scripts/naru.ts model use gemini --model google/<모델 id>` → R1-3 G1~G8 (docs/gemini-provider.md)

- 집 맥과 동시에 켜 둬도 된다: 앱·캘린더·DM이 따로라 서로 알림이 섞이지 않는다. 같은 GitHub 시연 레포를 둘 다 동기화하는 것은 문제없다 (읽기·ff만)
- 회사 맥에서 저장소를 고쳐 커밋하면 집 맥은 `update`로 받는다 (IDE pull 말고)
- `~/.naru/`(profile·repos.json·naru-notify.json)는 저장소·snapshot 밖이다. 회사 맥에서 따로 보관

### 회사 맥 설치 중 만난 것 (11/23)

| 증상 | 원인 | 대처 |
|---|---|---|
| 마법사 sandbox 단계에서 `fetch failed`, Node 접속 시험이 `SELF_SIGNED_CERT_IN_CHAIN` | 회사 보안 장비가 HTTPS를 검사(회사 루트 인증서로 다시 서명). curl은 키체인을 봐서 통과, Node는 안 봄 | `security find-certificate -a -p /Library/Keychains/System.keychain > ~/.naru/corp-ca.pem` → 마법사 터미널에 `export NODE_EXTRA_CA_CERTS=~/.naru/corp-ca.pem`, 서비스에는 `launchctl setenv NODE_EXTRA_CA_CERTS "$HOME/.naru/corp-ca.pem"` → **setup corp-ca 단계가 영구화** (로그인 LaunchAgent, 나노클로 plist, n8n override). 검사 끄기(`NODE_TLS_REJECT_UNAUTHORIZED=0`)는 쓰지 않는다 |
| 서비스 로그 `Ignoring extra certs … No such file` | 위 pem 파일이 없음 | 다시 만들고 `grep -c "BEGIN CERTIFICATE"`로 1 이상 확인 |
| Echo hardened image 질문 | 포털 로그인(이메일 기록)으로 미리 만든 이미지 받기 | **No** — 이 맥에서 빌드 |
| "Yes, connect Slack"이 포털(one-click)로만 감 | 이 버전은 저장된 `SLACK_BOT_TOKEN`이 없으면 포털 경로 | Ctrl-C → `read -rs "T?xoxb: " && printf 'SLACK_BOT_TOKEN=%s\n' "$T" >> ~/nanoclaw/.env && unset T` → 다시 `bash nanoclaw.sh` → "Found an existing SLACK_BOT_TOKEN … Use it?" Yes → 직접 넣는 화면 |
| "Want to debug this with Claude?" | 마법사 오류 | **No** → `logs/setup.log`, `logs/setup-steps/` 마지막 파일, `logs/nanoclaw.error.log` |
| `spawnSync docker ENOENT`, Container runtime failed | Docker Desktop이 CLI를 `~/.docker/bin`에만 둠 → launchd 서비스 PATH에 없음 | Docker Desktop → Settings → Advanced → **CLI tools installation: System** → Apply·비밀번호 → `/usr/local/bin/docker` 생김 |
| 서비스가 바로 안 뜸 "Circuit breaker: delaying startup" | 연속 실패 기록 | 최대 5분 기다리면 다시 시도, 정상으로 한 번 뜨면 풀림 |
| 유선랜에서만 DM 대답 없음, onecli 로그 `invalid peer certificate: UnknownIssuer` (발급자 = 사내 CA) | 유선망만 HTTPS 검사. **OneCLI 게이트웨이는 내장 공개 인증서(webpki-roots)만 믿고 회사 인증서를 넣을 방법이 없음** (onecli main 11/09 소스 확인, 검사 끄기 옵션 `GATEWAY_SKIP_VERIFY_HOSTS`·`GATEWAY_DANGER_ACCEPT_INVALID_CERTS`만 있음) | **B(11/23 결정)**: 시험할 때는 유선을 끄고 회사 Wi-Fi로. **A**: IT에 Claude API 주소 예외 요청. 회사 제공 Gemini는 유선에서도 돼야 함 → 11/23 유선 확인: Gemini는 게이트웨이 통과 가능, Claude는 막힘. 검사 끄기(D)는 쓰지 않음 |
| 다른 Slack 계정 DM에 "polite decline" 알림 | 회사 맥 Slack 로그인 계정(회사 계정)이 owner(`U0CG6C8LUD7`)와 다름 | 회사 맥은 회사 계정을 owner로 (B): `ncl roles grant --user slack:U… --role owner`, 그 DM `messaging-groups update … --unknown-sender-policy strict`, `wirings create … --sender-scope known` → 대답 확인 뒤 개인 계정 `roles revoke`·`wirings delete`, `profile set slackOwnerId U…(회사 계정)` |
| 그룹 폴더가 `dm-with-unnamed` | 새 마법사의 폴더 이름 규칙 | 폴더는 그대로 두고 profile `groupFolder`로 (setup 10번이 자동으로) |
| `wirings create … --session-mode per-thread` 오류 "requires honored thread ids" | Slack DM은 기본적으로 스레드를 안 씀 | 마법사가 만든 연결과 같게 `--threads true` 추가 |
| naru-exec 서비스 "응답 연결 안 됨", 로그 `root 폴더가 없음` | 레포 목록의 root·clone이 아직 없음 (naru-exec는 목록 검사가 틀리면 뜨지 않음) | 레포 단계를 서비스 앞으로 옮김 (11/23). 시연 `demo-repos-setup.sh k7125` 또는 업무 레포 clone 후 다시 setup |
| setup 11번 "나루 그룹에 연결된 Slack DM이 2개" | DM이 둘 다 나루에 연결됨 | 하나만 남기고(`wirings delete`) 다시 setup. 연결 안 된 DM은 자동으로 무시 |

## Windows (WSL2) — S-4 (11/30 코드, 실제 PC 확인 전)

> **상태**: 관리 명령(`naru.ts` install·setup·doctor·service·snapshot·rollback·update·model·uninstall·preflight)이 리눅스·WSL2 분기를 갖췄다. 맥 시험 248개 + 리눅스 분기 시험 18개 통과. **실제 Windows PC에서 돌려 본 적은 없다** (S-5, 예선 뒤 — 결선 진출 시). 맥 동작은 바꾸지 않았다: 맥에서는 예전과 같은 명령(launchctl·plist·키체인)을 그대로 부른다.

### 구성 (권장 하나만)

| 부분 | Windows (WSL2) | 맥과 비교 |
|---|---|---|
| 리눅스 | WSL2 **Ubuntu 24.04**, `/etc/wsl.conf` `[boot] systemd=true` | — |
| 저장소·나노클로 | WSL 리눅스 홈(`~/naru-ai`, `~/nanoclaw`). `/mnt/c` 금지 (느리고 권한·줄바꿈이 다름, preflight가 막음) | 같음 |
| Docker | **Windows의 Docker Desktop (WSL2 백엔드) + WSL integration 켜기** | 맥과 같은 Docker Desktop |
| 네트워크 | `%UserProfile%\.wslconfig` `[wsl2] networkingMode=mirrored` | 맥은 필요 없음 |
| naru-exec 상시 서비스 | systemd 사용자 유닛 `~/.config/systemd/user/naru-ai-naru-exec.service` (`systemctl --user`), 로그 `~/.local/state/naru-ai/` | 맥은 LaunchAgent, 로그 `~/Library/Logs/naru-ai/` |
| 나노클로 서비스 | 마법사가 만드는 systemd 사용자 유닛 `nanoclaw-v2-<slug>.service` (upstream `setup/service.ts`) | 맥은 `com.nanoclaw-v2-<slug>` LaunchAgent |
| 회사 인증서(corp-ca) | Windows 인증서 저장소(루트)를 PowerShell로 꺼내 `~/.naru/corp-ca.pem` → `~/.config/environment.d/naru-ca.conf` + 나노클로 유닛 drop-in + n8n override | 맥은 키체인 → LaunchAgent + 나노클로 plist + n8n override |
| 클립보드 안내 | `clip.exe` | `pbcopy` |

**왜 mirrored + Docker Desktop인가**: naru-exec는 보안 원칙대로 127.0.0.1에만 붙는다. 맥에서는 Docker Desktop이 컨테이너의 `host.docker.internal` → 맥의 127.0.0.1로 이어 줘서 n8n이 naru-exec에 닿는다. WSL2에서도 Docker Desktop은 `host.docker.internal`을 Windows 쪽 127.0.0.1로 잇고, mirrored 모드면 Windows와 WSL의 127.0.0.1이 같아진다 → 맥과 같은 길. 배포판 안에 docker-ce를 깔면 `host.docker.internal`이 docker0 주소(172.17.0.1)라 127.0.0.1의 naru-exec에 닿지 않는다 — naru-exec를 0.0.0.0에 붙이는 것은 보안 원칙에 어긋나서 이 구성은 쓰지 않는다 (preflight가 "Docker 종류" ⚠️로 알림). doctor는 리눅스에서만 **"n8n → naru-exec"** 줄로 컨테이너 안에서 실제로 닿는지(401) 본다.

### 순서 (S-5 때 이대로)

```powershell
# Windows PowerShell (관리자 아님, 한 번)
wsl --install -d Ubuntu-24.04        # 재부팅을 물으면 재부팅. 이미 있으면: wsl --update
# Docker Desktop 설치 → Settings → General "Use the WSL 2 based engine"
#                     → Settings → VM resources → WSL integration → Ubuntu-24.04 켜기 (4.88 이하: Resources → WSL integration)
#                     → Settings → General "Start Docker Desktop when you sign in to your computer"
```

```bash
# Ubuntu 창
git clone https://github.com/k7125/naru-ai.git ~/naru-ai     # gh 가 아직 없으면 bootstrap 뒤에 clone 해도 됨
bash ~/naru-ai/scripts/bootstrap-wsl.sh
#   1. systemd 켜기 → 바꿨으면 "wsl --shutdown 뒤 다시" 하고 멈춤 (PowerShell 에서 wsl --shutdown, Ubuntu 다시 열고 다시 실행)
#   2. .wslconfig 에 networkingMode=mirrored → 바꿨으면 같은 식으로 멈춤
#   3. apt: git curl jq unzip ca-certificates fonts-noto-cjk + gh / 4. Node 22(nvm)·pnpm / 5. Docker Desktop 응답
#   6. linger / 7. gh 로그인
cd ~/naru-ai && node scripts/naru.ts preflight      # systemd·저장소 위치·WSL 네트워크·Docker 종류 줄이 ✅ 인지
node scripts/naru.ts install                          # 맥과 같은 질문·단계 (나노클로 마법사도 리눅스에서 그대로)
node scripts/naru.ts doctor --mcp                     # "n8n → naru-exec" ✅ 가 핵심
```

### 맥과 다른 명령

| 하는 일 | macOS | Windows (WSL2) |
|---|---|---|
| naru-exec 상태·재시작 | `node scripts/naru.ts service status\|restart` (같음) | 같음 (안에서 `systemctl --user`) |
| naru-exec 로그 | `tail ~/Library/Logs/naru-ai/naru-exec.err.log` | `tail ~/.local/state/naru-ai/naru-exec.err.log` 또는 `journalctl --user -u naru-ai-naru-exec -n 50` |
| 나노클로 재시작 | `launchctl kickstart -k gui/$(id -u)/com.nanoclaw-v2-…` | `systemctl --user restart nanoclaw-v2-….service` |
| 나노클로 서비스 이름 찾기 | `launchctl list \| grep nanoclaw` | `systemctl --user list-unit-files 'nanoclaw*'` |
| 토큰을 화면에 안 띄우고 복사 | `… \| pbcopy` | `… \| clip.exe` |

### 아직 모르는 것 (S-5에서 확인)

- mirrored 모드에서 Docker Desktop 컨테이너 → `host.docker.internal:8790` → WSL의 127.0.0.1 naru-exec 가 실제로 닿는지 (doctor "n8n → naru-exec"). 안 되면 대안: Windows 방화벽 Hyper-V 규칙, 또는 naru-exec 바인딩 주소를 설정으로 (보안 검토 필요)
- 나노클로 에이전트 컨테이너 → OneCLI 게이트웨이 → n8n MCP(`host.docker.internal:5678`) 경로 (나노클로는 리눅스에서 `--add-host=host.docker.internal:host-gateway` 를 붙임 — Docker Desktop이면 같은 곳)
- WSL 이 꺼지는 문제: Windows 는 WSL 창을 모두 닫고 잠시 지나면 WSL VM 을 끈다 (systemd 서비스가 있어도). 08:30 브리핑을 받으려면 Ubuntu 창을 열어 두거나 작업 스케줄러에 "로그온할 때 `wsl.exe -d Ubuntu-24.04 --exec /bin/true`"(+ 필요하면 `.wslconfig` `vmIdleTimeout`). 맥의 잠자기(pmset)와 같은 종류의 과제 — 결선 진출 시
- 회사 PC면 Windows 인증서 저장소 내보내기(PowerShell)가 회사 정책으로 막히는지

## 지우기: 설치 시험한 PC에서 (11/23)

```bash
cd ~/naru-ai
node scripts/naru.ts uninstall              # 지울 것·남길 것 목록만 (아무것도 안 바뀜)
node scripts/naru.ts uninstall --yes        # 실제로 지움
node scripts/naru.ts uninstall --yes --all  # + n8n 데이터 볼륨·이미지, ~/naru-backups, ~/naru-demo-repos
```

- **집 맥에서는 돌지 않는다**: profile에 `name`이 없으면 멈춘다 (setup과 같은 안전장치)
- 순서: naru-exec 서비스 내리기(bootout·plist) → n8n `docker compose down`(`--all`이면 `-v --rmi all`) → **나노클로 자체 제거기** `bash nanoclaw.sh --uninstall` (나노클로가 서비스·에이전트 컨테이너·이미지·ncl·OneCLI·데이터를 묶음별로 묻고 지움, 이 터미널에서 답함) → snapshot이 남긴 에이전트 이미지 태그 → 로그 폴더 → (`--all`) 백업·시연 레포 → `~/.naru`(맨 마지막)
- **지우지 않는 것**: 업무 레포(`reposConfig`의 root), 지금 실행 중인 `~/naru-ai`, 나노클로 checkout 폴더 → 끝에 `rm -rf` 명령만 보여 준다. 기본 실행에서는 n8n 데이터 볼륨·백업·시연 레포도 남긴다
- 나노클로 제거기가 지울 것 미리 보기: `cd ~/nanoclaw && bash nanoclaw.sh --uninstall --dry-run`
- 밖에 남는 것 (손으로): 이 PC용 Slack 앱 Delete App, "나루 데모 2" 캘린더 삭제, 이 PC용으로 만든 API 키 삭제, `gh auth logout`. **구글 계정의 앱 권한(naru-ai)은 철회하지 않는다** (집 맥도 같은 OAuth 앱)
- Docker Desktop·Homebrew 도구·Node(nvm)는 지우지 않는다 (다른 용도로도 쓰므로)

## 결과 기록

| 항목 | 결과 | 메모 |
|---|---|---|
| S-1 집 맥 (profile 없음 = 그대로) | 완료 (11/22) | update로 받음, profile 없음·sync unchanged·doctor --mcp ✅·preflight 필수 주소 ✅ (프록시 환경 변수 없음 = 바로 나감) |
| 회사 맥 사전 확인 | 완료 (11/22) | Apple Silicon M4, Claude API 접속 가능, Docker Desktop 설치 가능 |
| S-2 코드 | 완료 (11/22) | `setup`(22단계)·`model use`·profile provider/geminiModel·doctor 비교, 시험 12개(scripts 169개) |
| 동기화 레포 선택 코드 | 완료 (11/22) | profile `reposConfig`, setup 13·20번, naru-exec `commitSubjects`·`~/` 경로, doctor "동기화 레포" 줄. 시험 scripts 173개, naru-exec 77개 |
| **S-3 회사 맥 설치** | **완료 (11/23)** | M4, profile company-mac·claude·나루 데모 2·시연 레포. setup 23단계 모두 ✅, doctor --mcp ✅(나노클로 버전 ⚠️ = 마법사 커밋 3개 → doctor 고침). Slack(회사 계정 DM) 확인: 나루 안녕·오늘 일정(나루 데모 2)·레포 동기화·아침 루틴 수동 실행·충돌 버튼 카드 → [옮겨줘] 모두 정상. 회사 맥 owner는 회사 계정(집 맥은 개인 계정), 그룹 폴더 `dm-with-unnamed`, 회사 HTTPS 검사 → `caCert` 적용 |
| S-3 중 고친 것 | 완료 (11/23) | Node 판정(마법사 최소값), n8n 소유자 확인 기다림·`setup done n8n-owner`, 나노클로 개인 저장소 clone·고정 커밋이 조상이면 통과, corp-ca 단계(LaunchAgent·나노클로 plist·n8n override), 그룹 id 새 형식, `groupFolder`, DM은 wiring 기준, 레포 단계를 서비스 앞으로, 자격 증명 0개 처리·Slack/구글 안내, 게시 여러 바퀴(하위 워크플로 순서), 식단표 PNG 자동 생성, doctor 마법사 커밋 정상 처리. 시험 scripts 191개 |
| uninstall 코드 | 완료 (11/23) | `naru.ts uninstall [--yes] [--all]` (목록만이 기본, 집 맥 거부, 업무 레포·저장소·나노클로 폴더는 안전 확인으로 제외, 나노클로는 자체 제거기). preflight Node 판정을 나노클로 마법사 최소값으로. 시험 scripts 180개 |
| 나노클로 개인 비공개 저장소 | 완료 (11/23) | 고정 커밋 9cceb160 = upstream df750f67 + 집 맥 로컬 커밋 2개(apply add-onecli·add-opencode)라 upstream에 없음 → `k7125/naru-nanoclaw`(비공개, 빈 저장소)에 main·태그 v2026.11.0-beta.1 push. 막힌 것: 저장소 없음 → Repository not found, 토큰에 workflow 권한 없음 → `.github/workflows` 때문에 거절 (gh 설치·`-s workflow` 로그인 또는 토큰 권한 추가로 해결) |
| S-2 집 맥 (setup 멈춤·status·model show·doctor) | 완료 (11/22) | status: 운영에 필요한 줄(n8n·naru-exec·자격 증명 4개·워크플로 15개/게시 14개·브리핑·나노클로 같은 커밋) ✅, 새 PC용 profile 줄(name·캘린더·앱·그룹·DM·모델·알림 설정·데이터 테이블·MCP 기록)은 ⬜ = 정상. model show: profile·그룹 claude, OpenCode 본 3.8-flash/보조 3.7-flash ⚠️(R1-3 흔적, 그룹이 claude라 영향 없음). doctor --mcp 모두 ✅ |
