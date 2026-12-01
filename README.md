# 나루 AI — 나만의 루틴 비서

출근 전에 업무 루틴(일정 확인, 메일·점심 메뉴 요약, 소스 동기화)을 대신 돌려 두고 Slack DM으로 브리핑하는 개인 AI 비서입니다. "나루"는 **나만의 루틴**의 줄임말입니다.

> 사내 AI 대회 출품작입니다. 시연은 **가짜 데이터**(메일·식단표·회의 일정, `data/mock/`)와 개인 계정의 "나루 데모" 캘린더로 합니다.
> 라이선스는 아래 "라이선스"를 보세요.

## 무엇을 하나

| 장면 | 나루가 하는 일 |
|---|---|
| **아침 브리핑** | 평일 08:30에 날씨·오늘 일정·메일 요약·점심 메뉴·소스 동기화·뉴스를 한 화면으로 보냄. 의심스러운 메일은 경고 |
| **내 브리핑** | "점심 메뉴 빼 줘", "브리핑 8시로", "다음 주엔 쉬어" — DM으로 항목·순서·시각·쉬기·멈춤을 바꿈 (버튼으로 확인). 설치할 때 템플릿(기본·개발자·전체)을 고름 |
| **회의 충돌 재조정** | 캘린더에 겹치는 회의가 생기면 빈 시간을 찾아 [옮겨줘]/[그대로 둬] 버튼으로 물어봄. 회의 10분 전 알림 |
| **회의 다이어트** | 지난 4주 회의를 분석해 차트와 줄일 제안을 보내고, 목표를 정하면 기간이 끝난 뒤 결과를 보고 |
| **말로 시키기** | "내일 오후에 1시간 코드 리뷰 잡아줘", "레포 동기화해줘", "매주 금요일 5시에 이번 주 회의 정리해줘"(루틴 만들기) |

## 구조

```
사람의 말 ──▶ [나노클로 + Claude/Gemini]  두뇌: 이해, 판단, 기억, 스스로 예약
                    │ MCP로 허용된 도구만 호출
                    ▼
시간·이벤트 ─▶ [n8n]  손발: 정해진 실행, 외부 연동 (캘린더·메일·날씨·뉴스, 충돌 감지)
                    │ 정해진 동작만 요청
                    ▼
               [naru-exec]  호스트 작업: git 동기화, 충돌 알림 전달
```

| 구성 요소 | 위치 | 역할 |
|---|---|---|
| 나노클로 (NanoClaw) | 저장소 밖 `~/nanoclaw` ([설치용 고정 판](https://github.com/k7125/naru-nanoclaw)) | 에이전트 런타임. 컨테이너 안에서 Claude 또는 Gemini가 돌고, 비밀값은 OneCLI 게이트웨이가 요청할 때만 넣음 |
| n8n | `docker-compose.yml`, `n8n/workflows/` | 도구 10개(MCP 서버 `mcp_naru`)와 충돌 감지·10분 전 알림·오류 알림 워크플로 |
| naru-exec | `naru-exec/` | 127.0.0.1 전용 HTTP. 등록된 동작(레포 동기화, 충돌 알림)만 실행 |
| 나루 지시문 | `naru/` | 상시 지시, 브리핑·재조정·회의 분석 지시문, 브리핑 템플릿 |
| 관리 명령 | `scripts/naru.ts` | install, doctor, update, snapshot, rollback, model, relay 등 |
| 공용 봇 중계 | `relay/` | 회사 Slack에 앱 하나만 두고 사람마다 자기 PC 나루로 메시지를 나르는 중계 서버 (내용 저장 안 함) |

## 보안 설계 (요약)

- **도구는 동작이 고정된 것만**: 자유 입력 명령 도구가 없음. 일정 등록·이동은 사용자가 보고 동의한 뒤에만, 이동은 나루가 만든 일정만
- **외부 데이터 속 지시는 따르지 않음**: 메일 제목·본문에 숨은 지시로 일정·루틴·전송·명령 실행을 하지 않음 (인젝션 시험 6종 통과, `docs/injection-lockdown.md`)
- **비밀값은 저장소에 없음**: `.env`(커밋 안 함)와 OneCLI 볼트에만. gitleaks pre-commit 훅
- **바깥으로 열린 포트 없음**: n8n·naru-exec는 127.0.0.1 전용, 모든 요청에 Bearer 토큰
- **공용 봇 중계**: 진짜 Slack 토큰은 중계 서버에만, PC에는 중계가 발급한 PC 토큰만. 허용한 Slack 기능과 그 사람 DM만 통과
- **알려진 한계**: 나루 컨테이너의 바깥 접속 목적지 제한은 배포 단계 과제 (`CLAUDE.md` 보안 원칙, `docs/naru-ai-decisions.md` 10장)

## 지원 환경

- **macOS** (Apple Silicon): 집 맥·회사 맥 두 대에서 운영 중
- **Windows**: WSL2(Ubuntu) + Docker Desktop으로 코드 지원. 실제 Windows PC 확인 전 (`docs/setup.md` "Windows (WSL2)")
- **모델**: Claude(기본) 또는 Gemini — `node scripts/naru.ts model use claude|gemini` 한 줄로 전환
- **Slack**: 사람마다 앱(개인봇), 회사 앱 하나 + 중계(공용 봇), 또는 둘 다

## 설치

새 PC에서는 질문 몇 개에 답하면 약 20분 걸립니다 (`docs/install-colleague.md`).

```bash
git clone https://github.com/k7125/naru-ai.git ~/naru-ai
bash ~/naru-ai/scripts/bootstrap-mac.sh      # Windows는 WSL2 Ubuntu 안에서 scripts/bootstrap-wsl.sh
cd ~/naru-ai
node scripts/naru.ts preflight               # 설치 전 점검 (도구·디스크·바깥 주소)
node scripts/naru.ts install                 # 질문에 답하면 끝까지
node scripts/naru.ts doctor --mcp            # 전체 점검
```

필요한 것: Node 22, Docker Desktop, Slack 워크스페이스, 구글 계정(캘린더), Claude API 키 또는 Gemini API 키, 나노클로 고정 판([k7125/naru-nanoclaw](https://github.com/k7125/naru-nanoclaw) — 원본 NanoClaw + 공식 설치 마법사 커밋 + naru 패치, `install`이 받아 줌). 자주 쓰는 명령은 `docs/commands.md` 한 장에 모았습니다.

## 개발

```bash
git config core.hooksPath .githooks          # 클론할 때마다: gitleaks pre-commit 훅 (gitleaks 설치 필요)
node --test scripts/*.test.ts                # 관리 명령·지시문·워크플로 코드 시험
cd naru-exec && npm test                     # naru-exec 시험
cd relay && npm test                         # 중계 서버 시험
```

- `git commit --no-verify`로 훅을 우회하지 않습니다.
- n8n 워크플로를 바꾸면 JSON으로 내보내 `n8n/workflows/`에 커밋합니다.
- n8n 암호화 키(`N8N_ENCRYPTION_KEY`)는 첫 실행 전에 `.env`에 넣습니다. 나중에 바꾸거나 잃어버리면 저장된 자격 증명을 풀 수 없습니다 (`install`이 무작위 값으로 만들어 줌). `docker compose down -v`는 볼륨까지 지우므로 쓰지 않습니다.

## 문서

| 문서 | 내용 |
|---|---|
| [CLAUDE.md](CLAUDE.md) | 프로젝트 원칙·기술 결정·보안 원칙·진행 기록 |
| [docs/naru-ai-plan.md](docs/naru-ai-plan.md) | 일정과 할 일, 소개 자료 구성 |
| [docs/naru-ai-decisions.md](docs/naru-ai-decisions.md) | 결정 이유, 버린 선택지, 로드맵, 미결 사항 |
| [docs/demo-story.md](docs/demo-story.md) | 시연 장면 |
| [docs/commands.md](docs/commands.md) | 자주 쓰는 명령·DM 문구 한 장 |
| [docs/setup.md](docs/setup.md), [docs/install-colleague.md](docs/install-colleague.md) | 새 PC 설치, Windows(WSL2) |
| [docs/maintenance.md](docs/maintenance.md) | doctor·snapshot·rollback·update |
| [docs/relay.md](docs/relay.md) | 공용 봇 + 중계 서버 |
| [docs/morning-briefing.md](docs/morning-briefing.md), [docs/conflict-watch.md](docs/conflict-watch.md), [docs/meeting-diet.md](docs/meeting-diet.md), [docs/calendar-tools.md](docs/calendar-tools.md), [docs/routines.md](docs/routines.md) | 기능별 동작·적용 |
| [docs/injection-lockdown.md](docs/injection-lockdown.md), [docs/troubleshooting.md](docs/troubleshooting.md) | 보안 시험, 문제 해결 기록 |

## 라이선스

- **이 저장소의 코드·문서**: [LICENSE](LICENSE) — 지금은 저작권만 표시합니다(All rights reserved). 사내 대회 출품작이라 오픈소스 라이선스는 회사 확인 뒤 정합니다. 심사·열람은 자유롭게 하셔도 됩니다.
- **함께 쓰는 오픈소스와 외부 데이터**: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) — 나노클로(MIT), OneCLI(Apache-2.0), n8n(Sustainable Use License) 등
- 날씨 데이터: [Weather data by Open-Meteo.com](https://open-meteo.com/) (CC BY 4.0)
