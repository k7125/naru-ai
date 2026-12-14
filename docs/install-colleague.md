# 나루 설치 안내 (동료용, macOS)

나루는 출근 전에 일정·메일·소스 동기화를 챙겨서 회사 Slack으로 아침 브리핑을 보내 주는 개인 AI 비서예요. 이름은 **나만의 루틴**의 줄임말이에요.
이 문서대로 하면 **30분쯤** 걸려요. 대부분은 기다리는 시간이고, 손으로 할 일은 질문에 답하기·키 붙여 넣기·Slack에 한두 마디 보내기·구글 로그인 한 번이에요.

> 이 PC 안에서만 도는 비서예요. 메일·식단표는 **시연용 가짜 데이터**이고, 캘린더는 새로 만드는 "나루 데모" 캘린더만 봐요 (원래 쓰던 캘린더는 안 건드려요).

## 받아야 하는 것 (담당자가 따로 보내 줌)

| 받는 것 | 어디에 씀 |
|---|---|
| GitHub 초대 (12/1부터 두 저장소 모두 공개라 **없어도 받을 수 있음**) | 설치 파일 받기 — 초대를 받았다면 메일·GitHub 알림에서 **Accept**. 받기만 하고 **push 는 하지 말아 주세요** |
| AI 키 1개 (Anthropic `sk-ant-…` 또는 Gemini) | 나노클로 설치 마법사에 붙여 넣기 |
| 구글 OAuth 클라이언트 ID·비밀번호 | n8n 구글 캘린더 연결 |
| (담당자가 내 구글 이메일을 테스트 사용자로 추가했는지) | 구글 로그인이 막히지 않게 |

키·비밀번호는 **채팅·문서에 붙여 두지 말고**, 설치 중에 터미널에 붙여 넣은 뒤 받은 메시지는 지워 주세요.

## 준비: 회사 맥에서

- **Wi-Fi**: 설치는 **회사 Wi-Fi**를 권해요 (유선 케이블·랜 어댑터는 빼고). 회사 유선랜은 HTTPS 검사 때문에 나노클로 이미지 빌드가 실패했는데(`Couldn't build the sandbox`), 12/14부터 install이 회사 인증서를 이미지 빌드에 넣어 유선에서도 되게 고쳤어요(유선 설치는 아직 확인 전). 설치가 끝난 뒤에는 Gemini 키면 유선에서도 되고, Claude 키면 Wi-Fi에서만 돼요.
- **Docker Desktop**: docker.com → **Docker Desktop for Mac with Apple silicon** 내려받기 → `Docker.dmg`를 열어 Docker 아이콘을 **Applications**로 끌기 → Applications에서 Docker 실행 → **Docker Subscription Service Agreement**에서 **Accept** (Docker 계정 로그인은 안 해도 돼요) → 메뉴 막대의 고래 아이콘이 Running이 될 때까지 기다리기
  - 최신 판(4.89 이후)은 설치할 때 비밀번호를 묻지 않고, docker 명령을 내 폴더(`~/.docker/bin`)에만 둬요. 나루 서비스가 docker를 찾을 수 있게 **아래 첫 줄은 꼭** 바꿔 주세요. 설정 화면은 고래 아이콘 → **Settings**, 또는 Docker Desktop 창 오른쪽 위의 톱니바퀴로 열어요.
  - **Advanced** → **CLI tools installation: System** → **Apply** → 맥 비밀번호 입력 (꼭)
  - **VM resources** → **Advanced** → **Memory limit**를 **4GB 이상**으로 → **Apply**
  - **General** → **Start Docker Desktop when you sign in to your computer** 켜기 → **Apply**
  - 예전 판(4.88 이하)은 첫 실행 때 설치 창이 떠요. **Use recommended settings (requires password)** → **Finish** → 비밀번호를 넣으면 CLI tools가 System으로 들어가요. 이 판은 메모리가 **Resources** → **Advanced**에 있어요
  - 회사 업무용 Docker Desktop은 라이선스가 필요할 수 있어요 (사내 구독 확인)
- **저장 공간**: 설치에 **약 15GB**를 써요 (대부분 Docker 이미지·빌드 캐시). 맥 남은 공간이 **30GB 이상**이면 좋아요 — 사과 메뉴 → 시스템 설정 → 일반 → 저장 공간에서 확인. 설치를 시작하면 맥과 Docker 안 남은 공간을 먼저 재고, 모자라면 질문 전에 멈춰요
- **Homebrew**: 터미널에서 `brew -v`가 안 되면
  ```bash
  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
  ```
  끝에 나오는 "Next steps" 두 줄(`echo … >> ~/.zprofile`, `eval …`)까지 실행

## 1단계: 저장소 받기 (5분)

```bash
brew install gh
gh auth login -h github.com -p https -w     # 브라우저에 8자리 코드 → Authorize (초대받은 GitHub 계정)
gh auth setup-git
gh repo clone k7125/naru-ai ~/naru-ai
bash ~/naru-ai/scripts/bootstrap-mac.sh
```

`bootstrap-mac.sh`가 git·jq·pnpm, Node 22, Docker 상태, GitHub 접근을 확인하고 없는 것만 깔아요. 원래 쓰던 Node는 그대로 둬요.

예상 결과 (끝부분):
```
4. GitHub 로그인 (비공개 저장소 naru-ai·naru-nanoclaw)
  ✅ gh 로그인됨 (내아이디)
  ✅ naru-nanoclaw 접근 가능

준비 끝
  다음 (Node 22 가 잡힌 새 터미널에서):
    cd /Users/나/naru-ai && node scripts/naru.ts install
```

| 이렇게 나오면 | 할 것 |
|---|---|
| `⛔ Docker Desktop 이 없습니다` | 위 "준비"의 Docker Desktop 설치 → 다시 |
| `⚠️ k7125/naru-nanoclaw 에 접근이 안 됩니다` | GitHub 초대 메일에서 Accept → 다시 |
| `⚠️ /usr/local/bin/docker 가 없습니다` | Docker Desktop → Settings → **Advanced** → **CLI tools installation: System** → Apply → 맥 비밀번호 |

## 2단계: 설치 (20~30분)

**터미널을 새로 열고** (Node 22가 잡히게):

```bash
cd ~/naru-ai && node scripts/naru.ts install
```

처음에 질문이 나와요. 잘 모르겠으면 엔터를 누르면 `← Enter = 이것` 표시가 붙은 것으로 골라져요.

| 질문 | 고를 것 |
|---|---|
| 이 PC 이름 | 엔터 (맥 이름으로) |
| Slack 연결 | **1** 회사 Slack 공용 봇 "나루 비서" |
| AI 모델 | 받은 키 종류 (Claude면 1, Gemini면 2) |
| 아침 브리핑에 무엇을 넣을까요? | **1 기본**(가장 짧게: 날씨·일정·먼저 볼 메일·헤드라인 2개·제안) / **2 개발자**(+ 리뷰·빌드 실패 메일 먼저, 업무 레포 동기화 결과, IT 뉴스) / **3 전체**(+ 점심 메뉴, 시연 브리핑 그대로). 업무 레포를 등록할 거면 2를 추천해요. 나중에 나루에게 "개발자 템플릿으로 바꿔줘"처럼 말하면 바뀌어요 |
| 동기화할 git 레포 | **1** 내 업무 레포 → 레포들이 들어 있는 폴더(예: `~/IdeaProjects`, 그 안의 폴더 한 단계까지 찾아요) → 번호(엔터 = 전부) → 커밋 제목 보내기 **n**. main·master·develop·dev·stage·stg 브랜치만 앞으로 당기고, 작업 중인 브랜치는 건드리지 않아요 |

그다음 지금 상태 목록이 나오고 `⬜ 단계를 차례로 진행할까요? (y/n) [y]` → 엔터. 이후는 자동으로 가다가, 아래 순서로 **사람 할 일**에서 멈추고 물어봐요.

1. **n8n 계정** — n8n은 나루의 "손발"(일정 조회 등)이에요. 이 맥 안에만 저장되는 계정이라 아무 이메일이나 돼요. 비밀번호는 8자 이상·숫자·대문자 포함, 비밀번호 관리자에 저장
2. **캘린더 ID** — 안내대로 calendar.google.com에서 "나루 데모" 캘린더를 새로 만들고, 설정 → 캘린더 통합 → 캘린더 ID(`…@group.calendar.google.com`) 붙여 넣기
3. **나루가 나를 부를 이름** → 엔터를 누르면 **나노클로 설치 마법사**가 이 터미널에 떠요 (10~20분, 대부분 이미지 빌드 기다림 — 차트용 한글 글꼴도 함께 들어가요)
   - 런타임: **Docker**
   - 미리 만든 이미지("Echo hardened image") 질문: **No**
   - AI 키: 받은 키 붙여 넣기 (화면에 안 보여요)
   - "Want to debug this with Claude?" 또는 "with OpenCode?": **No**
   - Slack 질문은 안 나와요 (다음 단계에서 연결)
4. **공용 봇 연결 코드** — 회사 Slack → 왼쪽 "앱" → **나루 비서**(없으면 "앱 추가"에서 검색) → 메시지 탭에 `연결` → 받은 코드(`XXXX-XXXX`)를 터미널의 "연결 코드" 질문에 붙여 넣기
5. **공용 봇 DM에 `안녕`** — 아직 대답이 없는 게 정상이에요. 등록 카드가 와도 **누르지 마세요**
6. **구글 클라이언트 ID·비밀번호** 붙여 넣기 → 안내대로 브라우저 http://localhost:5678 → Credentials → "Google Calendar account" → **Sign in with Google** → 나루 데모 캘린더를 만든 계정 → "확인되지 않은 앱"이 나오면 **고급 → naru-ai(으)로 이동** → 허용 → "Account connected" → 터미널에서 엔터

마지막에 점검 결과(`--- doctor --mcp ---`)와 **마지막 확인** 문구가 나오면 끝이에요.

**중간에 멈추면**: 빨간 ❌ 줄을 읽고 고친 뒤 **같은 명령을 다시** 치면 돼요. 된 단계는 ✅로 지나가요.

```bash
cd ~/naru-ai && node scripts/naru.ts install
```

## 3단계: Slack에서 써 보기

회사 Slack **나루 비서** DM에서:

| 보내 볼 말 | 나와야 하는 것 |
|---|---|
| `안녕` | 나루 인사 |
| `오늘 일정 알려줘` | 나루 데모 캘린더 일정 (처음엔 비어 있을 수 있어요) |
| `내일 오후에 1시간 코드 리뷰 잡아줘` | 빈 시간 제안 → "응"이라고 하면 `[나루]` 일정 등록 |
| `레포 동기화해줘` | 고른 업무 레포의 fetch 결과 (작업 중인 레포는 건너뛰었다고 나옴) |
| `회의 분석해줘` | 지난 4주 회의 차트·제안 (시연용 가짜 회의가 들어가 있어요) |
| `지금 아침 루틴 실행` | 아침 브리핑을 지금 바로 |
| `내 브리핑 설정 보여줘` | 브리핑 항목·시각 — "뉴스 빼줘", "8시로 바꿔줘"처럼 말로 바꿔 보기 |

평일 08:30에 아침 브리핑이 와요. 맥이 꺼져 있거나 잠들어 있으면 안 와요 (전원 연결 + 덮개 열어 두기 권장).

### 이상할 때

| 증상 | 할 것 |
|---|---|
| "Sorry, something went wrong…" | `cd ~/naru-ai && node scripts/naru.ts doctor --mcp` 결과를 담당자께 |
| 일정을 물었는데 나루가 `127.0.0.1:10254/…connect=google-calendar` 같은 **연결 링크**를 줌 | 링크는 **누르지 마세요** (나루는 n8n을 거쳐 "나루 데모" 캘린더만 봐야 해요). 담당자께 알려 주세요 |
| "⚠️ … 크레딧이 떨어져서 대답하지 못했어요" | 담당자께 알려 주세요 (AI 키 충전 또는 모델 바꾸기) |
| "⚠️ … 서비스에 연결하지 못해…" | 회사 유선랜이면 Wi-Fi로 바꾸고 다시 물어보기 |
| "⚠️ … 붐벼서" / "사용 한도에 걸려" | 몇 분 뒤 다시 물어보기 |
| 나노클로 마법사가 `Couldn't build the sandbox`로 끝남, 또는 install이 "회사 HTTPS 검사 망이라 … 빌드할 수 없어요"로 멈춤 | 회사 유선랜이라서예요. 유선을 빼고 회사 Wi-Fi로 바꾼 뒤 `node scripts/naru.ts install` (마법사가 "Want to debug this with OpenCode?"를 물으면 No). 12/14부터는 install이 회사 인증서를 빌드에 넣어 유선에서도 되게 고쳤으니, 이 줄이 다시 나오면 위 ⚠️ 줄과 함께 알려 주세요 |
| 설치 시작에 `❌ 디스크` / `❌ Docker 디스크` | 맥 공간: 휴지통 비우기·Downloads 정리. Docker 공간: Docker Desktop → Settings → **VM resources** → **Advanced** → **Disk usage limit** 늘리기 → Apply (Docker를 쓰던 맥이면 `docker system prune -a`로 안 쓰는 이미지 정리). 그다음 같은 명령 다시 |
| 나노클로 설치 마법사 중 `no space left on device` | 위와 같이 공간을 비운 뒤 `cd ~/naru-ai && node scripts/naru.ts install` — 된 단계는 건너뛰고 이어서 해요 |
| **회사 유선랜**에서만 대답이 몇 분 늦거나 안 옴 (Wi-Fi에서는 됨) | Wi-Fi에서 설치하면 회사 인증서 설정이 건너뛰어져요. **유선을 켠 상태에서** `cd ~/naru-ai && node scripts/naru.ts setup` → "회사 인증서" 단계에 yes (12/2) |
| 대답이 한참 없음 | 아래 한 줄로 나루를 다시 시작한 뒤 다시 물어보기 |

```bash
~/nanoclaw/bin/ncl groups restart --id $(node -e "console.log(require(require('os').homedir()+'/.naru/profile.json').agentGroupId)")
```

## 피드백 부탁드려요

써 보면서 아래를 담당자께 알려 주세요 (Slack DM, 짧게라도 좋아요):
- 설치하면서 막힌 곳, 헷갈린 질문
- 아침 브리핑에서 필요 없는 것·더 있었으면 하는 것
- 말로 시켜 봤는데 안 된 것 (어떻게 말했는지 그대로)
- "이건 매일 쓰겠다" 싶은 기능

## 알아 두면 좋은 것

- **구글 로그인은 7일마다 다시** 해야 해요 (테스트 앱이라서). 일정이 안 보이면 http://localhost:5678 → Credentials → Google Calendar account → Sign in with Google
- 나루는 **내 계정의 DM에만** 대답해요. 다른 사람이 나루 비서에 말을 걸면 그 사람 PC로 가요 (내 PC로 오지 않아요)
- 상태 점검: `cd ~/naru-ai && node scripts/naru.ts doctor --mcp` (비밀값은 안 나와요 — 결과를 그대로 보내 주셔도 돼요)
- 새 버전 받기: `cd ~/naru-ai && node scripts/naru.ts update`

## 다 쓴 뒤 지우기

```bash
cd ~/naru-ai
node scripts/naru.ts uninstall              # 지울 목록만 보기 (아무것도 안 바뀜)
node scripts/naru.ts uninstall --yes --all  # 실제로 지우기 (나노클로 제거기가 따로 몇 가지 물어봐요 — 모두 y)
```

끝에 나오는 `rm -rf ~/nanoclaw`, `rm -rf ~/naru-ai`를 치고, 나루 비서 DM에 `연결 해제`, 구글 캘린더 "나루 데모" 삭제, myaccount.google.com → 보안 → 서드 파티 연결에서 naru-ai 삭제. 업무 레포는 건드리지 않아요.
