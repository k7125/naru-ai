# 함께 쓰는 오픈소스와 외부 서비스

나루는 아래 소프트웨어·데이터를 **설치하거나 불러서** 씁니다. 이 저장소에 소스를 복사해 넣은 것은 나노클로 패치 파일(아래 1번)뿐입니다.

## 소프트웨어

| 이름 | 라이선스 | 쓰는 방식 |
|---|---|---|
| [NanoClaw](https://github.com/nanocoai/nanoclaw) | MIT (Copyright (c) 2026 Gavriel) | 저장소 밖 `~/nanoclaw`에 설치 마법사로 설치. 설치용 고정 판은 [k7125/naru-nanoclaw](https://github.com/k7125/naru-nanoclaw)(원본 + 마법사 커밋 + naru 패치, MIT 그대로). `scripts/naru/nanoclaw-patches/`의 패치 파일에는 NanoClaw 소스의 문맥 몇 줄이 들어 있음 — 그 부분은 NanoClaw의 MIT 라이선스를 따름 |
| [OneCLI](https://github.com/onecli/onecli) | Apache-2.0 (엔터프라이즈 기능은 별도 라이선스, 쓰지 않음) | 나노클로 마법사가 설치하는 비밀값 볼트·게이트웨이. 수정 없음 |
| [n8n](https://github.com/n8n-io/n8n) 2.47.3 | [Sustainable Use License](https://docs.n8n.io/sustainable-use-license/) (fair-code, 오픈소스 아님) | 공식 Docker 이미지를 그대로 실행. 내부 업무·개인·비상업 용도로만 쓸 수 있음 — 나루는 각자 PC에서 자기 업무에 씀. `n8n/workflows/`의 워크플로 JSON은 이 저장소 것 |
| [ws](https://github.com/websockets/ws) 8.23.0 | MIT | 중계 서버(`relay/`) 실행 의존성 |
| [@slack/socket-mode](https://github.com/slackapi/node-slack-sdk), [@slack/web-api](https://github.com/slackapi/node-slack-sdk) | MIT | 중계 서버 시험용 |
| [TypeScript](https://github.com/microsoft/TypeScript) | Apache-2.0 | 개발용 형 검사 |
| @types/node, @types/ws ([DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped)) | MIT | 개발용 |
| [Node.js](https://nodejs.org/) 22 | MIT 등 ([LICENSE](https://github.com/nodejs/node/blob/main/LICENSE)) | 실행 환경 (설치만) |
| [Caddy](https://github.com/caddyserver/caddy) | Apache-2.0 | 중계 VM의 HTTPS 앞단 (apt로 설치) |
| [gitleaks](https://github.com/gitleaks/gitleaks) | MIT | 개발용 커밋 전 비밀값 검사 |
| [Noto CJK](https://github.com/notofonts/noto-cjk) 글꼴 | SIL Open Font License 1.1 | 나노클로 컨테이너 이미지에 설치(한글 차트). 이 저장소에는 없음 |
| Chromium | BSD 계열 등 | 나노클로 컨테이너 안에서 차트 HTML → PNG. 이 저장소에는 없음 |

## 외부 데이터·서비스

| 이름 | 조건 | 쓰는 방식 |
|---|---|---|
| [Open-Meteo](https://open-meteo.com/) 날씨 API | 데이터 CC BY 4.0 (출처 표시 필요). 무료 API는 비상업 용도 — 회사 전체에 배포할 때는 [상업 사용 약관](https://open-meteo.com/en/pricing)을 다시 확인 | `get_weather` 도구. **Weather data by Open-Meteo.com** |
| 뉴스 RSS (`config/briefing-sources.json`의 언론사 피드) | 기사 저작권은 각 언론사 | 제목·링크·시각만 브리핑에 넣고 본문은 가져오지 않음 |
| Slack API, Google Calendar API, Anthropic API(Claude), Google Gemini API | 각 회사 약관 | 각자 계정·키로 공식 API만 사용 |

## 이 저장소에서 만든 것

- `slack/icons/`의 아이콘(SVG·PNG)은 이 프로젝트에서 새로 그린 것입니다.
- `data/mock/`의 메일·식단표·회의 일정은 모두 지어낸 시연용 데이터입니다.
