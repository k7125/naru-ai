# 공용 봇 + 중계 서버 (로드맵 3단계)

Slack에 **공용 나루 봇 하나**를 두고, 사람마다 다른 PC의 나루로 메시지를 이어 준다. 지금은 PC마다 Slack 앱을 따로 만든다(2-B). 전사로 가면 앱을 사람 수만큼 만들 수 없으니, 봇은 하나로 두고 **중계 서버가 보낸 사람 ID를 보고 그 사람 PC로 전달**한다.

- 계획 표: docs/naru-ai-plan.md "로드맵 3단계"
- 결정 이유: docs/naru-ai-decisions.md 9장 "메신저"
- 원래 계획(9장): 공용 봇 하나 + 중계 서버, 보낸 사람 ID로 각자 PC에 전달, 설치 안 한 사람에게 설치 안내, PC가 꺼져 있으면 안내, 데이터는 보관하지 않음, 등록 때 본인 확인

## 결정 (11/24)

| 항목 | 결정 | 이유 |
|---|---|---|
| 중계 서버 위치 | **GCE e2-micro 무료 VM** (개인 GCP 프로젝트 naru-ai, `us-west1`) + Caddy 자동 HTTPS(`<IP>.sslip.io` 주소) | 상시로 켜 둬도 거의 $0 (무료 등급은 미국 리전 e2-micro 1대, 외부 IP 무료). 지연 약 150ms는 대화에 문제없음. 전사 단계는 회사 서버로 옮긴다 |
| Cloud Run | 쓰지 않음 | 중계는 PC들과 WebSocket을 계속 열고 Slack 소켓도 상시 유지해야 해서 CPU를 항상 할당해야 한다. 1 vCPU 미만은 동시 요청 1개로 묶여 WebSocket 여러 개를 못 받는다 → 1 vCPU 상시 ≈ 월 $45 (11/24 계산) |
| PC 쪽 연결 방식 | 중계 서버가 **Slack API·Socket Mode를 흉내** 낸다. 나노클로 Slack 어댑터는 API 주소만 중계로 바꾸면 그대로 동작 | 나노클로 Slack 어댑터(`@chat-adapter/slack` 4.41.1)가 API 주소 설정(`apiUrl`, `SLACK_API_URL`)을 지원하고, Socket Mode 연결 주소도 그 API(`apps.connections.open`)로 받는다 (11/24 패키지 소스 확인). 나노클로에 새 채널 어댑터를 만들 필요가 없다 |
| 기존 앱과의 관계 | **기존 PC별 앱 옆에 추가** — 나노클로 Slack 인스턴스 `slack-relay`를 하나 더 둔다 | 나노클로는 Slack 앱 여러 개를 인스턴스로 함께 돌린다(`SLACK_INSTANCES`). 시연용 PC별 앱(`demo-v1`)은 그대로 두고 공용 봇은 덧붙인다. 다만 인스턴스별 API 주소는 지원하지 않아 `slack.ts`에 몇 줄 패치(아래)가 필요하다 — `SLACK_API_URL` 환경 변수는 모든 인스턴스에 같이 걸려서 쓰지 않는다 |
| 본인 확인(등록) | **DM 연결 코드** — 공용 봇 DM에 `연결` → 일회용 코드 → PC에서 `node scripts/naru.ts relay pair <코드>` | 공용 봇 DM에 말을 건 사람은 Slack이 이미 확인한 사용자다. "Sign in with Slack"과 같은 수준의 본인 확인을 OAuth 앱 설정·리디렉트 주소 없이 한다 (9장 "Slack 로그인으로 본인 확인"을 대신함) |
| Slack ↔ 중계 | 중계도 **Socket Mode** (중계가 Slack으로 나가는 연결) | Slack용 공개 주소·서명 검사가 필요 없다. 공개 주소는 PC가 들어올 곳만 |
| 시험 | **집 맥(개인 계정) + 회사 맥(회사 계정)** — 같은 공용 봇 DM인데 사람마다 자기 PC 나루가 대답 | 실제 모양 그대로. 두 계정 모두 naru-dev 워크스페이스에 있음 |
| 데이터 | 메시지 내용은 **저장하지도 로그에 남기지도 않는다**. 저장하는 것은 사용자 ID ↔ PC 토큰 해시, DM 대화방 id, PC 이름, 등록 시각뿐 | 9장 "데이터는 보관하지 않음" |
| PC 수 | 한 사람에 PC 하나. 새로 연결하면 그 사람의 이전 토큰은 폐기 | 라우팅이 단순하다. 여러 PC는 전사 단계에서 다시 본다 |

## 구조

```
                Slack (naru-dev, 공용 앱 "나루 공용")
                          ▲  Socket Mode (중계 → Slack, 밖으로 나가는 연결)
                          │  진짜 Bot Token·App Token은 여기 한 곳에만
                ┌─────────┴──────────┐
                │  중계 서버 naru-relay │  GCE e2-micro, Caddy HTTPS
                │  보낸 사람 → PC 찾기   │  메시지 내용 저장 안 함
                └──┬──────────────┬──┘
     wss (PC → 중계)│              │https /api/<메서드> (PC → 중계)
                   ▼              ▼
   [집 맥 나노클로 slack-relay]   [회사 맥 나노클로 slack-relay]
     (개인 계정 DM만 받음)          (회사 계정 DM만 받음)  
     기존 PC별 앱 slack 그대로       기존 PC별 앱 slack 그대로
```

- PC는 밖으로만 나간다(중계로 wss·https). 회사망·집 공유기 뒤에서도 들어오는 포트가 필요 없다
- 중계는 PC에 진짜 Slack 토큰을 주지 않는다. PC는 중계가 발급한 토큰(`xoxb-naru-…`, `xapp-naru-…`)으로 중계에만 말한다. 이 토큰으로 할 수 있는 일은 **자기 DM 대화방 안에서 공용 봇으로 말하기**뿐이다

## 흐름

| 상황 | 흐름 |
|---|---|
| 내가 공용 봇에 DM | Slack → 중계(Socket Mode `events_api`) → 대화방 id(`D…`)·보낸 사람으로 주인 PC를 찾음 → 그 PC 연결로 같은 봉투(envelope)를 넘김 → 나노클로 `slack-relay`가 받아 나루 그룹으로 |
| 나루가 대답 | 나노클로 → 중계 `/api/chat.postMessage`(PC 토큰) → 대화방이 그 사람 DM인지 확인 → 진짜 Bot Token으로 Slack에 보냄 → 결과를 그대로 돌려줌 |
| 버튼 카드 클릭(`[옮겨줘]` 등) | Slack → 중계(`interactive`, `payload.user.id`) → 주인 PC → 나노클로 `onAction` |
| 차트 이미지 보내기 | 나노클로 `files.uploadV2` → 중계 `files.getUploadURLExternal`(업로드 주소를 중계 주소로 바꿔 줌) → 파일 바이트를 중계로 → 중계가 Slack 업로드 주소로 → `files.completeUploadExternal`(그 DM인지 확인) |
| 내가 파일을 올림 | 이벤트 안 파일 주소(`url_private` 등)를 중계 주소 `/files/<id>`로 바꿔 넘김 → PC가 중계에서 내려받음(그 DM에 올라온 파일만) |
| 등록 안 한 사람이 DM | 중계가 설치 안내 한 줄로 대답 (같은 사람에게 1시간에 한 번) |
| 등록했는데 PC가 꺼짐·끊김 | 중계가 "PC가 꺼져 있거나 연결이 끊겨 있어요. PC를 켠 뒤 다시 보내 주세요" (1시간에 한 번). 메시지를 쌓아 두지 않는다 |
| 등록(연결 코드) | 공용 봇 DM에 `연결` → 중계가 일회용 코드(8자, 10분, 한 번) → PC에서 `naru.ts relay pair <코드>` → 중계가 그 사용자에 PC 토큰 2개 발급(이전 것 폐기) → `~/.naru/relay.env`에 저장 → 사람이 나노클로 `.env`에 붙임 → 나노클로 재시작 |
| 연결 해제 | 공용 봇 DM에 `연결 해제` 또는 PC에서 `naru.ts relay unpair` → 토큰 폐기 |

### 개인봇·공용 봇 혼용 (11/24 결정)

나노클로 하나가 개인봇(`slack`)과 공용 봇(`slack-relay`)을 **함께** 띄운다. 회사 정책에 따라 어느 쪽이든, 둘 다든 쓸 수 있다는 것을 보여 주는 것이 목표다.

| 구성 | 쓰는 곳 | 대화 | 나루가 먼저 보내는 것 |
|---|---|---|---|
| ① 개인봇만 | 파일럿·소규모 (사람마다 Slack 앱) | 개인봇 DM | 개인봇 DM |
| ② 공용 봇만 | 전사 (앱 하나 + 중계, 앱 설치 승인 한 번) | 공용 봇 DM | 공용 봇 DM (`notifyVia shared`) |
| ③ 혼용 | 전환 기간 | 둘 다 | 설정한 한쪽 (`notifyVia personal` 기본 / `shared`) |

- 두 DM은 같은 나루 그룹이라 기억·회의 목표·지시문을 공유하고, 대화 흐름(세션)만 따로다
- 먼저 보내는 것(아침 브리핑, 충돌 알림·버튼 카드, 10분 전 알림, 오류 알림)은 **한쪽으로만** 보낸다 — 양쪽이면 두 번 오고, 충돌 버튼은 알림이 간 DM의 대화에서만 이어진다
- `notifyVia`는 PC별 설정(profile). `naru.ts relay notify personal|shared`가 세 곳(브리핑 destination, naru-exec 충돌 알림 `--instance`, n8n notify-slack)을 함께 바꾸고 되돌린다 (R3-5)
- 이번 범위: 집 맥(시연 기준)은 ③ 혼용 + `personal`, 회사 맥은 R3-5에서 `shared`로 → 회사 맥에서 ②처럼 개인봇 없이 전부 되는지 확인

## 중계가 흉내 내는 Slack 범위

**Socket Mode (PC 쪽)**: `apps.connections.open`(PC 앱 토큰) → `wss://<중계>/socket?ticket=…`(30초, 한 번) → 연결되면 `{"type":"hello"}` → 봉투 넘김 → PC의 `{"envelope_id"}` 응답(ack)은 받아서 버림(Slack에는 중계가 받자마자 ack) → 중계가 10초마다 ping(클라이언트가 30초 안에 ping이 없으면 끊음) → 끊기면 PC가 알아서 다시 연결(@slack/socket-mode 기본 동작)

**Web API (`/api/<메서드>`)**: 아래 목록만, PC 토큰을 진짜 Bot Token으로 바꿔 Slack에 보낸다. 나머지는 모두 `{"ok":false,"error":"naru_relay_method_not_allowed"}`

| 메서드 | 허용 조건 |
|---|---|
| `auth.test` | 그대로 (공용 봇 정보) |
| `chat.postMessage`, `chat.update`, `chat.delete` | `channel`이 그 사람 DM(또는 그 사람 사용자 ID) |
| `conversations.open` | `users`가 그 사람 하나 |
| `conversations.info`, `conversations.history`, `conversations.replies` | 그 사람 DM |
| `users.info` | 그 사람 또는 공용 봇 |
| `reactions.add`, `reactions.remove` | 그 사람 DM |
| `assistant.threads.setStatus`, `setTitle`, `setSuggestedPrompts` | 그 사람 DM |
| `files.getUploadURLExternal`, `files.completeUploadExternal` (+ 업로드 주소) | 그 사람 DM, 10MB까지 |

- 넘기는 이벤트에서 `response_url`은 지운다 (PC가 Slack에 직접 보내는 길을 남기지 않음)
- 실제로 어댑터가 부르는 메서드는 R3-3에서 중계 로그(메서드 이름·결과 코드만)로 확인하고 목록을 맞춘다 (11/24 패키지에서 찾은 것: 위 목록 + `chat.scheduleMessage`·`chat.postEphemeral`·`views.*`·`pins.add`·`usergroups.list` — 뒤의 것들은 DM 나루에서 쓰지 않아 거부)

## 보안

- 진짜 Bot Token·App Token은 **중계 VM의 `/etc/naru-relay/relay.env`(root 600) 한 곳에만** (로컬 개발은 `relay/.env`). 저장소·문서·채팅에 값을 쓰지 않는다
- PC 토큰은 해시(SHA-256)로만 저장. 재등록·연결 해제 때 폐기. 새도 그 사람 DM에 봇 이름으로 말하는 것 이상은 못 한다
- 공용 앱 권한은 **DM 전용**(`slack/naru-shared-manifest.yaml`): 채널 이벤트·권한 없음 (9장 "Slack 매니페스트를 DM 전용으로 … 공용 봇에도 동일 적용")
- 워크스페이스(team id) 하나로 고정. 다른 워크스페이스·봇이 보낸 이벤트는 주인 찾기 없이 버린다
- **로그에 내용 금지**: 시각, 사용자 ID, 메서드, 결과 코드, 바이트 수만
- 중계는 메시지가 지나가는 곳이라 Slack만큼 믿을 수 있어야 한다 → 전사 단계는 회사 서버·회사 관리 계정으로
- VM: 열린 포트는 80·443만(Caddy), SSH는 IAP 터널로만(`gcloud compute ssh --tunnel-through-iap`, 구글 계정 인증, 22번은 인터넷에 열지 않음), 자동 보안 업데이트(unattended-upgrades), Node 22 버전 고정, 실행 의존성은 `ws` 하나(정확한 버전)
- 중계 프로세스는 전용 사용자·systemd 보호 옵션(`ProtectSystem=strict`, `NoNewPrivileges` 등), 127.0.0.1에만 바인딩하고 Caddy가 앞에서 받는다
- 연결 코드는 DM에서만 발급, 8자(혼동 문자 I·L·O·0·1을 뺀 31자), 10분, 한 번, 새로 받으면 이전 코드 무효. `/pair`는 IP마다 10분에 10번 틀리면 429 (코드를 받는 곳이 PC라 "같은 사람"을 알 수 없어 IP로 셈, 11/24 R3-1)
- 설치·꺼짐 안내 문구는 고정 문구(사용자 입력을 넣지 않음)

## PC 쪽 변경

### 나노클로 `src/channels/slack.ts` 패치 (naru-nanoclaw에 커밋) — 파일 `scripts/naru/nanoclaw-patches/slack-instance-api-url.patch`

인스턴스별 API 주소를 `.env`에서 읽어 어댑터에 넘긴다. 기본 앱(접미사 없음)은 `SLACK_API_URL`이 없으니 지금과 같다.

```diff
   const keys = {
     botToken: `SLACK_BOT_TOKEN${suffix}`,
     signingSecret: `SLACK_SIGNING_SECRET${suffix}`,
     appToken: `SLACK_APP_TOKEN${suffix}`,
+    apiUrl: `SLACK_API_URL${suffix}`,
   };
-  const env = readEnvFile([keys.botToken, keys.signingSecret, keys.appToken]);
+  const env = readEnvFile([keys.botToken, keys.signingSecret, keys.appToken, keys.apiUrl]);
 …
   const slackAdapter = createSlackAdapter({
     botToken,
     signingSecret: env[keys.signingSecret],
     appToken,
     mode: appToken ? 'socket' : 'webhook',
+    ...(env[keys.apiUrl] ? { apiUrl: env[keys.apiUrl] } : {}),
   });
```

- 각 PC에서 패치 파일을 `git apply` → 빌드·시험 → `naru: …` 커밋 (고정값 `9cceb160`은 그대로, doctor가 고정 커밋 위의 `setup: apply …`·`naru: …` 커밋을 정상으로 봄). naru main에는 올리지 않는다 (11/24: 집 맥 Slack 파일이 커밋 안 된 채였고, 새 PC는 마법사가 Slack을 직접 넣으므로)
- 스킬 재적용(`/add-slack`)이 `slack.ts`를 덮어쓰면 패치가 사라진다 → doctor가 패치가 있는지 본다

### 나노클로 `.env`에 붙는 줄 (`relay pair`가 `~/.naru/relay.env`로 만들어 줌)

```
SLACK_INSTANCES=relay
SLACK_API_URL_RELAY=https://<중계 주소>/api/
SLACK_BOT_TOKEN_RELAY=xoxb-naru-…   # 중계가 발급한 PC 토큰
SLACK_APP_TOKEN_RELAY=xapp-naru-…   # 중계가 발급한 PC 토큰
```

- 관리 명령은 나노클로 `.env`를 열지 않는다(2단계 원칙) → `relay pair`는 `~/.naru/relay.env`(600)에만 쓰고, 붙이는 것은 사람이 한다: `{ echo; cat ~/.naru/relay.env; } >> ~/nanoclaw/.env && rm ~/.naru/relay.env` (앞의 `echo`는 `.env` 마지막 줄에 줄바꿈이 없을 때 줄이 붙어 버리는 것을 막는다)
- `relay pair`는 중계 응답 모양(토큰 형식, `apiUrl`이 중계 주소와 같은지)을 먼저 검사한다 — `.env` 줄에 다른 값이 끼어들지 않게
- 나노클로 `.env` 읽기는 같은 키가 여러 번 있으면 **뒤의 것**을 쓴다(11/24 `src/env.ts` 확인) → 다시 연결할 때도 그대로 덧붙이면 된다

### 연결(wiring)

공용 봇 DM에 처음 말을 걸면 나노클로가 `slack-relay` 인스턴스의 새 대화방(`instance = slack-relay`)을 만든다. 2-B 회사 맥과 같은 방식으로 나루 그룹에 연결한다: `messaging-groups update … --unknown-sender-policy strict` → `wirings create … --instance slack-relay --sender-scope known --threads true`. 같은 channelType(`slack`)이라 owner(`slack:U…`)는 그대로 통한다.

### 관리 명령 (R3-2)

| 바꿀 것 | 내용 |
|---|---|
| `naru.ts relay pair <코드> [--url https://…] [--name <PC>]` | ✅ 중계에 등록. PC 이름은 `--name` 또는 호스트 이름(영문·숫자·`.-_`). 토큰은 `~/.naru/relay.env`(600)에만, 화면에 안 나옴. profile `relayUrl`·`relayDmPlatformId`를 채움(`name`은 안 건드림 — 집 맥이 새 PC로 보이지 않게) |
| `naru.ts relay status` | ✅ 중계 `/healthz`(Slack 소켓 연결 여부), `slack.ts` 패치, `relay.env`가 남았는지, 공용 봇 DM 대화방(instance `slack-relay`)이 strict인지·나루에 known으로 연결됐는지. 안 됐으면 **기본 DM 연결과 같은 설정**으로 만드는 `ncl` 명령을 보여 줌 (접근 설정은 사람이 직접) |
| `naru.ts relay unpair` | ✅ 해제 순서만 보여 줌 (DM `연결 해제` → 나노클로 `.env`의 `*_RELAY` 줄 지우기 → 재시작 → profile 지우기) |
| profile | ✅ `relayUrl`(https://호스트), `relayDmPlatformId`(slack:D…) |
| doctor | ✅ profile에 `relayUrl`이 있으면 `relay status`와 같은 줄을 덧붙임 |
| setup의 Slack DM 찾기 | ✅ 기본 인스턴스(`instance = slack`)만 봄 → 공용 봇 DM이 생겨도 "DM이 2개"로 멈추지 않음 |
| (R3-5 ✅ 코드) 알림 받을 봇 `notifyVia` | `naru.ts relay notify personal\|shared` (아래 R3-5 절): 아침 브리핑 destination(공용 봇 DM 대화방 이름), naru-exec notify_conflict `ncl messaging-groups send --instance slack-relay`(11/24 확인: `--instance` 지원), n8n notify-slack은 `shared`일 때만 Slack 노드 대신 HTTP Request → 중계 `/api/chat.postMessage`(n8n Slack 노드는 API 주소를 못 바꿈, update·setup이 profile대로 바꿔 가져옴) |

## 중계 서버 코드 (`relay/`, R3-1 — 11/24 완료)

naru-exec처럼 TypeScript, Node 22가 `.ts`를 바로 실행(빌드 없음). 실행 의존성은 `ws` 하나(Slack 쪽·PC 쪽 WebSocket 모두). 파일별 설명·경로 표는 [relay/README.md](../relay/README.md).

| 파일 | 하는 일 |
|---|---|
| `src/slack-socket.ts` | Slack Socket Mode 연결(진짜 App Token), 봉투 받자마자 ack, 15초 ping·45초 pong 없으면·`disconnect` 오면 다시 연결(1초부터 30초까지 늘림) |
| `src/router.ts` | 봉투 → 주인 찾기(DM 대화방 → 사용자 ID), `연결`·`연결 해제` 명령, 설치·꺼짐 안내, 워크스페이스·채널 이벤트 버림 |
| `src/pc-hub.ts` | PC WebSocket 서버(ticket 한 번·30초, hello, 10초 ping, 한 사람 한 연결) |
| `src/web-api.ts` | `/api/<메서드>` 허용 목록·대화방 검사·토큰 바꾸기 (폼·JSON 둘 다) |
| `src/files.ts` | 업로드 주소·파일 주소를 중계로 (그 사람만) |
| `src/store.ts` | 사용자 ↔ PC 토큰 해시·DM id·PC 이름 (`$RELAY_DATA_DIR/users.json`, 600, 바꿔 쓰기) |
| `src/pairing.ts` | 연결 코드, `/pair` 실패 제한, 안내 간격 |
| `src/slack-api.ts`, `src/server.ts`, `src/main.ts` | 진짜 Slack 호출, HTTP 경로·조립, 시작 |
| `test/` | 단위 9개 + 통합 14개: 가짜 Slack(Web API·소켓·업로드·파일)과, **나노클로 Slack 어댑터가 쓰는 `@slack/socket-mode` 2.0.7·`@slack/web-api` 7.19.0을 그대로 쓴 "PC" 둘** |

환경 변수(`relay/.env`, 이름만 `relay/.env.example`): `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_TEAM_ID`(선택), `RELAY_PUBLIC_URL`, `RELAY_PORT`(기본 8791), `RELAY_DATA_DIR`, `RELAY_INSTALL_URL`(선택).

### R3-1에서 확인한 것 (11/24)

| 확인 | 결과 |
|---|---|
| 두 사람 라우팅 | 같은 공용 봇에 A·B가 DM → A 메시지는 A PC에만, B는 B PC에만. Slack에는 받자마자 ack |
| PC 대답 | 자기 DM은 진짜 Bot Token으로 Slack에(본문에 PC 토큰 안 남음). 남의 DM·채널·허용 밖 메서드(`conversations.list` 등)·남의 `users.info`는 거부되고 Slack에 안 감 |
| 토큰 | PC 앱 토큰으로 API 호출 안 됨, 가짜 토큰 `invalid_auth`, 틀린·한 번 쓴 ticket은 WebSocket 401 |
| 파일 | `files.uploadV2`(차트) → 업로드 주소가 중계로 바뀌고 바이트 그대로 Slack에, 공유는 그 DM만. 올라온 파일 이벤트·응답의 `url_private(_download)`는 중계 `/files/<id>`로, 다른 사람 토큰으로는 404 |
| 버튼 | 클릭은 그 사람 PC로, `response_url` 지움. 남의 DM에서 온 것처럼 꾸민 클릭은 버림 |
| 꺼짐·미등록 | PC가 끊기면 꺼짐 안내 한 번(1시간), 그동안 메시지는 쌓지 않음 → 다시 켜면 그다음 메시지부터. 미등록 사람은 설치 안내 한 번 |
| 해제 | `연결 해제`·`/unpair` → 토큰 폐기·연결 끊김, 그 뒤 설치 안내 |
| 다시 연결 | Slack이 `disconnect`를 보내면 중계가 새로 연결 |
| 로그 | 메시지 내용·파일 바이트·토큰이 로그에 없음 |
| 의존성 | `ws` 8.18.x는 보안 권고(GHSA-58qx-3vcg-4xpx 등)가 있어 **8.23.0**으로, `npm audit` 0건 |

알아 둘 동작 (`@slack/socket-mode` 2.0.7 소스, 11/24):

- 중계가 재시작·잠깐 꺼져도 PC는 `apps.connections.open`을 다시 시도한다(자동 재연결일 때 재시도 100번·간격 1.3배씩, HTTP 502도 재시도). 그래서 중계 재배포는 PC 재시작 없이 된다
- 반대로 `invalid_auth`(연결 해제된 토큰)는 "복구 불가"라 PC가 다시 시도하지 않는다 → 해제 뒤 다시 쓰려면 새 코드로 연결하고 나노클로 재시작
- 같은 사람의 두 번째 연결이 오면 앞의 것을 닫는다(4000 replaced). 한 사람 PC 하나 원칙과 맞다

## R3-2: 집 맥에서 할 것 (나노클로 패치)

### 맥에 가기 전에 여기서 확인한 것 (11/24)

나노클로 `df750f67`(집 맥 고정 커밋의 upstream 부분) + channels 판 Slack 파일(집 맥과 같은 줄 번호 168·243)로 작업 공간에서 빌드해 봤다.

| 확인 | 결과 |
|---|---|
| 패치 적용 | `git apply --check` 통과, 4줄 추가·1줄 바꿈 |
| 나노클로 Slack 시험 | 패치 전·후 모두 `Test Files 3 passed`, `Tests 32 passed` (slack-registration·slack-instances-registration·slack-lib) |
| 빌드 | `pnpm run build`(tsc) 오류 없음 |
| **진짜 어댑터 ↔ 중계 ↔ 가짜 Slack** | 패치한 `slackInstanceBridgeFactory('relay')`를 `.env`의 `*_RELAY` 줄로 띄움 → ① 중계로 auth·Socket Mode 연결(instance `slack-relay`) ② DM → `onInbound`(`slack:DAAAAA1`) ③ `deliver` → 진짜 Bot Token으로 그 DM에 chat.postMessage ④ 버튼(`ncq:<질문>:<번호>`) → `onAction`(instance `slack-relay`) + 카드 수정 chat.update ⑤ 차트 파일 → 업로드·그 DM에 공유 |
| 어댑터가 실제로 부른 메서드 | `auth.test`, `chat.postMessage`, `users.info`, `chat.update`, `files.getUploadURLExternal`, `files.completeUploadExternal` — 모두 허용 목록 안 |


코드(관리 명령·패치 파일·시험 201개)는 11/24에 끝났다. 맥에서는 **나노클로에 패치를 넣고, 시연 DM이 그대로인지 확인한 뒤, naru-nanoclaw에 올린다.** 공용 봇은 아직 켜지지 않는다(`.env`에 `*_RELAY` 줄이 없으면 패치는 아무 일도 하지 않음).

### 1. 저장소 받기·스냅샷

```bash
cd ~/naru-ai
node scripts/naru.ts update
node scripts/naru.ts snapshot before-relay-patch
```

예상 결과: update는 관리 명령(`scripts/naru*`)·문서만 들어와 적용할 것 없이 doctor ✅, snapshot은 `~/naru-backups/<시각>-before-relay-patch/` 를 만들고 ⚠️ 없이 끝남

### 2. 나노클로 상태 확인 → Slack 설치 파일을 먼저 커밋

11/24 확인: 집 맥 `~/nanoclaw`에는 설치 마법사가 넣은 **Slack 채널 파일이 커밋 안 된 채로** 있다(`src/channels/slack*.ts`, `src/provisioning/`, `container/skills/slack-formatting/`, `package.json`·`pnpm-lock.yaml`·`src/channels/index.ts` 수정). 고정 커밋 `9cceb160`에는 onecli·opencode만 커밋돼 있다. 회사 맥은 마법사가 `setup: apply add-slack` 커밋을 만들었으므로 **집 맥도 같은 이름으로 커밋**한 뒤 패치를 그 위에 얹는다 (패치와 섞이지 않게).

```bash
cd ~/nanoclaw
git status --short
git diff --stat
```

예상 결과: `M package.json`, `M pnpm-lock.yaml`, `M src/channels/index.ts`와 `?? src/channels/slack….ts` 8개, `?? src/provisioning/`, `?? container/skills/slack-formatting/`. `git diff --stat`은 위 3파일만

- 이 목록 밖의 파일이 있으면 멈추고 알려 주기

```bash
git diff src/channels/index.ts
```

예상 결과: `+import './slack.js';`, `+import './slack-a2a-guard.js';` 두 줄 추가뿐

```bash
git add package.json pnpm-lock.yaml src/channels/index.ts src/channels/slack*.ts src/provisioning container/skills/slack-formatting
git commit -m "setup: apply add-slack"
git status --short
```

예상 결과: commit은 `… files changed`, 마지막 `git status --short`는 **아무것도 안 나옴**

### 3. 패치 넣기

```bash
git apply --check ~/naru-ai/scripts/naru/nanoclaw-patches/slack-instance-api-url.patch
git apply ~/naru-ai/scripts/naru/nanoclaw-patches/slack-instance-api-url.patch
git diff --stat
grep -n 'SLACK_API_URL' src/channels/slack.ts
```

예상 결과:

```
 src/channels/slack.ts | 5 ++++-
 1 file changed, 4 insertions(+), 1 deletion(-)
…:    // naru-ai: 인스턴스별 Slack API 주소 (공용 봇 중계 서버, docs/relay.md). 없으면 slack.com 그대로
…:    apiUrl: `SLACK_API_URL${suffix}`,
```

- `git apply --check`가 `patch does not apply`면 멈추고 알려 주기 (설치된 slack.ts가 다른 버전)

### 4. 빌드·시험 (패치는 아직 커밋하지 않은 상태)

```bash
pnpm run build
pnpm exec vitest run src/channels/slack-registration.test.ts src/channels/slack-instances-registration.test.ts src/channels/slack-lib.test.ts
```

예상 결과: build는 오류 없이 끝남, vitest는 `Test Files  3 passed (3)`, `Tests  32 passed (32)`

### 5. 패치 커밋 → 나노클로에 지금 커밋 기록 (안 하면 시작 거부)

나노클로는 정식 경로로 설치한 커밋을 `data/upgrade-state.json`에 적어 두고, 시작할 때 지금 코드와 다르면 **시작을 거부한다** (11/24 집 맥에서 겪음, troubleshooting 21번). 로컬 커밋은 확인·빌드·시험 뒤에 직접 기록한다 (upstream `docs/upgrade-recovery.md` "If you committed a local customization").

```bash
cd ~/nanoclaw
git add src/channels/slack.ts
git commit -m "naru: slack 인스턴스별 API 주소 (공용 봇 중계, naru-ai docs/relay.md)"
git status --short
git log --oneline -3
git show --stat --format='%h %s' HEAD
```

예상 결과: `git status --short`는 아무것도 안 나옴. log는 위에서부터 `naru: …`, `setup: apply add-slack`, `9cceb160 …`. 마지막은 `src/channels/slack.ts | 5 ++++-` 하나만

```bash
pnpm run build
pnpm exec tsx scripts/upgrade-state.ts set
pnpm exec tsx scripts/upgrade-state.ts get
git rev-parse HEAD
```

예상 결과: `get`의 commit과 `git rev-parse HEAD`가 같음

### 6. 나노클로 재시작 → 시연 DM 그대로인지

```bash
rm -f ~/nanoclaw/data/circuit-breaker.json
launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk '/com\.nanoclaw/{print $3; exit}')
sleep 15
launchctl list | grep nanoclaw
tail -n 100 ~/nanoclaw/logs/nanoclaw.log | grep -E "socket mode connected|tripwire" | tail -3
```

예상 결과: `<pid>  0  com.nanoclaw-v2-ad32e9f1` (가운데 `0`), nanoclaw.log에 `Slack socket mode connected`, tripwire 줄 없음

- `circuit-breaker.json`은 연속 크래시 기록이다. 앞서 죽은 적이 있으면 지워야 바로 시작한다 (없어도 문제없음)

그다음 Slack **개인봇(나루) DM**에서:
- "오늘 일정 알려줘" → 일정으로 대답 (첫 대답은 컨테이너가 뜨느라 30초쯤 걸릴 수 있음)
- "레포 동기화해줘" → 동기화 결과

백업 가지로 올리기 (naru main에는 올리지 않음):

```bash
git push naru HEAD:refs/heads/home-mac
```

예상 결과: `* [new branch] HEAD -> home-mac`

- **`config/versions.json`은 바꾸지 않는다.** 고정값은 그대로 `9cceb160`(새 PC가 받는 기준)이고, 각 PC는 그 위에 마법사 커밋(`setup: apply …`)과 패치 커밋(`naru: …`)을 자기 쪽에서 만든다. doctor는 고정 커밋 위에 이 두 종류만 있으면 정상으로 본다 (11/24 doctor 수정)
- naru main에 올리지 않는 이유: 새 PC는 main(= `9cceb160`)을 받아 마법사가 Slack을 직접 넣는다. main에 집 맥 Slack 커밋이 있으면 마법사 커밋과 겹친다. 회사 맥도 R3-4에서 같은 패치 파일을 `git apply` 하고 **같은 기록 단계(5번)** 를 한다

### 7. 확인

```bash
cd ~/naru-ai
node scripts/naru.ts update
node scripts/naru.ts doctor --mcp
```

예상 결과: "나노클로 버전"이 `✅ v2026.11.0-beta.1-11-g9cceb160 + 이 PC 마법사 커밋 1개 + naru 패치 1개`, 나머지도 전부 ✅ (profile에 `relayUrl`이 아직 없어 "공용 봇" 줄은 안 나옴)

**되돌리기**: 패치만 빼려면 `cd ~/nanoclaw && git reset --hard HEAD~1 && pnpm run build && pnpm exec tsx scripts/upgrade-state.ts set` → `rm -f data/circuit-breaker.json` → 나노클로 재시작 (`setup: apply add-slack` 커밋은 남겨 둔다 — 지금까지 쓰던 것과 같은 내용). 커밋이 바뀔 때마다 기록(`upgrade-state.ts set`)도 다시 한다

## R3-3: 배포 — 공용 앱·중계 VM·집 맥 연결

배포 파일: `relay/deploy/install.sh`(VM에서 root로, 다시 실행하면 코드만 바꿈), `relay/deploy/naru-relay.service`(systemd, 보호 옵션), `relay/deploy/Caddyfile.template`(HTTPS, 접근 로그 없음).

- 무료 등급 조건: `us-west1`·`us-central1`·`us-east1`의 e2-micro 1대, 표준 디스크 30GB, 외부 IP 청구 없음, 북미 밖으로 나가는 트래픽 월 1GB(대화·차트 수준이면 충분)
- 외부 IP는 임시 IP다. **VM을 멈췄다 켜면(stop/start) 바뀔 수 있어** 중계 주소(sslip.io)도 바뀐다 → 멈추지 않는다. 재부팅(reboot)은 그대로
- 진짜 Slack 토큰은 VM의 `/etc/naru-relay/relay.env`(root 600)에만 넣는다. 맥·저장소·채팅에 남기지 않는다

### 1. 저장소 받기

```bash
cd ~/naru-ai
node scripts/naru.ts update
```

예상 결과: `relay/deploy/`·문서만 들어와 적용할 것 없이 doctor ✅

### 2. 공용 Slack 앱 "나루 공용" 만들기 (naru-dev)

1. https://api.slack.com/apps → **Create New App** → **From a manifest** → 워크스페이스 **naru-dev** → Next
2. **YAML** 탭에 `~/naru-ai/slack/naru-shared-manifest.yaml` 내용을 통째로 붙여 넣기 → Next → **Create**
3. 왼쪽 **Install App** → **Install to naru-dev** → **Allow**
4. 왼쪽 **Basic Information** → **App-Level Tokens** → **Generate Token and Scopes** → 이름 `relay-socket`, **Add Scope** `connections:write` → **Generate** → 화면은 그대로 열어 둠 (`xapp-…`, 7번에서 복사)
5. 확인만: **Socket Mode** = On, **Interactivity & Shortcuts** = On, **App Home** → Messages Tab 켜짐·"Allow users to send Slash commands and messages from the messages tab" 체크

- Bot Token(`xoxb-…`)은 **OAuth & Permissions** → Bot User OAuth Token. 둘 다 7번에서 VM에 직접 붙여 넣는다

### 3. VM 만들기

```bash
gcloud config set compute/zone us-west1-b
gcloud compute instances create naru-relay \
  --machine-type=e2-micro \
  --image-family=debian-12 --image-project=debian-cloud \
  --boot-disk-size=30GB --boot-disk-type=pd-standard \
  --tags=naru-relay
```

예상 결과 (1분쯤):

```
Created [https://www.googleapis.com/compute/v1/projects/naru-ai/zones/us-west1-b/instances/naru-relay].
NAME        ZONE        MACHINE_TYPE  PREEMPTIBLE  INTERNAL_IP  EXTERNAL_IP    STATUS
naru-relay  us-west1-b  e2-micro                   10.138.0.2   34.xx.xx.xx    RUNNING
```

- `The resource 'projects/naru-ai/global/networks/default' was not found` → `gcloud compute networks create default --subnet-mode=auto` 뒤 다시

### 4. 방화벽 (80·443만 이 VM에)

```bash
gcloud compute firewall-rules create naru-relay-web \
  --network=default --direction=INGRESS --action=ALLOW \
  --rules=tcp:80,tcp:443 --target-tags=naru-relay --source-ranges=0.0.0.0/0
gcloud compute instances describe naru-relay --format='get(networkInterfaces[0].accessConfigs[0].natIP)'
```

예상 결과: `Creating firewall...done.` 그리고 외부 IP 한 줄(예: `34.82.10.20`) → **중계 주소는 `https://34-82-10-20.sslip.io`** (점을 대시로)

SSH(22)는 처음부터 **구글 IAP 터널로만** 연다 (R3-6 결정: 인터넷 전체에서 22번에 닿지 않게). 프로젝트 기본 규칙 `default-allow-ssh`(22, 전 세계)·`default-allow-rdp`(3389)는 지운다:

```bash
gcloud services enable iap.googleapis.com
gcloud compute firewall-rules create naru-relay-ssh-iap \
  --network=default --direction=INGRESS --action=ALLOW \
  --rules=tcp:22 --target-tags=naru-relay --source-ranges=35.235.240.0/20
gcloud compute firewall-rules delete default-allow-ssh default-allow-rdp --quiet
```

- `35.235.240.0/20`은 구글 IAP가 VM에 들어올 때 쓰는 주소대. 콘솔의 브라우저 **SSH** 버튼도 이 길로 들어간다
- 이후 `gcloud compute ssh`·`scp`에는 늘 `--tunnel-through-iap`를 붙인다 (이 문서의 명령은 모두 붙어 있음)
- 이미 R3-3을 지난 VM(11/24 집 맥)은 R3-6 4번에서 같은 일을 한다

### 5. 중계 코드 올리기·설치

```bash
cd ~/naru-ai
git archive -o /tmp/naru-relay.tgz HEAD relay
gcloud compute scp --tunnel-through-iap /tmp/naru-relay.tgz naru-relay:/tmp/
gcloud compute ssh naru-relay --tunnel-through-iap --command='tar -xzf /tmp/naru-relay.tgz -C /tmp relay/deploy/install.sh && sudo bash /tmp/relay/deploy/install.sh /tmp/naru-relay.tgz'
```

- 처음 `gcloud compute scp`는 SSH 키(`~/.ssh/google_compute_engine`)를 만든다 → 암호 물으면 Enter 두 번(빈 암호) 또는 원하는 암호

예상 결과 (2~4분, 마지막 몇 줄):

```
== 중계 주소: https://34-82-10-20.sslip.io
…
v22.23.4
v2.x.x …
…
⚠️  /etc/naru-relay/relay.env 에 값이 비어 있음: SLACK_BOT_TOKEN SLACK_APP_TOKEN
   sudoedit /etc/naru-relay/relay.env 로 채운 뒤: sudo systemctl restart naru-relay
```

- `Node 체크섬 불일치` → 멈추고 알려 주기 (내려받은 파일이 이상함)

### 6. (처음 한 번) 중계 주소 확인

```bash
curl -s https://34-82-10-20.sslip.io/healthz; echo
```

예상 결과: `502` 응답 또는 빈 줄 (Caddy·인증서는 됐고 중계는 아직 토큰이 없어 안 뜸) — `curl: (60) SSL certificate problem`·`Could not resolve host`면 30초 뒤 다시, 계속이면 알려 주기

### 7. 토큰 넣기 (VM에서)

```bash
gcloud compute ssh naru-relay --tunnel-through-iap
sudoedit /etc/naru-relay/relay.env
```

편집기(nano)에서 두 줄의 `=` 뒤에 붙여 넣기 (따옴표 없이):
- `SLACK_BOT_TOKEN=` ← 2번 OAuth & Permissions 의 `xoxb-…`
- `SLACK_APP_TOKEN=` ← 2번 4단계의 `xapp-…`
- 나머지 줄(`RELAY_PUBLIC_URL=https://…sslip.io` 등)은 그대로. 저장: Ctrl+O → Enter → Ctrl+X

```bash
sudo systemctl restart naru-relay
sleep 3
sudo journalctl -u naru-relay -n 5 --no-pager -o cat
curl -s http://127.0.0.1:8791/healthz; echo
exit
```

예상 결과:

```
{"t":"…","kind":"listen","host":"127.0.0.1","port":8791}
{"t":"…","kind":"start","team":"T0…","bot":"U0…","paired":0}
{"t":"…","kind":"slack_socket","state":"connected"}
{"ok":true,"slack":true}
```

- `설정 오류: SLACK_BOT_TOKEN이 없거나 xoxb- 형식이 아님` → 붙여 넣기가 잘못됨(앞뒤 공백·따옴표) → 다시 sudoedit
- `auth.test 실패: invalid_auth` → 토큰이 다른 앱 것이거나 앱을 설치(2번 3단계) 안 함

### 8. 맥에서 중계 확인·주소 저장

```bash
curl -s https://34-82-10-20.sslip.io/healthz; echo
cd ~/naru-ai
node scripts/naru.ts profile set relayUrl https://34-82-10-20.sslip.io
```

예상 결과: `{"ok":true,"slack":true}`, `저장: relayUrl → …/.naru/profile.json`

### 9. 공용 봇 DM에서 연결 코드 받기

Slack(개인 계정) → 왼쪽 **앱** → **나루 공용** → **메시지** 탭에 `연결` 보내기

예상 결과: 공용 봇이 ``연결 코드: `ABCD-EFGH` (10분 동안 한 번만 쓸 수 있어요)``와 PC에서 칠 명령으로 대답

### 10. 집 맥 등록

```bash
cd ~/naru-ai
node scripts/naru.ts relay pair ABCD-EFGH --name home-mac
```

예상 결과:

```
✅ 연결됨: Slack 사용자 U0CG6C8LUD7, 공용 봇 DM D0…, PC home-mac
   PC 토큰은 /Users/<내 계정>/.naru/relay.env (권한 600)에만 썼습니다 (화면에 출력하지 않음)
…
```

공용 봇 DM에는 "PC `home-mac`와 연결됐어요"

### 11. 나노클로 `.env`에 붙이기 → 재시작

```bash
{ echo; cat ~/.naru/relay.env; } >> ~/nanoclaw/.env && rm ~/.naru/relay.env
grep -c '^SLACK_[A-Z_]*_RELAY=' ~/nanoclaw/.env
grep -c '^SLACK_INSTANCES=relay$' ~/nanoclaw/.env
launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk '/com\.nanoclaw/{print $3; exit}')
sleep 15
launchctl list | grep nanoclaw
tail -n 80 ~/nanoclaw/logs/nanoclaw.log | grep -E "socket mode connected|tripwire" | tail -5
```

예상 결과: `3`, `1`, `<pid>  0  com.nanoclaw-v2-ad32e9f1`, 로그에 `Slack socket mode connected`가 이번 재시작 시각으로 **두 줄**(개인봇·공용 봇), tripwire 줄 없음

- 한 줄뿐이면: 중계 journal(아래)에 `pc_socket` 줄이 있는지, `relay status`의 중계 서버·패치 줄

- `.env`만 바뀌고 코드는 그대로라 tripwire(troubleshooting 21번)는 걸리지 않는다
- 중계 쪽 확인: `gcloud compute ssh naru-relay --tunnel-through-iap --command='sudo journalctl -u naru-relay -n 5 --no-pager -o cat'` → `{"kind":"pc_socket","state":"connected","user":"U0CG6C8LUD7"}`

### 12. 공용 봇 DM 대화방을 나루에 연결

공용 봇 DM에 `안녕` 한 번 보내기 → 나노클로가 공용 봇 대화방을 만든다 (아직 대답 없음 또는 "등록되지 않음" 안내가 정상. **등록 카드가 와도 누르지 않는다** — Reject하면 대화방이 거절됨)

```bash
cd ~/naru-ai
node scripts/naru.ts relay status
```

예상 결과: `공용 봇 DM … unknown_sender_policy <strict가 아닌 값>` 실패 줄과 `❌ 공용 봇 연결 나루 그룹에 연결 안 됨`, 각 줄 아래 `→` 명령 두 개 (`… messaging-groups update --id mg-… --unknown-sender-policy strict`, `… wirings create --messaging-group-id mg-… --agent-group-id ag-… --sender-scope known …`)

→ **나온 명령 두 개를 그대로** 차례로 실행 → 다시:

```bash
node scripts/naru.ts relay status
```

예상 결과: `✅ 중계 서버`, `✅ 공용 봇 패치`, `✅ 공용 봇 DM … strict`, `✅ 공용 봇 연결 나루 그룹, known…` → `✅ 모두 정상`

- `⚠️ 공용 봇 DM 대화방 없음` → 11번 재시작 뒤 DM을 보냈는지, 중계 journal에 `pc_socket connected`가 있는지

### 13. 공용 봇 DM에서 확인

| 보낼 것 | 확인 |
|---|---|
| `안녕` | 공용 봇 이름으로 나루가 대답 |
| `오늘 일정 알려줘` | n8n 도구로 일정 대답 |
| `레포 동기화해줘` | 동기화 결과 |
| `회의 분석해줘` | 차트 이미지(파일 업로드) + 줄일 제안 (숫자는 시드를 넣은 주에 따라 meeting-diet.md와 다를 수 있음) |
| `2주 동안 회의 시간 20% 줄이기로 하자` | 버튼 카드 "회의 목표" [기억해줘]/[취소] → **[취소]** 누름 → 카드가 결과로 바뀜(버튼이 중계를 거쳐 PC로 오는지 확인, 목표는 안 만들어짐) |

그리고 **개인봇(나루) DM**에서 `오늘 일정 알려줘` → 그대로 대답 (혼용 확인)

### 14. 점검

```bash
cd ~/naru-ai
node scripts/naru.ts doctor --mcp
gcloud compute ssh naru-relay --tunnel-through-iap --command="sudo journalctl -u naru-relay --since '30 min ago' --no-pager -o cat | grep -o '\"method\":\"[a-zA-Z.]*\"' | sort | uniq -c"
gcloud compute ssh naru-relay --tunnel-through-iap --command="sudo journalctl -u naru-relay --since '30 min ago' --no-pager -o cat | grep -c naru_relay_"
```

예상 결과: doctor 전부 ✅(공용 봇 줄 포함), 메서드 목록은 `auth.test`·`chat.postMessage`·`users.info`·`chat.update`·`files.getUploadURLExternal`·`files.completeUploadExternal`·`apps.connections.open` 정도, 마지막 줄 `0`(거부된 요청 없음)

- 0이 아니면 그 줄을 보여 주기 (허용 목록에 빠진 메서드가 있다는 뜻 → R3-3에서 맞춘다)

**되돌리기**: 나노클로 `.env`에서 `SLACK_INSTANCES=relay`·`*_RELAY` 줄을 지우고 재시작 → 개인봇만 남음. 중계는 `gcloud compute instances stop naru-relay`(주소가 바뀔 수 있음) 또는 `delete`

### 다시 배포 (코드 바꾼 뒤)

```bash
cd ~/naru-ai && node scripts/naru.ts update
git archive -o /tmp/naru-relay.tgz HEAD relay
gcloud compute scp --tunnel-through-iap /tmp/naru-relay.tgz naru-relay:/tmp/
gcloud compute ssh naru-relay --tunnel-through-iap --command='tar -xzf /tmp/naru-relay.tgz -C /tmp relay/deploy/install.sh && sudo bash /tmp/relay/deploy/install.sh /tmp/naru-relay.tgz'
```

→ 코드만 바뀌고 `relay.env`·연결 기록은 그대로. PC는 잠깐 끊겼다가 스스로 다시 붙는다 (R3-1 확인)

**gcloud가 없는 PC(회사 맥)에서** (11/25): `git archive -o ~/Desktop/naru-relay.tgz HEAD relay` → GCP 콘솔 `naru-relay` **SSH** 창 오른쪽 위 **UPLOAD FILE**로 올림(내 홈 폴더로 감) → `tar -xzf ~/naru-relay.tgz -C ~ relay/deploy/install.sh && sudo bash ~/relay/deploy/install.sh ~/naru-relay.tgz` → `sudo naru-relay-switch status` → `rm -rf ~/relay ~/naru-relay.tgz`. `/tmp`에는 다른 SSH 사용자(집 맥 gcloud)가 올린 옛 파일이 있을 수 있어 홈 폴더를 쓴다

## R3-5: 알림 받을 봇 `notifyVia` (personal ↔ shared)

대화는 개인봇·공용 봇 DM 어느 쪽에서나 된다. 나루가 **먼저** 보내는 것만 한쪽으로 모은다. `node scripts/naru.ts relay notify personal|shared` 한 명령이 세 곳을 함께 바꾸고 되돌린다 (먼저 스냅샷 `*-before-notify-<봇>`).

| 알림 | personal (기본) | shared | 바꾸는 방법 |
|---|---|---|---|
| 아침 브리핑, 회의 목표 결과 보고, 대화로 만든 루틴 | 개인봇 DM (`destination`) | 공용 봇 DM (`relayDestination`) | profile → `briefing.ts sync`가 지시문의 보낼 곳을 다시 씀 → 그룹 재시작 |
| 충돌 알림 버튼 카드 (naru-exec notify_conflict) | 개인봇 DM 세션 | 공용 봇 DM 세션 (`--instance slack-relay`) | `~/.naru/notify-route.json` (알림마다 읽음, 재시작 없음) |
| n8n 직접 알림 (10분 전, 오류, 알림만, 전달 실패) | Slack 노드 (`naru-slack-bot`) | HTTP Request → 중계 `/api/chat.postMessage` (`naru-relay-bot`) | `notify-slack`만 profile대로 바꿔 가져오기·게시 → n8n 재시작 |

- 저장소의 `notify-slack.json`은 Slack 노드 그대로 둔다. shared인 PC에서만 `renderWorkflow`가 바꿔 가져온다(update·setup도 같은 규칙)
- n8n이 중계에 보낼 때 쓰는 것은 그 PC의 **공용 봇 PC 토큰**(`xoxb-naru-…`, 나노클로 `.env`의 `SLACK_BOT_TOKEN_RELAY`). 중계는 그 사람 DM으로만 보내게 한다
- 이미 만든 회의 목표 보고·루틴 예약 작업은 만들 때의 보낼 곳을 그대로 쓴다 (`ncl tasks list`, 바꾸려면 다시 만들기)
- `relay pair`로 다시 연결하면(R3-7 포함) 공용 봇 DM·PC 토큰이 바뀐다 → n8n `naru-relay-bot` 자격 증명을 새 토큰으로 바꾸고 `relay notify shared`를 다시 실행 (`relay status`가 어긋남을 ❌로 알려 줌)

### 집 맥에서 확인 (shared로 바꿨다가 personal로 되돌리기)

집 맥은 시연 기준이라 확인이 끝나면 personal로 되돌린다. 회사 맥은 R3-4 연결 뒤 같은 순서로 shared로 두고 끝낸다.

**1. 받기**

```bash
cd ~/naru-ai
node scripts/naru.ts update
```

예상 결과: `naru-exec 재시작`(충돌 알림 경로 기능), doctor ✅

**2. n8n 자격 증명 `naru-relay-bot` 만들기** (토큰을 화면에 띄우지 않고 클립보드로)

```bash
grep '^SLACK_BOT_TOKEN_RELAY=' ~/nanoclaw/.env | cut -d= -f2- | tr -d '\n' | pbcopy
```

→ n8n(http://localhost:5678) → **Overview → Credentials → Create credential** → **Bearer Auth** 검색 → 이름 `naru-relay-bot`(그대로), **Bearer Token** 칸에 ⌘V → **Save**

- 출력은 없다(클립보드로만). 붙여 넣은 뒤 다른 것을 한 번 복사해 클립보드를 덮어 두면 좋다

**3. 바꾸기 전에 계획 보기**

```bash
node scripts/naru.ts relay notify shared --dry-run
```

예상 결과:

```
알림 받을 봇을 공용 봇(shared)으로 바꿉니다:
  1. 브리핑·목표 보고·루틴 보낼 곳  slack-mg-17944 → slack-mg-…  (지시문 sync, 나루 그룹 재시작)
  2. 충돌 알림 버튼 카드            ~/.naru/notify-route.json 에 instance slack-relay, slack:D0…
  3. n8n 알림(10분 전·오류·알림만)  notify-slack 을 중계 https://136-67-90-26.sslip.io/api/chat.postMessage 로 (…)
ℹ️  --dry-run: 바꾸지 않음
```

- `n8n 자격 증명 naru-relay-bot … 이 필요합니다` → 2번
- `공용 봇 연결이 아직 정상이 아닙니다` → `relay status`의 ❌ 줄부터
- `destination 이 나루 그룹에 없습니다` → `ncl destinations list` 출력을 보여 주기

**4. 바꾸기**

```bash
node scripts/naru.ts relay notify shared
```

→ `진행하려면 yes:`에 `yes`. 예상 결과 (1~2분, 스냅샷·n8n 재시작 포함):

```
→ 스냅샷 before-notify-shared
→ profile notifyVia=shared, relayDestination=slack-mg-…
→ 충돌 알림 → 공용 봇 DM
→ n8n notify-slack → 공용 봇 중계
→ n8n 재시작
→ n8n 응답 확인
→ 지시문 sync (보낼 곳)
→ 나루 그룹 재시작
ℹ️  이미 만들어 둔 회의 목표 보고·대화로 만든 루틴은 …
```

```bash
node scripts/naru.ts relay notify
node scripts/naru.ts doctor --mcp
```

예상 결과: `✅ 알림 받을 봇: 공용 봇 (shared): 브리핑 slack-mg-…, 충돌 알림 slack:D0…, n8n 알림 중계`, doctor 전부 ✅

**5. 세 가지 알림이 공용 봇 DM으로 오는지**

| 하는 것 | 공용 봇 DM에 오는 것 | 개인봇 DM |
|---|---|---|
| `node scripts/briefing.ts run` | 아침 브리핑 (1~2분) | 안 옴 |
| `cd ~/naru-ai/naru-exec && npm run notify -- --sample` | "일정 재조정" 카드 [옮겨줘]/[그대로 둬] → **[그대로 둬]** → "그대로 둘게요." (가짜 일정이라 [옮겨줘]는 not_found) | 안 옴 |
| 구글 캘린더 "나루 데모"에 **지금부터 12분 뒤** 시작하는 회의 하나 만들기 | 2분쯤 뒤 `⏰ 10분 뒤 *…*` (n8n → 중계) | 안 옴 |

- `npm run notify` 결과에 `"via": "shared"`가 보인다
- 10분 전 알림이 안 오면: n8n → Executions에서 `notify-slack` 실행의 `Send to Naru DM`·`Done` 오류를 보기 (`naru_relay_…`면 중계 로그도), 끝난 뒤 만든 회의는 지운다

**6. 되돌리기 (집 맥은 시연 기준이라 personal로)**

```bash
cd ~/naru-ai
node scripts/naru.ts relay notify personal --yes
node scripts/naru.ts relay notify
node scripts/naru.ts doctor --mcp
```

예상 결과: `✅ 알림 받을 봇: 개인봇 (personal, 기본)`, doctor ✅. 확인으로 `npm run notify -- --sample`(naru-exec 폴더) → 카드가 **개인봇** DM에 (`"via": "personal"`) → [그대로 둬]

- n8n 자격 증명 `naru-relay-bot`은 남겨 둬도 된다 (personal이면 쓰지 않음)

## R3-6: 보안 점검·되돌리기 리허설

두 점검 도구 (둘 다 읽기만, 비밀값을 출력하지 않음):

| 도구 | 어디서 | 보는 것 |
|---|---|---|
| `node scripts/naru.ts relay audit` | 맥 | 이 PC의 공용 봇 PC 토큰으로 **막혀야 하는 요청**을 중계에 보내 막히는지: 토큰 없음·가짜 토큰·Slack 토큰 모양·앱/봇 토큰 바꿔 쓰기·가짜 소켓 ticket·틀린 연결 코드, 허용 목록 밖 메서드(채널 목록·사용자 목록·채널 참여), 남의 채널·DM에 보내기·읽기·고치기·DM 열기·사용자 정보, 20MB 파일, 파일을 다른 채널에도 공유, 모르는 파일·업로드 주소, HTTPS 머리말·http→https. 막히는 요청은 Slack까지 가지 않는다(가짜 id만 씀). 연결 해제 뒤에 돌리면 "PC 토큰 폐기됨" |
| `relay/deploy/audit.sh` | VM (맥에서 ssh로 넘김) | 서비스가 root 아닌 naru-relay로 도는지, 바깥에 열린 TCP가 22·80·443뿐인지, 8791은 127.0.0.1만·Caddy 관리 포트 꺼짐, 비밀값·연결 기록·데이터 폴더 권한, naru-relay가 코드를 못 고치고 relay.env를 못 읽는지, 연결 기록·로그에 토큰 원문·메시지 본문 칸이 없는지, Caddy 접근 로그 없음, 자동 보안 업데이트·밀린 업데이트·재부팅 필요, SSH 암호·root 로그인 |

`relay audit`의 통합 시험(`relay/test/audit.test.ts`)이 진짜 중계 코드에 대고 같은 점검을 돌려 "모두 막힘 + Slack에 간 요청은 auth.test뿐 + 연결 해제 뒤 폐기"를 확인한다.

### 1. 받기

```bash
cd ~/naru-ai
node scripts/naru.ts update
```

예상 결과: scripts·relay·문서만 바뀜, doctor ✅

### 2. PC 쪽 점검

```bash
node scripts/naru.ts relay audit
```

예상 결과 (25줄쯤, 끝줄이 중요):

```
공용 봇 중계 점검: https://136-67-90-26.sslip.io (막혀야 하는 요청만 보냄, 토큰은 출력하지 않음)

✅ 중계 응답          healthz ok, Slack 소켓 연결됨 (인증서 정상)
✅ HTTPS 머리말        HSTS 있음, Server 숨김
✅ http → https       HTTP 308 → https
✅ 토큰 없이 API       거부됨 (invalid_auth)
…
✅ PC 토큰            살아 있음 (auth.test ok)
✅ 남의 DM에 보내기    거부됨 (naru_relay_channel_not_allowed)
…
✅ 모르는 업로드 주소   404

✅ 모두 막힘 (중계 점검 통과)
```

- ❌가 하나라도 있으면 그 줄을 보여 주기 (특히 "통과됨 — 막혀야 하는 요청")
- ⚠️ `기대 …, 실제 …`는 막히긴 했는데 다른 이유일 수 있음 → 그 줄을 보여 주기

### 3. VM 쪽 점검 (지금은 아직 22번이 열려 있으니 IAP 없이도 됨 — 4번 뒤에 한 번 더)

```bash
cd ~/naru-ai
gcloud compute ssh naru-relay --command='sudo bash -s' < relay/deploy/audit.sh
```

예상 결과: `== 서비스`·`== 열린 포트`·`== 파일 권한`·`== 비밀값·내용이 남지 않는지`·`== 보안 업데이트·SSH`·`== 버전` 아래 ✅ 줄들, 끝에 `✅ VM 점검 통과` 또는 `⚠️ 실패 없음, 확인할 것 N개`

- `⚠️ 밀린 보안 업데이트 N개` → 하루 안에 자동 적용됨. 바로 하려면 `gcloud compute ssh naru-relay --command='sudo unattended-upgrade -v'`
- `⚠️ 재부팅 필요` → `gcloud compute ssh naru-relay --command='sudo reboot'` (IP 그대로, 중계·Caddy 자동 시작, PC는 다시 붙음). **stop/start는 하지 않는다**
- `❌ 바깥에 열린 TCP … 5355=systemd-resolve` (11/24 집 맥 VM): Debian GCE 이미지의 systemd-resolved가 LLMNR(5355)을 모든 주소에 연다. GCP 방화벽이 막고 있어 바깥에서는 닿지 않지만 VM에서도 끈다 → install.sh 다시 실행(LLMNR·mDNS 끄는 설정 추가됨, "다시 배포" 명령)
- ❌ 줄은 그대로 보여 주기
- (4번을 마친 뒤에는 이 명령들에도 `--tunnel-through-iap`를 붙인다)

### 4. SSH를 IAP 터널로만 (인터넷 전체에 열린 22·3389 닫기)

지금 프로젝트 기본 규칙 `default-allow-ssh`가 22번을 **전 세계**에, `default-allow-rdp`가 3389번을 열어 두고 있다 (3389는 이 VM에서 듣는 것이 없지만 규칙은 남아 있음). 구글 IAP 주소대에서만 22번을 받게 바꾼다.

**4-1. 지금 규칙·VM 보기**

```bash
gcloud compute instances list --format='table(name,zone.basename(),status)'
gcloud compute firewall-rules list --format='table(name,sourceRanges.list():label=SRC,allowed[].map().firewall_rule().list():label=ALLOW,targetTags.list():label=TAGS)'
```

예상 결과: VM은 `naru-relay` 하나. 규칙은 `default-allow-icmp`·`default-allow-internal`·`default-allow-rdp`(0.0.0.0/0 tcp:3389)·`default-allow-ssh`(0.0.0.0/0 tcp:22)·`naru-relay-web`(tcp:80,tcp:443, naru-relay)

- VM이 둘 이상이면 멈추고 알려 주기 (기본 규칙은 프로젝트의 모든 VM에 걸림)

**4-2. IAP 켜고 IAP 주소대만 22번 허용**

```bash
gcloud services enable iap.googleapis.com
gcloud compute firewall-rules create naru-relay-ssh-iap \
  --network=default --direction=INGRESS --action=ALLOW \
  --rules=tcp:22 --target-tags=naru-relay --source-ranges=35.235.240.0/20
```

예상 결과: `Operation "operations/…" finished successfully.`, `Creating firewall...done.`

**4-3. IAP로 들어가지는지 먼저 확인** (닫기 전에)

```bash
gcloud compute ssh naru-relay --tunnel-through-iap --command='echo iap-ok'
```

예상 결과: `iap-ok` (처음엔 수십 초, `consider installing NumPy` 경고는 무시)

- `failed to connect to backend` / `4033 'not authorized'` → 4-2 규칙 이름·태그 확인, 1분 뒤 다시. **4-4로 넘어가지 않는다**

**4-4. 전 세계에 열린 규칙 지우기**

```bash
gcloud compute firewall-rules delete default-allow-ssh default-allow-rdp --quiet
nc -vz -G 5 136.67.90.26 22
gcloud compute ssh naru-relay --tunnel-through-iap --command='echo still-ok'
```

예상 결과: `Deleted …default-allow-ssh`, `Deleted …default-allow-rdp`, `nc: connectx to 136.67.90.26 port 22 (tcp) failed: Operation timed out` (인터넷에서 22번에 안 닿음 = 정상), `still-ok`

- 이제부터 ssh·scp는 늘 `--tunnel-through-iap` (이 문서의 명령은 모두 붙어 있음). 콘솔 **SSH** 버튼도 그대로 된다
- 회사망에서 IAP가 인증서 오류로 안 되면: `gcloud config set core/custom_ca_certs_file ~/.naru/corp-ca.pem` (회사 맥 corp-ca 단계에서 만든 파일)
- 되돌리기(문제가 생기면): `gcloud compute firewall-rules create default-allow-ssh --network=default --allow=tcp:22 --source-ranges=0.0.0.0/0`

**4-5. VM 점검 한 번 더 (IAP로)**

```bash
gcloud compute ssh naru-relay --tunnel-through-iap --command='sudo bash -s' < relay/deploy/audit.sh
```

### 5. 토큰 폐기·되돌리기 리허설 (공용 봇 빼기 → 다시 붙이기)

공용 봇 연결을 끊었을 때 PC 토큰이 바로 무효가 되는지, 공용 봇을 빼도 개인봇은 그대로인지(① 개인봇만 구성), 다시 붙이면 원래대로 되는지 본다.

**5-1. 연결 해제** — 공용 봇 DM에 `연결 해제`

예상 결과: "연결을 해제했어요. 다시 연결하려면 `연결`이라고 보내 주세요."

**5-2. 토큰이 폐기됐는지**

```bash
cd ~/naru-ai
node scripts/naru.ts relay audit
```

예상 결과: `ℹ️ PC 토큰 폐기됨 (invalid_auth) — 연결 해제 뒤라면 정상…`, `✅ 폐기된 앱 토큰으로 소켓 주소 거부됨 (invalid_auth)`, 끝줄 ✅

그리고 공용 봇 DM에 `안녕` → 공용 봇이 "연결된 PC 나루가 없어요…" 안내 (1시간에 한 번), **개인봇(나루) DM**에 `오늘 일정 알려줘` → 그대로 대답

**5-3. 나노클로에서 공용 봇 빼기 (① 개인봇만)**

```bash
cp ~/nanoclaw/.env ~/nanoclaw/.env.before-r36
sed -i '' -e '/^SLACK_INSTANCES=relay$/d' -e '/^SLACK_[A-Z_]*_RELAY=/d' -e '/^# 나루 공용 봇 (/d' ~/nanoclaw/.env
grep -c 'RELAY' ~/nanoclaw/.env
launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk '/com\.nanoclaw/{print $3; exit}')
sleep 15
launchctl list | grep nanoclaw
```

예상 결과: `0`, `<pid>  0  com.nanoclaw-v2-…` → 개인봇 DM에 `오늘 일정 알려줘` → 대답

- `.env.before-r36`은 되돌릴 때 쓰는 사본 (내용은 열지 않는다). 리허설이 끝나면 `rm ~/nanoclaw/.env.before-r36`
- 이때 `relay status`·`doctor`의 공용 봇 줄은 ❌가 정상 (빼 놓았으므로)

**5-4. 다시 붙이기** — R3-3 9~11번과 같다

1. 공용 봇 DM에 `연결` → 코드
2. `node scripts/naru.ts relay pair <코드> --name home-mac`
3. `{ echo; cat ~/.naru/relay.env; } >> ~/nanoclaw/.env && rm ~/.naru/relay.env` → 나노클로 재시작(5-3의 kickstart 두 줄)
4. `node scripts/naru.ts relay status` → `✅ 모두 정상` (같은 사람·같은 봇이라 DM 대화방·연결은 그대로 남아 있어 12번은 필요 없음)
5. 공용 봇 DM에 `안녕` → 나루가 대답

**5-5. n8n 자격 증명을 새 PC 토큰으로** (다시 연결하면 토큰이 바뀜. 지금 personal이라 당장 쓰지는 않지만 맞춰 둠)

```bash
grep '^SLACK_BOT_TOKEN_RELAY=' ~/nanoclaw/.env | cut -d= -f2- | tr -d '\n' | pbcopy
```

→ n8n → **Credentials** → `naru-relay-bot` → Bearer Token 칸을 지우고 ⌘V → **Save**

**5-6. 마무리 확인**

```bash
node scripts/naru.ts relay audit
node scripts/naru.ts doctor --mcp
rm ~/nanoclaw/.env.before-r36
```

예상 결과: `✅ PC 토큰 살아 있음`, `✅ 모두 막힘`, doctor 전부 ✅ (알림 받을 봇 personal)

### R3-6 점검표 (결과를 여기에 기록)

| # | 항목 | 기준 | 결과 |
|---|---|---|---|
| S1 | 허용 목록 밖 메서드 | `relay audit` 3줄 `naru_relay_method_not_allowed` | ✅ 11/24 3줄 모두 거부 |
| S2 | 남의 채널·DM | 보내기·읽기·고치기·DM 열기·사용자 정보·파일 공유 모두 거부 | ✅ 11/24 모두 거부 (Slack까지 안 감) |
| S3 | 토큰 | 없음·가짜·Slack 모양·앱/봇 바꿔 쓰기·가짜 ticket 거부, 연결 해제 → PC 토큰 폐기 | ✅ 11/24 모두 거부, 연결 해제 → PC 토큰 폐기 확인 |
| S4 | 로그·저장 | VM 점검: 토큰 원문 0, 본문 칸 없음, 접근 로그 없음, users.json 해시만 | ✅ 11/24 VM 점검: 토큰 0, 본문 칸 없음, 접근 로그 없음, 해시만 |
| S5 | VM | naru-relay(root 아님)·코드 읽기만·relay.env root 600, 바깥 TCP 22·80·443, 자동 보안 업데이트 | ✅ 11/24 (처음 LLMNR 5355가 열려 있어 install.sh로 끔) |
| S6 | SSH | 22번은 IAP 주소대만 (`nc` 시간 초과), RDP 규칙 없음 | ✅ 11/24 IAP 규칙만, default-allow-ssh·rdp 삭제, nc 시간 초과 |
| S7 | 되돌리기 | 공용 봇 빼도 개인봇 정상, 다시 붙이면 relay status ✅ | ✅ 11/24 공용 봇 빼고 개인봇 정상 → 다시 연결 relay status ✅, n8n 자격 증명 새 토큰 |

## R3-7·R3-4·R3-5(회사 맥): 회사에서 하는 날

11/24 결정:
- naru-dev 공용 봇은 시험용. 회사에서는 회사 Slack에 진짜 공용 봇을 만들어 **같은 VM**에 붙인다
- 중계는 하나 그대로 두고 **워크스페이스 묶음을 바꿔 끼운다** (`naru-relay-switch`). 한 번에 하나만 살아 있고, 묶음마다 토큰·연결 기록을 따로 보관하므로 오갈 때 토큰을 다시 넣거나 PC를 다시 연결할 필요가 없다
- 동료는 나루를 설치하지 않는다. 두 사람 라우팅·꺼짐 안내는 **시험용 PC**(`relay test-pc`, 정해진 문구로만 대답)로 확인한다. 동료가 할 일은 DM 몇 번과 코드 전달뿐

| 바뀌는 것 | 그대로인 것 |
|---|---|
| 지금 쓰는 묶음(naru-dev ↔ corp), 회사 맥의 공용 봇 연결(회사 Slack 계정), 회사 Slack에서의 내 사용자 ID | VM·중계 주소·Caddy·중계 코드, 집 맥 설정, 개인봇(naru-dev)과 시연 상태(`demo-v1`) |

### A. 집에서 미리 (한 번, 10분) — ✅ 11/24 완료 (지금 묶음 naru-dev, 집 맥 연결 그대로)

**A-1. 받기·다시 배포** (스위치 스크립트 `naru-relay-switch` 설치, systemd가 묶음 파일을 읽게)

```bash
cd ~/naru-ai
node scripts/naru.ts update
git archive -o /tmp/naru-relay.tgz HEAD relay
gcloud compute scp --tunnel-through-iap /tmp/naru-relay.tgz naru-relay:/tmp/
gcloud compute ssh naru-relay --tunnel-through-iap --command='tar -xzf /tmp/naru-relay.tgz -C /tmp relay/deploy/install.sh && sudo bash /tmp/relay/deploy/install.sh /tmp/naru-relay.tgz'
```

예상 결과: 끝에 `healthz: {"ok":true,"slack":true}`, `✅ 끝.`

**A-2. 지금 설정을 묶음 `naru-dev`로 옮기기**

```bash
gcloud compute ssh naru-relay --tunnel-through-iap --command='sudo naru-relay-switch init naru-dev && sudo naru-relay-switch status'
```

예상 결과:

```
   중계 시작: {"t":"…","kind":"start","team":"T0…","bot":"U0…","paired":1}
✅ 지금 설정을 묶음 'naru-dev' 으로 옮겼습니다 (연결된 PC 1, 다시 연결할 필요 없음)
지금: naru-dev
보관된 묶음:
  * naru-dev  (토큰 있음, 연결된 PC 1)
…
중계: active
```

**A-3. 집 맥 그대로인지**

```bash
node scripts/naru.ts relay status
node scripts/naru.ts relay audit
```

예상 결과: `✅ 모두 정상`, `✅ 모두 막힘` (집 맥은 몇 초 끊겼다가 저절로 다시 붙음). 공용 봇 DM `안녕` → 대답

**A-4. VM 점검** — `gcloud compute ssh naru-relay --tunnel-through-iap --command='sudo bash -s' < relay/deploy/audit.sh` → `✅ 워크스페이스 묶음 지금 naru-dev`, `✅ VM 점검 통과`

### B. 회사에서

**B-0. 먼저 확인할 것**
- 회사 Slack에 앱 설치 — 관리자 승인이 필요할 수 있다. `slack/naru-corp-manifest.yaml`(DM 전용 권한 8개, Socket Mode)을 보여 주면 된다
- 회사 Slack 메시지가 **개인 GCP 프로젝트의 VM**을 지나간다(저장·로그는 안 함). 시연용으로 괜찮은지. 전사로 가면 회사 GCP·관리 계정으로 옮긴다 (decisions 10장)
- 회사 맥은 유선 HTTPS 검사 때문에 **회사 Wi-Fi**로 (setup.md, OneCLI 게이트웨이)
- 동료 한 명: 회사 Slack 공용 봇에 DM 몇 번 보내고 연결 코드를 알려 줄 사람

**B-1. 회사 Slack에 공용 앱** — R3-3 2번과 같고, 매니페스트만 **`slack/naru-corp-manifest.yaml`**(이름 "나루 비서", 봇 이름 `naru-assistant`, 관리자 승인 화면에 보일 설명 포함, 권한은 시험용과 같음). 사이드바·DM 목록에는 앱 이름이 아니라 봇 이름이 보이고, 봇 이름은 한글이 안 된다(11/25 확인, App Home에서 바꿔도 안 됨) → 영문으로 둔다. 워크스페이스는 회사. 설치가 "승인 요청"으로 바뀌면 관리자 승인 뒤 다시 Install. 아이콘은 **Basic Information → Display Information → App icon**에 `slack/icons/naru-assistant.png`(1024×1024, 원본 그림: 헤드셋 낀 비서 얼굴 + 둘레를 도는 화살표 = 나만의 루틴 + 반짝임·보라빛 = AI. 다른 안 `naru-assistant-check.png`·`naru-assistant-boat.png`) 올리기. Bot Token(`xoxb-…`)·App Token(`xapp-…`, `connections:write`) 화면은 열어 둔다

**B-2. VM을 회사 묶음으로** — 회사 맥에는 gcloud가 없으니 **브라우저 콘솔 SSH**로 (IAP 규칙으로 들어감)

GCP 콘솔(https://console.cloud.google.com/compute/instances?project=naru-ai) → `naru-relay` 줄의 **SSH** → 뜬 창에서:

```bash
sudo naru-relay-switch add corp
sudoedit /etc/naru-relay/workspaces/corp.env
```

`SLACK_BOT_TOKEN=`·`SLACK_APP_TOKEN=` 뒤에 회사 앱 토큰 붙여 넣기 (따옴표 없이) → Ctrl+O, Enter, Ctrl+X

```bash
sudo naru-relay-switch use corp
sudo naru-relay-switch status
```

예상 결과:

```
'naru-dev' → 'corp' 으로 바꿉니다 (중계 잠깐 멈춤)
   중계 시작: {"…","kind":"start","team":"T…(회사)","bot":"U…","paired":0}
✅ 지금 'corp' (연결된 PC 0).
…
  * corp  (토큰 있음, 연결된 PC 0)
    naru-dev  (토큰 있음, 연결된 PC 1)
```

- `❌ … Slack 에 못 붙었습니다 … → 'naru-dev' 로 되돌립니다` → 토큰 붙여 넣기·앱 설치(Install App)·Socket Mode 확인 → `sudoedit` 다시 → `use corp` 다시
- 이때부터 naru-dev 공용 봇은 대답하지 않는다 (개인봇은 그대로)

**B-3. 회사 맥 나노클로에 패치** — 패치 파일은 11/24에 생겼으니 **회사 맥 naru-ai를 먼저 update**(회사 Wi-Fi):

```bash
cd ~/naru-ai
node scripts/naru.ts update --dry-run   # 바뀐 것: naru-exec 몇 개 → service restart, 그 밖에(문서·relay·slack·scripts) 할 일 없음. 워크플로·지시문·compose 없음
node scripts/naru.ts update             # yes → before-update 스냅샷 → ff → naru-exec 재시작 → doctor --mcp ✅
```

문제가 있으면 `node scripts/naru.ts rollback latest --only repo`. 회사 맥 나노클로는 마법사 커밋이 셋(`setup: apply add-slack`·`slack-a2a-rooms`·`slack-agent-flow`)이고 브랜치 이름이 `naru` — `slack.ts`에 `escapeCardTitles(slackAdapter);` 줄이 더 있어 11/24 패치가 184번째 줄에서 실패했다 → 패치를 앞뒤 2줄 문맥으로 다시 만들어 두 판 모두 적용됨(11/25). 회사 맥은 naru-nanoclaw를 clone해서 원격 이름이 `naru`가 아니라 **`origin`** → 백업은 `git push origin HEAD:refs/heads/company-mac`. 그다음 R3-2 2~6번을 회사 맥에서 (`~/nanoclaw`): 마법사 Slack 파일 커밋(이미 커밋돼 있으면 건너뜀) → `git apply ~/naru-ai/scripts/naru/nanoclaw-patches/slack-instance-api-url.patch` → 빌드 → 패치 커밋 → `pnpm exec tsx scripts/upgrade-state.ts set` → 재시작 → 기존 개인봇 DM 그대로인지

**B-4. 회사 맥을 회사 공용 봇에 연결**

```bash
cd ~/naru-ai
node scripts/naru.ts profile set relayUrl https://136-67-90-26.sslip.io
```

1. 회사 Slack → 앱 → 공용 봇 → 메시지 탭에 `연결` → 코드
2. `node scripts/naru.ts relay pair <코드> --name company-mac`
3. `{ echo; cat ~/.naru/relay.env; } >> ~/nanoclaw/.env && rm ~/.naru/relay.env` → 나노클로 재시작 (`launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk '/com\.nanoclaw/{print $3; exit}')`)
4. **회사 Slack의 내 사용자 ID를 나루 owner로**: 회사 Slack 내 프로필 → ⋮ → **멤버 ID 복사**(`U…`) → `~/nanoclaw/bin/ncl users create --id slack:U… --kind slack --display-name "<이름>(회사)"` → `~/nanoclaw/bin/ncl roles grant --user slack:U… --role owner` (안 하면 `known` 연결이 내 메시지를 무시. 아직 users에 없는 계정이면 grant가 `FOREIGN KEY constraint failed` — 11/25)
5. 공용 봇 DM에 `안녕` (대답 없음이 정상, **등록 카드는 누르지 않기**) → `node scripts/naru.ts relay status` → 나온 명령 두 개(strict, wirings create) → 다시 `relay status` → `✅ 모두 정상`
6. 확인: 공용 봇 DM에 `안녕`, `오늘 일정 알려줘`, `레포 동기화해줘`, `회의 분석해줘`(차트) — 새 PC는 회의 데이터가 없으니 먼저 n8n `seed-meetings`(MODE reset) Execute (meeting-diet.md 2번) → 모두 대답. 그리고 `node scripts/naru.ts relay audit` → `✅ 모두 막힘`

**B-5. 알림도 회사 공용 봇으로 (R3-5, 회사 맥 shared)** — R3-5 "집 맥에서 확인" 2~5번과 같다 (n8n `naru-relay-bot` 자격 증명 → `relay notify shared` → 브리핑·충돌 카드·10분 전 알림이 **회사 Slack 공용 봇 DM**으로). 회사 맥은 shared로 두고 끝낸다 → "개인봇 앱 없이 공용 봇만" 구성 확인

**B-6. 동료와 두 사람 확인 (R3-4)** — 동료는 설치 없이

| # | 동료가 할 것 | 내가 할 것 | 확인 |
|---|---|---|---|
| 1 | 회사 공용 봇 DM에 `안녕` | — | 동료에게 "연결된 PC 나루가 없어요… 설치 방법" 안내 (등록 안 한 사람) |
| 2 | `연결` → 받은 코드를 나에게 알려 줌 | 회사 맥 새 터미널: `cd ~/naru-ai && node scripts/naru.ts relay test-pc <코드> --name colleague-test` → `✅ 중계에 붙었습니다 …` | 동료 DM에 "PC `colleague-test`와 연결됐어요" |
| 3 | 공용 봇 DM에 아무 말 | 같은 시각 나도 공용 봇 DM에 `오늘 일정 알려줘` | 동료에게는 `(시험 PC colleague-test) 메시지를 받았어요…`, 나에게는 회사 맥 나루가 일정으로 대답 — **같은 봇, 사람마다 자기 PC**. 시험 PC 터미널에는 `DM 받음 → 대답함 (받음 1, 대답 1)`만 (내용 없음) |
| 4 | — | 시험 PC 터미널에서 Ctrl+C | `끝: 받음 1, 대답 1 …` |
| 5 | 공용 봇 DM에 아무 말 | — | 동료에게 "연결된 PC(`colleague-test`)가 꺼져 있거나…" (PC 꺼짐 안내) |
| 6 | `연결 해제` | — | "연결을 해제했어요" — 동료 PC 토큰 폐기, 정리 끝 |

- 시험 PC는 정해진 문구로만 대답하고, 동료 메시지 내용을 저장·출력하지 않는다. 토큰도 메모리에만
- 설치 안내(1번)와 꺼짐 안내(5번)는 따로 세어 각각 1시간에 한 번이다. 같은 시험을 1시간 안에 다시 하면 안내가 안 올 수 있다

**B-7. 마무리** — `node scripts/naru.ts doctor --mcp` 전부 ✅, 콘솔 SSH에서 `sudo bash /opt/naru-relay/deploy/audit.sh` → `✅ VM 점검 통과`

### C. 오가기 (필요할 때, 10초)

| 하려는 것 | VM (콘솔 SSH 또는 `gcloud compute ssh naru-relay --tunnel-through-iap --command='…'`) | PC |
|---|---|---|
| 회사 공용 봇으로 | `sudo naru-relay-switch use corp` | 회사 맥: 나노클로 재시작 한 번 (naru-dev 동안 `invalid_auth`로 멈춰 있었으면) |
| naru-dev 공용 봇으로 | `sudo naru-relay-switch use naru-dev` | 집 맥: 나노클로 재시작 한 번 |
| 지금 상태 | `sudo naru-relay-switch status` | `node scripts/naru.ts relay status` |

- 꺼진 쪽 공용 봇에 DM을 보내면 아무 반응이 없다 (그 앱의 이벤트를 받는 프로그램이 없음). 개인봇은 언제나 그대로
- 알림을 공용 봇으로 받는 PC(회사 맥 shared)는 그 워크스페이스가 켜져 있을 때만 알림이 간다 → 집 맥은 personal 그대로

## 공용 Slack 앱

`slack/naru-shared-manifest.yaml`로 naru-dev에 **"나루 공용"** 앱을 임시로 만든다(시험용, 회사 Slack 진짜 앱은 R3-7) (기존 "나루"·회사 맥 앱과 헷갈리지 않게). DM 전용 권한, Socket Mode, 버튼용 interactivity. 만든 뒤 App-Level Token(`connections:write`)과 Bot Token은 VM에만 넣는다: 처음엔 `/etc/naru-relay/relay.env`(R3-3 2·7번), 묶음으로 옮긴 뒤엔 `/etc/naru-relay/workspaces/<이름>.env` (둘 다 root 600).

## 단계

| 단계 | 하는 일 | 완료 기준 |
|---|---|---|
| R3-0 | 준비: 이 문서, 계획 표, 결정 문서, 공용 앱 매니페스트 / 맥에서 확인(아래) | 확인 5가지 결과 기록 |
| R3-1 | `relay/` 코드 + 시험(가짜 Slack·가짜 PC): Socket 중계, Web API 허용 목록, 등록, 안내, 파일 | ✅ 11/24: 시험 23개 통과, 진짜 Slack 없이 두 사용자 라우팅 확인 |
| R3-2 | PC 쪽: 나노클로 `slack.ts` 패치, `naru.ts relay pair/status/unpair`, profile·doctor·setup DM 찾기 | ✅ 11/24: 코드·시험(scripts 201개), 집 맥 `c427fe4a setup: apply add-slack` + `31f5e9cb naru: …` 패치 커밋·빌드·Slack 시험, upgrade-state 기록(troubleshooting 21번), 재시작 뒤 개인봇 DM 정상 (versions.json은 그대로) |
| R3-3 | 배포: 공용 앱 만들기, VM·Caddy·systemd, 집 맥 연결 → DM 대화·n8n 도구·버튼 카드·차트 파일, 기존 PC별 앱 DM도 그대로인지 | ✅ 11/24: VM naru-relay(us-west1-b, `https://136-67-90-26.sslip.io`), 집 맥 home-mac 연결, 공용 봇 DM에서 일정·동기화·회의 분석 차트·목표 카드 버튼, 개인봇 DM 그대로, doctor ✅, 중계 거부 0건 |
| R3-4 | 회사 맥 연결 → 두 사람 라우팅(동료는 시험용 PC `relay test-pc`), 등록 안 한 사람 안내, PC 꺼짐 안내 — "회사에서 하는 날" B-3·B-4·B-6 | 같은 공용 봇에서 사람마다 자기 PC가 대답, 안내 2가지  ✅ 11/25 |
| R3-5 | 알림 받을 봇 설정 `notifyVia`(personal/shared) — 브리핑 destination, 충돌 알림 `--instance`, n8n notify-slack → 중계를 한 명령으로 바꾸고 되돌림 | ✅ 11/24: 코드·시험, 집 맥 shared → personal 되돌림. 11/25: 회사 맥 `shared`(브리핑·충돌 카드·10분 전 알림 모두 회사 공용 봇 DM), 회사 맥은 shared로 둠 |
| R3-6 | 보안 점검(허용 목록 밖 거부, 남의 DM 거부, 토큰 폐기, 로그에 내용 없음), 되돌리기 리허설, 문서·결정 정리 | ✅ 11/24: 점검표 S1~S7 모두 통과, SSH IAP만, decisions 갱신 |
| R3-7 | 워크스페이스 묶음 바꾸기(`naru-relay-switch`, 집에서 init naru-dev) → 회사에서 add·use corp → 회사 맥 연결·owner — "회사에서 하는 날" A·B-1·B-2·C | 회사 Slack 공용 봇 DM에서 내 계정으로 나루 시연 장면 동작, naru-dev 개인봇 그대로, 한 명령으로 오감  ✅ 11/25 (지금 묶음 corp) |

**되돌리기**: 나노클로 `.env`에서 `SLACK_INSTANCES`·`*_RELAY` 줄을 지우고 재시작하면 공용 봇만 빠지고 PC별 앱은 그대로다. 패치는 `SLACK_API_URL_*`가 없으면 아무 일도 하지 않는다. VM은 `gcloud compute instances delete naru-relay`.

## R3-0: 맥에서 확인할 것 (11/24)

아무것도 바꾸지 않는 확인만이다. 결과를 알려 주면 R3-1·R3-2에 반영한다.

### 결과 (11/24)

| 확인 | 결과 |
|---|---|
| 1. slack.ts 인스턴스 기능 | ✅ 집 맥 `createSlackBridge`(168줄)·`SLACK_INSTANCES` 반복(243줄) 있음, `SLACK_API_URL` 없음 → 위 패치 그대로 |
| 2. 어댑터 버전 | ✅ `@chat-adapter/slack` 4.41.1, `SLACK_API_URL` 1곳 |
| 3. instance 칸 | ✅ 나루 DM `slack:D0CGZL9TWLS` = instance `slack`·strict. 다른 DM 2개·채널 1개는 거절됨(denied_at) |
| 4. gcloud·Compute API | ✅ gcloud 설치(SDK 594.0.1), 프로젝트 naru-ai. 처음에는 **naru-ai에 결제 계정이 연결돼 있지 않아** `services enable`이 `UREQ_PROJECT_BILLING_NOT_FOUND`로 실패 → 열린 결제 계정(My Billing Account)을 `gcloud billing projects link`로 연결한 뒤 compute.googleapis.com 켬. 닫힌 결제 계정(내 결제 계정, OPEN False)이 하나 더 있음 |
| 5. 회사망 sslip.io | ✅ 회사 맥 `https://sslip.io` → 301(닿음, 리디렉트), `1-2-3-4.sslip.io` → 1.2.3.4 → 도메인 안 사도 됨 |

- 무료 VM도 결제 계정 연결이 필요하다(무료 등급 안이면 청구 없음). 예산 알림($5, 50%·100%)을 naru-ai에 건다

### 1. 집 맥 나노클로가 Slack 인스턴스 기능을 가졌는지

```bash
cd ~/nanoclaw
grep -n "SLACK_INSTANCES\|export function createSlackBridge\|SLACK_API_URL" src/channels/slack.ts
```

예상 결과 (줄 번호는 달라도 됨):

```
… * SLACK_INSTANCES=<name>[,<name>…] plus a per-instance token set
…:export function createSlackBridge(options: SlackBridgeOptions = {}): ChannelAdapter | null {
…:for (const raw of (readEnvFile(['SLACK_INSTANCES']).SLACK_INSTANCES ?? '').split(',')) {
```

- `SLACK_API_URL`은 **나오지 않아야** 정상 (R3-2에서 넣음)
- `createSlackBridge`나 `SLACK_INSTANCES`가 안 나오면 설치된 `slack.ts`가 더 오래된 것 → 그 출력 그대로 알려 주기

### 2. Slack 어댑터 버전과 API 주소 설정

```bash
cd ~/nanoclaw
node -e "console.log(require('./node_modules/@chat-adapter/slack/package.json').version)"
grep -c "SLACK_API_URL" node_modules/@chat-adapter/slack/dist/index.js
```

예상 결과:

```
4.41.1
1
```

- 버전이 다르면 그 값을, 두 번째 숫자가 `0`이면 그것도 알려 주기 (0이면 API 주소를 바꿀 수 없는 버전)

### 3. 대화방에 instance 칸이 있는지

```bash
~/nanoclaw/bin/ncl messaging-groups list
```

예상 결과: 대화방마다 `instance` 값이 있고, 지금 나루 DM(`slack:D0CGZL9TWLS`)은 `slack`

### 4. gcloud와 Compute Engine

```bash
gcloud --version | head -1
gcloud config get-value project
gcloud services list --enabled --filter="name:compute.googleapis.com" --format="value(name)"
```

예상 결과:

```
Google Cloud SDK 5xx.x.x
naru-ai
compute.googleapis.com
```

- `gcloud: command not found` → `brew install --cask google-cloud-sdk` → 새 터미널 → `gcloud auth login` → `gcloud config set project naru-ai`
- 프로젝트가 `naru-ai`가 아니면 → `gcloud config set project naru-ai`
- 마지막 줄이 비면 Compute Engine API가 꺼진 것 → `gcloud services enable compute.googleapis.com` (1~2분, 결제 계정이 연결돼 있어야 함 — Gemini Tier 1 결제와 같은 프로젝트라 연결돼 있음)

### 5. (회사 맥) 회사망에서 sslip.io 주소에 닿는지

회사망이 동적 DNS 주소를 막는지 미리 본다. **유선·회사 Wi-Fi 둘 다**:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://sslip.io
nslookup 1-2-3-4.sslip.io | tail -2
```

예상 결과:

```
200
Address: 1.2.3.4
```

- 첫 줄이 `403`이거나 `Could not resolve host`, 또는 둘째가 주소 없이 끝나면 → 회사망이 막음 → 도메인을 사서 쓰기로 (그 출력 그대로 알려 주기)
