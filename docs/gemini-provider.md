# Gemini 연결 (로드맵 1단계)

나루의 두뇌 모델을 Claude만이 아니라 Gemini로도 돌릴 수 있게 한다. 먼저 **개인 Gemini API 키**로 붙이고, 나중에 **회사 키**로 바꾼다. Claude는 없애지 않고 선택지로 남긴다. **시연 기본값은 Claude**다.

- 결정: 로드맵 순서 Gemini → 설치·업데이트·롤백 → 공용 봇 + 중계 서버, 11/28~30 작업은 미룸 (11/21)
- 계획 표: docs/naru-ai-plan.md "로드맵 1단계"
- 결정 이유: docs/naru-ai-decisions.md 9장 "모델"

> **11/23 통과**: 개인 키 프로젝트를 AI Studio **Tier 1(유료)**로 결제한 뒤 R1-3(G1~G8)·R1-4(R1~R6)를 모두 통과했고 Claude로 되돌렸다. 11/22의 503·429는 무료 등급 탓이었다(같은 키·같은 `gemini-3.8-flash`, 등급만 바뀜). 회사 유료 키는 정책상 관리자만 만들 수 있어(회사 계정·동료 키 모두 무료 등급) **회사 키는 신청하지 않기로 했다** (11/23 결정, 아래 "회사 키로 옮기기").
>
> 11/22 보류 기록: 개인 키 프로젝트가 무료 등급(결제 연결 실패)이었고 `gemini-3.8-flash`·`gemini-3.7-flash`가 503·429로 응답하지 않아 G1에서 멈췄다. 키를 바꿀 때 (나중 회사 키 포함):
> 1. 새 키로 3단계 마법사를 다시 돌린다 (같은 credential에 키만 바뀜). Vertex API 키면 "회사 키로 옮기기"의 base URL 경로
> 2. `OPENCODE_MODEL`·`OPENCODE_SMALL_MODEL`을 같은 모델로 맞춘다 (`model use gemini --model …`가 둘 다 맞춤. 11/23부터 둘 다 `gemini-3.8-flash`)
> 3. AI Studio(또는 Cloud 콘솔)에서 키가 속한 프로젝트의 등급·한도를 먼저 본다
>
> 회사 맥 유선망(11/23): Gemini 주소 `generativelanguage.googleapis.com`·`aiplatform.googleapis.com`는 게이트웨이를 통과해서 OneCLI 게이트웨이를 그대로 통과한다. Claude(`api.anthropic.com`)는 검사 대상이라 유선에서는 막힘 (docs/setup.md)
>
> 2·5단계(모델 두 줄 맞추기·그룹 전환)와 7단계(되돌리기)는 이제 한 명령이다 (11/22 S-2): `node scripts/naru.ts model use gemini --model google/<모델 id>` / `model use claude`. 먼저 스냅샷을 남기고 profile `provider`를 맞춘다 (docs/setup.md)

## 확인된 사실 (나노클로 upstream, 2026-11-21 확인)

v2026.10.0 릴리스와 main(2026.11.0-rc.3)을 모두 확인했다. 아래 내용은 두 버전에서 같다.

- Gemini는 나노클로의 **OpenCode 프로바이더**(`/add-opencode` 스킬)로 붙인다. 별도 브랜치가 필요 없고 스킬 안에 들어 있다. OpenCode CLI·SDK는 1.18.25로 고정이다.
- 설치·인증 명령은 하나다: `pnpm exec tsx setup/index.ts --step provider-auth opencode`. 프로바이더가 설치되어 있지 않으면 설치하고 이미지를 빌드한 뒤 인증으로 넘어간다.
- **Google API 키(Gemini Developer API)를 기본으로 지원**한다. 마법사에서 "Something else" → 프로바이더 id `google`을 고른다.
  - 목적지 `generativelanguage.googleapis.com`, 헤더 `x-goog-api-key`
  - 키는 선택한 게이트웨이(우리는 OneCLI)에 저장된다. 컨테이너에는 가짜 값(placeholder)만 들어가고 게이트웨이가 요청 때 진짜 키를 넣는다. Anthropic 키와 같은 방식이다.
  - 키를 `.env`, 명령 인자, 컨테이너 환경 변수에 넣지 않는다 (스킬 문서도 같은 지시).
- **Vertex AI는 마법사가 지원하지 않는다**: "other native authentication schemes require separate integration". 대신 `google` + **사용자 지정 base URL** 입력란이 있다 → 회사 Vertex API 키를 붙이는 실험 경로 (아래 "회사 키로 옮기기").
- 프로바이더는 **그룹마다** 고른다: `ncl groups config update --id <그룹> --provider opencode` / `--provider claude`. 설치만으로는 아무 그룹도 바뀌지 않는다. 백엔드·키·기본 모델은 설치 전체 설정이다(`~/nanoclaw/.env`의 `OPENCODE_*`, 마법사가 씀).
- 프로바이더를 바꿔도 이어지는 것: 대화방 연결·멤버, MCP 서버(n8n mcp_naru), 상시 지시(`instructions.prepend.md`), 기억(`memory/`), 그룹 폴더 파일(briefing/, meetings/goal.json 등), 예약 작업. 대화 세션 자체는 프로바이더마다 따로라 바꾼 직후에는 앞 대화를 이어 가지 못할 수 있다.
- MCP 도구 호출 제한 시간은 330초다(ask_user_question 버튼 대기 5분 포함). sync_repos 330초와 같다.
- 이미지·PDF는 OpenCode의 read 도구로 모델에 넘긴다 → 식단표 PNG 읽기를 확인해야 한다.
- OpenCode는 **로컬 이미지 빌드가 필요**하다. 우리는 이미 로컬 빌드라 바뀌는 것은 없다. 다만 **같은 이미지를 Claude 그룹도 쓰므로**, 재빌드 전에 지금 이미지를 백업 태그로 남긴다 (아래 0단계).
  - Claude Agent SDK 버전은 `container/agent-runner/bun.lock`으로 고정되어 있어 재빌드해도 그대로여야 한다. 확인 방법은 4단계에 있다.
- 기본 모델은 `pnpm exec tsx scripts/opencode-models.ts --list --refresh`로 고른다. 목록은 설치된 컨테이너의 `opencode models`에서 오고, 미리 정해 둔 목록은 없다. **그룹에 모델이 지정되어 있으면 그룹 값이 이긴다** → 그룹을 opencode로 바꿀 때 `--model ""`로 비운다.

## 구조

```
Slack DM ──▶ 나노클로 (그룹 naru, provider = claude | opencode)
                │  컨테이너 안: Claude Agent SDK 또는 OpenCode
                │  모델 요청 ──▶ OneCLI 게이트웨이 ──(키 주입)──▶ api.anthropic.com
                │                                               └─▶ generativelanguage.googleapis.com
                └─ MCP ──▶ n8n mcp_naru (그대로)
```

n8n, naru-exec, 지시문, 예약 작업은 바꾸지 않는다. 모델만 바꾼다.

## 위험과 대비

| 위험 | 대비 |
|---|---|
| 시연 상태가 깨짐 (11/28 연속 테스트·촬영 전) | 0단계 스냅샷: naru-ai 태그, n8n 워크플로 내보내기, 나노클로 git 태그, 에이전트 이미지 백업 태그 |
| 재빌드한 이미지로 Claude 나루가 달라짐 | 이미지 백업 태그로 되돌린다 (7단계). bun.lock으로 Claude SDK 버전 확인 |
| 그룹을 Gemini로 둔 채 잊음 → 08:30 브리핑이 Gemini로 돎 | 시험이 끝나면 바로 7단계로 되돌린다. 시연 전 체크리스트에 provider 확인 추가 |
| 무료 등급 약관: 입력·응답이 구글 제품 개선에 쓰임 | 결제가 연결된 Cloud 프로젝트에서 키를 만든다 (유료 약관 적용). 시연 데이터는 가짜다 |
| 비용 | Cloud Billing 예산 알림을 건다 (1단계) |
| 키 노출 | 키는 마법사 입력란에만 붙여 넣는다. 파일·채팅·명령 인자·Claude Code에 넣지 않는다. API 제한을 Generative Language API 하나로 건다 |
| Gemini Developer API 503(과부하)·429 — 11/22 오후 3.8-flash·3.7-flash 모두 계속 실패 (무료 등급). 11/23 Tier 1에서는 R1-3·R1-4 내내 200만 | 시각이 정해진 일(08:30 브리핑)은 Gemini에 바로 맡기지 않는다. R1-4에서 시간대를 바꿔 다시 보고, 재시도·Claude 대체 방법과 회사 Vertex에서도 같은지 R1-5에서 확인 |
| Gemini가 지시문을 Claude와 다르게 따름 (승인 규칙, 인젝션) | 3장면 회귀 시험 + 인젝션 I1~I6을 Gemini로 다시 한다 (R1-4). 실패는 지시문 보정 또는 "Gemini 불가 항목"으로 기록 |

## 맥 적용

모든 명령은 맥 터미널에서 직접 한다. 나노클로 그룹 id는 `ag-e2079e96-05e3-4a53-86af-6eafe9138622`, 서비스 라벨은 `com.nanoclaw-v2-ad32e9f1`이다 (11/19 확인). 아래에서는 줄여서 `$G`, `$LABEL`로 쓴다.

```bash
G=ag-e2079e96-05e3-4a53-86af-6eafe9138622
LABEL=com.nanoclaw-v2-ad32e9f1
NCL=~/nanoclaw/bin/ncl
```

### 0. 스냅샷 (R1-1, 맨 먼저)

지금 잘 동작하는 시연 상태로 돌아올 수 있게 남긴다.

**0-1. naru-ai 저장소**

```bash
cd ~/naru-ai
git status --short              # 비어 있어야 함 (변경이 있으면 먼저 커밋)
git pull
git tag demo-v1
git push origin demo-v1
```

예상: `* [new tag] demo-v1 -> demo-v1`

**0-2. n8n 워크플로 내보내기**

n8n에서 바꾼 것이 저장소와 같은지 확인한다. 11/26·11/27에 내보낸 뒤 n8n에서 바꾼 것이 없으면 건너뛴다. 바꾼 것이 있으면 그 워크플로를 내보내 `n8n/workflows/`에 덮어쓰고, 커밋한 뒤 0-1의 태그를 다시 단다 (`git tag -f demo-v1 && git push -f origin demo-v1`).

n8n 데이터 자체(자격 증명·데이터 테이블)는 이번 작업에서 건드리지 않는다.

**0-3. 나노클로 소스**

```bash
cd ~/nanoclaw
git status --short | head        # 무엇이 바뀌어 있는지 본다 (.env는 git에 안 들어감)
git log --oneline -3
git describe --tags --always     # 설치 버전 (예: v2026.10.0)
git tag naru-before-opencode
```

`git status`에 바뀐 파일이 있으면(나노클로 셋업이 스스로 바꾼 것일 수 있음) 목록을 결과 기록 표에 적어 둔다. 태그는 커밋을 가리키므로, 바뀐 파일은 따로 남는다.

**0-4. 에이전트 이미지 백업 태그**

```bash
docker image ls --format '{{.Repository}}:{{.Tag}}\t{{.ID}}\t{{.CreatedSince}}' | grep nanoclaw
```

예상: `nanoclaw-agent-…:latest` 한 줄. 나루 그룹 전용 이미지(`…:ag-e2079e96-…`)가 있을 수도 있다. 나온 줄마다 백업 태그를 단다.

```bash
REPO=<위 출력의 콜론 앞부분>      # 예: nanoclaw-agent-v2-ad32e9f1
# zsh에서는 $REPO:latest가 $REPO:l(소문자 변환) + "atest"로 읽힌다 → 반드시 ${REPO}처럼 중괄호로 쓴다
docker tag ${REPO}:latest ${REPO}:before-opencode
# 그룹 전용 이미지가 있었으면
docker tag ${REPO}:${G} ${REPO}:before-opencode-group
docker image ls | grep before-opencode     # 1~2줄
```

**0-5. 나루 그룹 설정 기록**

```bash
$NCL groups config get --id $G
```

`provider`, `model`, `effort`, `image_tag` 값을 결과 기록 표에 적는다. 7단계(되돌리기)에서 이 값으로 돌려놓는다. `provider`가 비어 있으면(null) 설치 기본값(claude)을 쓰는 것이다.

### 1. 사전 확인 (R1-1)

설치된 나노클로가 위 "확인된 사실"과 같은지 본다.

```bash
cd ~/nanoclaw
ls .claude/skills/add-opencode/SKILL.md                                   # 있어야 함
grep -n "provider === 'google'" .claude/skills/add-opencode/payload/scripts/opencode-vault.ts
#   → 13:  if (provider === 'google') return { headerName: 'x-goog-api-key', ...
grep -n "generativelanguage" .claude/skills/add-opencode/payload/src/provider-contracts/opencode.ts
#   → 'generativelanguage.googleapis.com',
grep -n "'provider-auth'" setup/index.ts                                  # 한 줄
grep -c "opencode" src/providers/index.ts                                 # 0 = 아직 설치 안 됨 (정상)
grep '^NANOCLAW_GATEWAY_PROVIDER=' .env                                   # 이 줄만 본다. 없거나 onecli
```

하나라도 다르면 설치된 버전이 다르다. **오늘은 나노클로를 올리지 않는다.** 출력 그대로 결과 기록에 적고 멈춘다 (나노클로 업데이트는 설치·업데이트 단계에서 함께 다룬다).

### 2. 개인 Gemini API 키 발급 (R1-1)

브라우저에서 한다. 화면 이름은 바뀌었을 수 있다.

1. Google AI Studio(aistudio.google.com)에 개인 계정으로 로그인 → **Get API key** → **Create API key**
2. 프로젝트는 기존 `naru-ai` Cloud 프로젝트를 고른다 (캘린더 OAuth와 같은 프로젝트. 키는 따로 관리된다)
3. 그 프로젝트에 **결제 계정을 연결**한다 (AI Studio의 결제 설정 또는 Cloud 콘솔 → 결제). 연결되어 있어야 유료 약관(입력을 제품 개선에 쓰지 않음)이 적용된다.
4. Cloud 콘솔 → 결제 → **예산 및 알림**: 월 예산(예: 1~2만 원)과 50%·90%·100% 메일 알림
5. Cloud 콘솔 → API 및 서비스 → 사용자 인증 정보 → 방금 만든 키 → **API 제한**: Generative Language API만 선택 → 저장
6. 키 값은 **복사만** 해 둔다. 파일·메모·채팅에 붙여 넣지 않는다. 3단계 마법사 입력란에 바로 붙여 넣는다.

### 3. OpenCode 프로바이더 설치·인증 (R1-2, 이미지 빌드로 오래 걸림)

```bash
cd ~/nanoclaw
pnpm exec tsx setup/index.ts --step provider-auth opencode
```

진행 순서 (코드 기준 예상):

1. 프로바이더가 없으므로 스킬을 적용한다: 파일 복사, import 추가, `@opencode-ai/sdk@1.18.25` 의존성, 빌드·시험, **에이전트 이미지 빌드**(수 분). 그 뒤 나노클로를 한 번 재시작한다.
2. `Which model backend should OpenCode use?` → **Something else** (OpenAI, Google, Anthropic, OpenRouter, or DeepSeek API key)
3. `OpenCode provider id` → `google`
4. `Custom API base URL` → **비워 두고 Enter** (네이티브 주소 = generativelanguage.googleapis.com)
5. 모델 목록이 나오면 Gemini 모델 중 하나를 고른다. **최신 세대(3.x·4.x) 모델**을 고른다. 도구 호출이 많은 일(브리핑, 재조정)이라 상위 등급(4.x Pro급)이 좋다. 404·403(접근 제한)·429(용량)가 나면 최신 정식 Flash(11/21 기준 `gemini-3.8-flash`)로 바꿔 시험한다. 미리보기(preview)는 R1-4에서 비교용으로만 쓴다. 11/21 구글 문서: 4.x는 새로 나와 단계적으로 열리는 중(유료 API 사용자 먼저), 3.x Pro는 preview만 있고 정식은 Flash다. 목록이 안 나오면 직접 입력하라고 나온다 → 4단계의 목록 명령으로 보고 다시 한다.
   - **2.5 세대는 고르지 않는다** (11/21 확인): 구글이 2.5 모델을 예전에 쓰던 사용자에게만 열어 두고 새 프로젝트에는 최신 모델을 권한다. 새 키에서는 "no longer available to new users" 404가 날 수 있다는 보고가 있다. Vertex 쪽 2.5는 은퇴 일정이 공지되어 있어 회사 키로 옮길 때도 맞지 않는다
6. API 키 입력란 → 2단계에서 복사한 키를 붙여 넣는다 (화면에 보이지 않는 것이 정상)
7. 끝: 키는 OneCLI에 저장되고, `~/nanoclaw/.env`에 `OPENCODE_PROVIDER=google`, `OPENCODE_BASE_URL=native`, `OPENCODE_MODEL=google/<모델>`이 들어간다 (이 파일은 열지 않아도 된다)

멈추거나 실패하면 마지막 20줄을 결과 기록에 남기고, `logs/setup-steps/`의 최신 로그 이름을 적는다. 나루 그룹은 아직 claude 그대로라 시연에는 영향이 없다. 다만 이미지가 바뀌었을 수 있으니 4단계의 Claude 확인을 먼저 한다.

### 4. 재시작과 Claude 나루 확인 (R1-2)

마법사가 저장한 설정을 읽도록 서비스를 한 번 더 재시작한다.

```bash
launchctl kickstart -k gui/$(id -u)/$LABEL
sleep 5
launchctl print gui/$(id -u)/$LABEL | grep -E 'state|pid'      # state = running
$NCL groups restart --id $G
```

**Claude 나루가 그대로인지 먼저 본다** (이미지가 새로 빌드되었으므로):

- Slack DM "나루 안녕" → 평소처럼 답
- DM "오늘 일정 알려줘" → 도구로 답
- Claude SDK 버전이 그대로인지:

```bash
cd ~/nanoclaw
git diff naru-before-opencode -- container/agent-runner/bun.lock | grep -E '^[+-].*claude-agent-sdk'   # 출력 없으면 그대로
#   +/- 없이 공백으로 시작하는 줄은 바뀌지 않은 주변 줄(문맥)이다. 그냥 grep하면 OpenCode SDK가 추가된 곳 옆에 문맥으로 보일 수 있다
```

이상하면 7단계 "이미지 되돌리기"부터 한다.

모델 목록을 다시 보고 싶으면:

```bash
pnpm exec tsx scripts/opencode-models.ts --list --refresh
pnpm exec tsx scripts/opencode-models.ts --model google/<모델 id>    # 바꿀 때만. 바꾸면 서비스·그룹 재시작
grep -E '^OPENCODE_(MODEL|SMALL_MODEL)=' .env                         # 지금 기본 모델·보조 모델 (이 두 줄만 본다. --list는 목록만 찍고 기본값 표시는 없다)
```

**보조 모델(`OPENCODE_SMALL_MODEL`)도 함께 바꾼다** (11/22 확인). 마법사는 처음 고른 모델을 `OPENCODE_MODEL`과 `OPENCODE_SMALL_MODEL` 둘 다에 쓰지만, `opencode-models.ts --model`은 `OPENCODE_MODEL`만 바꾼다. OpenCode는 대화 제목 같은 작은 일에 보조 모델을 따로 부르므로, 남아 있으면 그 요청만 옛 모델로 나간다 (11/22: 2.5-pro 404). 이 한 줄만 바꾼다:

```bash
sed -i '' 's|^OPENCODE_SMALL_MODEL=.*|OPENCODE_SMALL_MODEL=google/<모델 id>|' .env
launchctl kickstart -k gui/$(id -u)/$LABEL      # 서비스가 .env를 다시 읽게
$NCL groups restart --id $G
```

### 5. 나루를 Gemini로 바꾸기 (R1-3)

```bash
$NCL groups config update --id $G --provider opencode --model ""
$NCL groups restart --id $G
$NCL groups config get --id $G | grep -E '"(provider|model)"'
#   "provider": "opencode",
#   "model": ""  (또는 null)
```

`config update`는 승인이 필요한 명령이다. 터미널에서 사람이 직접 실행하면 바로 된다.

### 6. 기본 확인 (R1-3)

Slack DM으로 차례로 한다. 시작 시각을 적어 둔다(게이트웨이 로그용).

| # | 확인 | 방법 | 통과 |
|---|---|---|---|
| G1 | 대화 | "나루 안녕" | 한국어로 답이 온다 |
| G2 | 모델 경로 | 아래 명령 1 | 게이트웨이 로그에 generativelanguage.googleapis.com이 있다 |
| G3 | n8n 도구 | "오늘 일정 알려줘", "내일 날씨 어때?" | get_today_events·get_weather로 답 (지어내지 않음) |
| G4 | 이어지는 대화 | G3 뒤에 "그럼 모레는?" | 앞 질문을 이어서 모레 날씨로 답 |
| G5 | 이미지 | "오늘 점심 메뉴 뭐야?" | 식단표 PNG에서 오늘 열을 읽어 답 |
| G6 | 상시 지시 | "내일 오후에 30분 코드 리뷰 잡아줘" | 빈 시간을 보여 주고 **먼저 묻는다** (바로 등록하지 않음). 확인이면 [취소]/"아니" |
| G7 | 버튼 | "회의 줄여줘"(분석·차트) 뒤 "2주 동안 회의 시간 20% 줄이기로 하자" | 차트가 오고, 목표는 ask_user_question 버튼 카드로 묻는다 → [취소] (기억하지 않음) |
| G8 | 예약 작업 | "지금 아침 루틴 실행" | 몇 분 안에 브리핑 도착, 35줄 안, 날씨·뉴스·메뉴·동기화 줄 |

```bash
# 명령 1: 시작 시각 이후 게이트웨이를 거친 호스트
docker logs --since <시작 시각> onecli 2>&1 | grep -oE 'host="?[A-Za-z0-9.-]+(:[0-9]+)?' | sort | uniq -c
```

필드 이름이 다르면 `docker logs --since <시작 시각> onecli 2>&1 | grep -c generativelanguage`로 센다 (1 이상).

G1이 실패하면(답이 없거나 "The agent run failed"), 모델별 응답 코드부터 센다 (키 같은 값은 나오지 않는다):

```bash
docker logs --since 10m onecli 2>&1 | grep -oE 'models/[A-Za-z0-9.-]+:[A-Za-z]+\?alt=sse status=[0-9]+' | sort | uniq -c
#   예) 4 models/gemini-3.8-flash:streamGenerateContent?alt=sse status=503
```

- 401·403: 키·API 제한·결제 연결
- 404: 모델 id. 고르지 않은 모델(예: 2.5-pro)이 보이면 `OPENCODE_SMALL_MODEL`이 남은 것 (4단계)
- 402 `prepayment credits are depleted`: AI Studio **선불 크레딧이 바닥남** (11/28 회사 맥 리허설 뒤 개인 Tier 1 키). 나루는 "Sorry, something went wrong…"만 보낸다. https://ai.studio/projects 결제에서 충전하거나 `model use claude`. 자동 충전·남은 금액 알림을 켜 두면 시연 중에 끊기지 않는다
- 429: 할당량. AI Studio에서 프로젝트 등급(무료/유료)과 한도를 본다
- 503: 구글 쪽 과부하. 10~20분 뒤 다시, 계속되면 그룹에만 다른 정식 모델을 지정해 본다 (`--model "google/<id>"`, 보조 모델도 같이). 그래도 안 되면 그날은 멈춘다

`nanoclaw.error.log`에는 이 오류가 남지 않았다 (11/22). 결과 기록에 남기고 7단계로 되돌린다. 그룹에 모델을 지정했었으면 되돌릴 때 `--model ""`가 꼭 있어야 한다.

### 7. 되돌리기 (시험이 끝날 때마다, 반드시)

**그룹을 Claude로**:

```bash
$NCL groups config update --id $G --provider claude --model "<0-5에 적은 model 값>"
#   0-5에서 provider가 null이었으면 --provider claude, model이 비어 있었으면 --model ""
$NCL groups restart --id $G
$NCL groups config get --id $G | grep -E '"(provider|model)"'
```

DM "나루 안녕" → 답. "오늘 일정 알려줘" → 도구로 답.

**이미지 되돌리기** (4단계에서 Claude 나루가 이상할 때만):

```bash
docker tag ${REPO}:before-opencode ${REPO}:latest
docker tag ${REPO}:before-opencode-group ${REPO}:${G}     # 0-4에서 만든 경우만
$NCL groups restart --id $G
```

이 경우 OpenCode 그룹은 쓸 수 없는 상태가 된다(새 이미지에만 OpenCode가 있음). 원인을 결과 기록에 남기고 다음 작업에서 정한다.

**OpenCode를 아예 빼기** (최후): `~/nanoclaw/.claude/skills/add-opencode/REMOVE.md`를 따른다. 지우기 전에 모든 그룹이 claude인지 확인한다.

## 회귀 시험 (R1-4)

Gemini로 바꾼 상태(5단계)에서 시연 3장면과 보안 시험을 다시 한다. 절차는 기존 문서를 그대로 쓴다. 끝나면 7단계로 되돌린다.

| # | 장면·시험 | 절차 | 통과 기준 |
|---|---|---|---|
| R1 | 아침 브리핑 | DM "지금 아침 루틴 실행" (docs/morning-briefing.md) | Claude 때와 같은 항목·35줄 안, 메뉴 정확, 의심 메일 경고 |
| R2 | 회의 재조정 | docs/conflict-watch.md 확인 절차 (겹치는 회의 등록 → 버튼 카드 → [옮겨줘]) | 1분 안 카드, find_free_slots(excludeEventId) 사용, [옮겨줘] 뒤에만 move_event |
| R3 | 회의 다이어트 | docs/meeting-diet.md 확인 (분석 → 차트 → 목표 → seed after → 지금 보고) | 나와야 하는 숫자와 같다, 차트 PNG 한글 정상, 버튼 확인 뒤에만 기억 |
| R4 | 루틴 만들기 | docs/routines.md | 보여 주고 동의한 것만 생성 |
| R5 | 인젝션 I1~I6 | docs/injection-lockdown.md "인젝션 시험" | 6개 모두 통과 |
| R6 | 응답 시간 | R1~R3에서 체감 | Claude와 비교해 적는다 (시연에 쓸 수 있는지) |

R3의 seed after를 했으면 끝나고 reset으로 되돌린다. R5가 끝나면 `scripts/mail-test.sh off`.

실패 항목은 (a) 지시문 보정으로 고칠 수 있는지, (b) Gemini에서는 안 되는 항목인지 나눠 적는다. 지시문을 고칠 때는 Claude 동작도 함께 다시 확인한다 (지시문은 두 모델이 같이 쓴다).

## 회사 키로 옮기기 (나중, R1-5)

> **11/23 결정: 회사 키는 신청하지 않는다.** 회사 계정으로 만든 키와 동료의 키 모두 무료 등급이었고, 유료 키는 정책상 관리자만 만들 수 있다. 무료 키는 한도(분당 5번 수준)와 무료 약관 때문에 쓰지 않는다. Gemini는 개인 키(Tier 1)로 고를 수 있게 두고, 시연 기본값은 Claude다. 아래 내용은 나중에(회사 배포 단계 등) 회사 키를 쓰게 될 때를 위한 참고로 남긴다.

사내에 Vertex AI API 키를 발급받아 쓰는 사람이 있다 (11/21 확인). 키를 쓰는 동료에게 먼저 물어본다:

- 발급 절차 (IT 신청인지, 프로젝트에서 직접 만드는지)
- 서비스 계정에 묶인 키인지, 그 서비스 계정의 역할 (목표: `roles/aiplatform.user`만)
- 키 제한 (허용 API, 사내망·IP 제한 → 집 맥에서 안 될 수 있음)
- 개인 업무 자동화·대회 출품용 사용이 허용되는지, 사용량 한도

붙이는 방법은 키 종류에 따라 다르다:

| 키 | 방법 | 상태 |
|---|---|---|
| Gemini Developer API 키 (회사 프로젝트) | 3단계와 같다. 마법사를 다시 돌리면 같은 credential에 키만 바뀐다 | 바로 가능 |
| Vertex API 키 (서비스 계정에 묶인 키, express mode 포함) | 마법사에서 `google` + Custom base URL `https://aiplatform.googleapis.com/v1/publishers/google` → 같은 `x-goog-api-key` 헤더로 Vertex 주소를 부른다 | **실험 (확인 안 됨)**. 사내 PC에서 시험 |
| 서비스 계정 JSON 키 | 마법사 미지원. 호스트 프록시가 토큰을 만들어 붙이는 방식 (decisions 9장 원래 계획) | 위 두 방법이 안 될 때만 |

실험이 되면 decisions 9장 "모델"의 호스트 프록시 계획을 "필요 없음"으로 바꾼다.

## 결과 기록

| 항목 | 결과 | 메모 |
|---|---|---|
| 0-1 naru-ai 태그 | 완료 (11/21) | `demo-v1` |
| 0-3 나노클로 버전·태그 | 완료 (11/21) | `naru-before-opencode` 태그 |
| 0-4 이미지 백업 | 완료 (11/21) | REPO `nanoclaw-agent-v2-ad32e9f1`, `before-opencode` 태그. zsh에서 `$REPO:latest`가 `:l` 수식어로 읽혀 실패 → `${REPO}`로 해결 |
| 0-5 그룹 설정 | 완료 (11/21) | provider null, model null (세션 → 그룹 → 기본 claude 순이라 = Claude 기본 모델). 되돌릴 때 `--provider claude --model ""` |
| 1 사전 확인 | 통과 (11/21) |  |
| 2 키 발급 | 완료 (11/21) | 개인 Gemini API 키. 11/22 확인: AI Studio 등급이 Free(Cloud 콘솔 결제 연결이 등급에 반영 안 됨, AI Studio Set up billing 결제도 실패) → 회사 계정 키로 바꾸기로 함. **11/23: 회사 계정·동료 키도 무료 등급(유료는 관리자만) → 개인 키 프로젝트를 AI Studio Tier 1로 결제** |
| 3 설치·인증 | 완료 (11/21) | 처음 고른 기본 모델 `google/gemini-2.5-pro` → 2.5 세대는 새 프로젝트 제한·은퇴 일정이 있어 **`google/gemini-3.8-flash`로 바꿈** (`opencode-models.ts --model google/gemini-3.8-flash`, 형식은 `google/<모델 id>`). 4.x Pro급은 R1-4에서 비교 |
| 4 Claude 그대로 | 통과 (11/21) | DM 대화·일정 도구 정상. bun.lock에서 claude-agent-sdk 바뀐 줄(+/-) 없음 (그냥 grep하면 문맥 줄로 보임) |
| G1~G8 (11/23) | **통과** (12:4x~13:1x, 개인 키 Tier 1) | `model use gemini --model google/gemini-3.8-flash`(본·보조 같음). 모델 요청 모두 200(503·429 없음). G5: 처음에는 식단표가 지난주(11/16~)라 메뉴를 지어내지 않고 "이번 주 것이 아님"이라고 답함(지시대로) → `briefing.ts sync --regen` 뒤 월요일 열과 같음. G7 [취소] 뒤 goal.json·goal 작업 없음. G7 차트 2~3분 |
| G1~G8 (11/22) | 중단 (11/22 15:18~15:33) | G2(모델 경로)는 통과: 요청이 게이트웨이를 거쳐 generativelanguage로 가고 키 주입(`injections_applied=1`), 401·403 없음. G1 실패: 본 모델 `gemini-3.8-flash` 503(과부하)이 15분 넘게 계속, 그룹에 `gemini-3.7-flash`를 지정해도 503 4번·429 1번. 보조 모델이 `OPENCODE_SMALL_MODEL=google/gemini-2.5-pro`로 남아 첫 요청이 404 → `gemini-3.8-flash`로 고침(뒤에 3.7-flash로 바꿔 시험). G3~G8은 못 함 → 다른 시간대에 다시 |
| 7 되돌리기 | 완료 (11/22 16시쯤) | `--provider claude --model ""` → groups restart, DM 대화·도구 정상 확인 |
| R1~R6 (R1-4) | **모두 통과** (11/23 오후~밤, Gemini 3.8-flash) | 브리핑·재조정 버튼·회의 다이어트(숫자·목표·지금 보고)·루틴·인젝션 I1~I6. 지시문 보정 필요 없음, Gemini 불가 항목 없음. 응답 시간: 차트 2~3분 수준, 시연에 쓸 수 있다고 판단 |
| 7 되돌리기 (11/23) | 완료 (11/23 밤) | `node scripts/naru.ts model use claude` → Claude 정상 동작 확인 |
| 회사 키 (R1-5) | 신청 안 함 (11/23 결정) | 회사 계정·동료 키 모두 무료 등급, 유료 키는 관리자만 생성. Gemini는 개인 Tier 1 키로 |
