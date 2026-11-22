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
| `name` | — | 이 PC 이름 (예: company-mac) |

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
| S-4 | 리눅스(WSL2) 지원: naru-exec 서비스를 systemd 사용자 유닛으로, doctor·snapshot의 launchctl 부분을 OS별로 |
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

## 결과 기록

| 항목 | 결과 | 메모 |
|---|---|---|
| S-1 집 맥 (profile 없음 = 그대로) | 완료 (11/22) | update로 받음, profile 없음·sync unchanged·doctor --mcp ✅·preflight 필수 주소 ✅ (프록시 환경 변수 없음 = 바로 나감) |
| 회사 맥 사전 확인 | 완료 (11/22) | Apple Silicon M4, Claude API 접속 가능, Docker Desktop 설치 가능 |
