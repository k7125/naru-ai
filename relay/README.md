# naru-relay — 공용 봇 중계 서버 (로드맵 3단계)

Slack 공용 봇("나루 공용") 하나로 온 DM·버튼을 **보낸 사람의 PC 나루**로 넘기고, PC 나루의 대답을 대신 Slack에 올린다. AI는 돌리지 않는다(Claude·Gemini 호출은 각자 PC에서). 설계와 결정은 [docs/relay.md](../docs/relay.md).

- TypeScript, Node 22가 `.ts`를 바로 실행 (빌드 없음, naru-exec와 같은 방식)
- 실행 의존성은 `ws` 하나 (Slack 쪽·PC 쪽 WebSocket)
- `127.0.0.1`(기본 포트 8791)에만 바인딩. 앞에서 Caddy가 HTTPS(443)를 받는다
- 비밀값은 `relay/.env`에만 (변수 이름은 `.env.example`). 진짜 Slack 토큰은 이 서버 밖으로 나가지 않는다
- 메시지 내용은 저장·로그 안 함. `RELAY_DATA_DIR/users.json`(600)에 사용자 ID ↔ PC 토큰 해시·DM id·PC 이름·연결 시각만

## 하는 일

| 흐름 | 동작 |
|---|---|
| Slack → PC | 중계가 Slack Socket Mode로 봉투를 받아 바로 ack → DM 대화방·보낸 사람으로 주인 찾기 → 그 PC 연결로 넘김(`response_url` 지움, 파일 주소를 중계로 바꿈) |
| PC → Slack | PC 나노클로가 `SLACK_API_URL_RELAY` = `https://<중계>/api/` 로 Web API 호출 → 허용 메서드·그 사람 DM인지 검사 → 진짜 Bot Token으로 Slack에 |
| PC 소켓 | `apps.connections.open`(PC 앱 토큰) → `wss://<중계>/socket?ticket=…`(30초, 한 번) → hello, 10초마다 ping. 한 사람에 연결 하나 |
| 등록 | 공용 봇 DM에 `연결` → 코드(8자, 10분, 한 번) → PC에서 `POST /pair {code, pcName}` → PC 토큰 2개(이전 것 폐기). IP마다 10분에 10번 틀리면 429 |
| 해제 | DM에 `연결 해제` 또는 PC에서 `POST /unpair`(PC 토큰) |
| 안내 | 등록 안 한 사람 → 설치 안내, PC가 꺼짐 → 꺼짐 안내 (각각 사람마다 1시간에 한 번, 메시지는 쌓지 않음) |

## 경로

| 경로 | 인증 | 내용 |
|---|---|---|
| `GET /healthz` | 없음 | `{ ok, slack }` (Slack 소켓 연결 여부) |
| `POST /api/<메서드>` | PC 토큰 (`xoxb-naru-…`, `apps.connections.open`만 `xapp-naru-…`) | Slack Web API 흉내. 허용 목록은 `src/web-api.ts` |
| `GET /socket?ticket=…` | 일회용 ticket | PC Socket Mode (WebSocket) |
| `POST /pair` | 연결 코드 | 등록, PC 토큰 발급 |
| `POST /unpair` | PC 토큰 | 해제 |
| `POST /upload/<id>` | PC 토큰 | `files.getUploadURLExternal`이 준 중계 업로드 주소 (그 사람만, 10분, 한 번, 10MB) |
| `GET /files/<id>` | PC 토큰 | Slack 파일 내려받기 대신 (그 사람만, 1시간, 25MB) |

## 명령

```bash
npm ci                 # 처음 한 번 (중계 VM에서는 npm ci --omit=dev)
npm test               # 단위 + 통합 시험 (가짜 Slack, PC는 @slack/socket-mode·@slack/web-api 그대로)
npm run typecheck
npm start              # relay/.env 필요 (로컬 개발용)
```

## 파일

| 파일 | 하는 일 |
|---|---|
| `src/main.ts` | 시작·종료 |
| `src/server.ts` | HTTP 경로, 부품 조립, 시작 때 `auth.test`(봇 ID·워크스페이스) |
| `src/slack-socket.ts` | 중계 ↔ Slack Socket Mode (진짜 App Token), 다시 연결 |
| `src/pc-hub.ts` | PC WebSocket (ticket, hello, ping, 한 사람 한 연결) |
| `src/router.ts` | 봉투 → 주인 PC, `연결`·`연결 해제`, 안내 문구 |
| `src/web-api.ts` | 허용 메서드·대화방 검사, 토큰 바꿔 보내기 |
| `src/files.ts` | 파일 주소 바꾸기 (업로드·내려받기) |
| `src/store.ts` | 연결 기록 (토큰 해시만) |
| `src/pairing.ts` | 연결 코드, 실패 제한, 안내 간격 |
| `src/slack-api.ts` | 진짜 Slack 호출 |
| `test/fake-slack.ts` | 시험용 가짜 Slack (Web API·소켓·업로드·파일) |

## 배포 (GCE e2-micro)

`deploy/install.sh`를 VM에서 root로 실행한다 (Node 22.23.4 공식 tarball·SHA256 확인, Caddy 공식 apt, 자동 보안 업데이트, 사용자 `naru-relay`, 코드 `/opt/naru-relay`, 연결 기록 `/var/lib/naru-relay`, 비밀값 `/etc/naru-relay/relay.env` root 600, systemd `naru-relay.service`, HTTPS 주소 `<외부 IP 대시>.sslip.io`). 다시 실행하면 코드만 바뀐다. 절차는 [docs/relay.md](../docs/relay.md) R3-3.
