# 나루 명령 모음 (한 장)

> 자주 쓰는 터미널 명령과 나루 DM 문구만 모았다. 자세한 설명은 각 줄 끝의 문서.
> 터미널 명령은 모두 **저장소 루트**(`cd ~/naru-ai`)에서. 비밀값(키·토큰)은 마법사 입력 칸에만 넣고 채팅·파일에 쓰지 않는다.
> 집 맥(시연)과 회사 맥이 다른 곳은 따로 적었다. 회사 맥 그룹 폴더는 `~/nanoclaw/groups/dm-with-unnamed`, 집 맥은 `~/nanoclaw/groups/naru`.

## 1. 매일·자주

```bash
node scripts/naru.ts doctor              # 전체 점검 (읽기만). ⚠️·❌·ℹ️ 만 보임, "✅ 모두 정상 (N개)"이면 됨
node scripts/naru.ts doctor --mcp        # + n8n 도구 목록까지
node scripts/naru.ts doctor --all        # ✅ 줄까지 전부 (특정 줄 확인할 때)
node scripts/naru.ts update --dry-run    # main 에 새 커밋이 있으면 무엇이 바뀌는지만
node scripts/naru.ts update              # 받기 (스냅샷 → merge → 적용 → doctor). yes 입력
node scripts/briefing.ts status          # 아침 브리핑 예약 상태·다음 실행(UTC)·최근 실행 기록
node scripts/briefing.ts run             # 브리핑 지금 한 번 (예약 시각은 그대로)
```

## 2. 모델 (Claude ↔ Gemini) — docs/gemini-provider.md

```bash
node scripts/naru.ts model show                          # 지금 모델, OpenCode 본·보조 모델
node scripts/naru.ts model use claude                    # Claude 로 (스냅샷 → 재시작, 1분쯤)
node scripts/naru.ts model use gemini                    # Gemini 로 (모델은 profile geminiModel)
node scripts/naru.ts model use gemini --no-snapshot --yes   # 스냅샷·확인 없이 빨리
node scripts/naru.ts model use gemini --model google/gemini-3.8-flash   # 모델 지정
```

- 회사 맥 **유선랜에서는 Gemini만** 된다 (Claude 주소만 HTTPS 검사). 시연(집 맥)은 Claude.
- Gemini 키를 다시 넣을 때 (재설치 뒤 `API key not valid` 등):
  ```bash
  cd ~/nanoclaw && pnpm exec tsx setup/index.ts --step provider-auth opencode && cd ~/naru-ai
  ```
- 나루가 "크레딧이 부족해요"류 한국어 안내를 보내면(402): AI Studio(https://ai.studio/projects) 결제에서 충전하거나 `model use claude`.

## 3. 아침 브리핑 (호스트) — docs/morning-briefing.md

```bash
node scripts/briefing.ts template list                 # 템플릿 3개 + 이 PC 내 브리핑 설정 요약
node scripts/briefing.ts template use full --force     # 내 브리핑을 전체(full)로 (지금 설정은 my-briefing.prev.json 으로)
node scripts/briefing.ts template use developer --force   # 개발자 / basic 기본
node scripts/briefing.ts install-task --update --reset-schedule   # 예약 시각을 설정값(평일 08:30)으로 되돌림 (지우지 않음)
node scripts/briefing.ts sync                          # 지시문·템플릿을 그룹 폴더로 복사 (update 가 대신 해 줌)
node scripts/briefing.ts sync --regen                  # 식단표 PNG를 이번 주로 다시 만들고 복사
```

- 시연 전 되돌리기 한 번에: `template use full --force` → `install-task --update --reset-schedule` → `doctor`

## 4. 재시작·로그

```bash
# 나루 그룹 재시작 (대화가 이상할 때, 지시문을 손으로 바꾼 뒤)
#   회사 맥 (profile 있음)
~/nanoclaw/bin/ncl groups restart --id $(node -e "console.log(require(require('os').homedir()+'/.naru/profile.json').agentGroupId)")
#   집 맥
~/nanoclaw/bin/ncl groups restart --id ag-e2079e96-05e3-4a53-86af-6eafe9138622

# 나노클로 서비스 재시작 (.env 를 바꾼 뒤)
launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk '/com\.nanoclaw/{print $3; exit}')

node scripts/naru.ts service status      # naru-exec (동기화·충돌 알림) 상태
node scripts/naru.ts service restart     # naru-exec 재시작
node scripts/naru.ts wake status         # 브리핑 전 맥 깨우기 예약 상태
node scripts/naru.ts build-ca            # 회사 유선랜(HTTPS 검사)에서도 이미지 빌드되게 — 나노클로 패치·회사 인증서만 (이미지는 다음에 만들 때)
node scripts/naru.ts wake install        # 브리핑 5분 전 깨우기 (sudo 비밀번호). 브리핑 시각을 DM으로 바꿨으면 다시
docker compose restart n8n               # n8n 재시작

tail -50 ~/nanoclaw/logs/nanoclaw.log          # 나노클로 로그
tail -50 ~/nanoclaw/logs/nanoclaw.error.log
tail -50 ~/Library/Logs/naru-ai/naru-exec.log  # naru-exec 로그
docker logs naru-n8n --tail 50                 # n8n 로그
```

Windows (WSL2) PC면 이 둘만 다르다 (docs/setup.md "Windows (WSL2)", 실제 PC 확인 전):

```bash
systemctl --user restart $(systemctl --user list-unit-files --no-legend --plain 'nanoclaw*' | awk '{print $1; exit}')   # 나노클로 재시작
tail -50 ~/.local/state/naru-ai/naru-exec.log  # naru-exec 로그 (또는 journalctl --user -u naru-ai-naru-exec -n 50)
```

## 5. 스냅샷·되돌리기 — docs/maintenance.md

```bash
node scripts/naru.ts snapshot 이름            # 지금 상태 남기기 → ~/naru-backups/<시각>-이름/
node scripts/naru.ts snapshot list            # 목록·위치 (오래된 건 폴더째 지우면 됨)
node scripts/naru.ts rollback latest --dry-run              # 무엇을 되돌릴지만
node scripts/naru.ts rollback <스냅샷 id> --only provider   # 모델만 되돌리기
node scripts/naru.ts rollback <스냅샷 id> --only repo       # 저장소만
```

## 6. 구글 캘린더 7일 재로그인 — troubleshooting 19번

1. n8n(http://localhost:5678) → Credentials → Google Calendar 자격 증명 → **Sign in with Google** 다시
2. 기록: `node scripts/naru.ts mark google-relogin` (doctor 가 남은 날을 셈, 시연·촬영 전에 꼭)

## 7. 공용 봇·중계 — docs/relay.md

```bash
node scripts/naru.ts relay status             # 중계 응답·패치·공용 봇 DM 연결
node scripts/naru.ts relay notify shared      # 브리핑·알림을 공용 봇 DM 으로 (personal: 개인봇)
node scripts/naru.ts relay audit              # 막혀야 하는 요청이 막히는지 점검
node scripts/naru.ts relay pair <코드>        # 공용 봇 DM 에서 "연결" → 받은 코드로 이 PC 연결
node scripts/naru.ts relay unpair             # 연결 끊는 순서 안내

# 중계 VM (gcloud 있는 PC = 집 맥. 회사 맥은 GCP 콘솔 SSH 창)
gcloud compute ssh naru-relay --tunnel-through-iap
sudo naru-relay-switch status                 # 지금 붙은 워크스페이스 (corp / naru-dev)
sudo naru-relay-switch use corp               # 회사 Slack 공용 봇으로 (naru-dev 로 바꾸려면 use naru-dev)
sudo journalctl -u naru-relay -n 20 --no-pager -o cat
```

## 8. 설치·PC 설정 — docs/setup.md, docs/install-colleague.md

```bash
node scripts/naru.ts preflight               # 설치 전 점검 (도구·바깥 주소)
node scripts/naru.ts install                 # 새 PC 설치 (질문에 답하면 끝까지)
node scripts/naru.ts install repos           # 동기화 레포만 다시 고르기
node scripts/naru.ts profile                 # 이 PC 값 보기 (~/.naru/profile.json)
node scripts/naru.ts profile set briefingTemplate developer
node scripts/naru.ts uninstall               # 지울 것 목록만 (--yes 로 실제, 집 맥은 거부)
bash scripts/bootstrap-mac.sh                # 새 맥 준비 (도구·Node 22·Docker·gh)
bash scripts/bootstrap-wsl.sh                # 새 Windows PC 준비 — WSL2 Ubuntu 안에서 (systemd·mirrored·도구·Node 22·Docker Desktop·gh)
```

## 9. 시연 준비

```bash
scripts/serve-mock.sh                        # 목업 그룹웨어 (127.0.0.1:8080), 식단표 이번 주로
scripts/make-menu-png.sh 2026-12-07          # 식단표를 그 주로
scripts/demo-push-commits.sh payment-api main 2   # "다른 사람"이 원격에 커밋 2개 → 동기화에 새 커밋
scripts/demo-make-diverged.sh payment-api dev     # 이어서 push 하면 갈라짐(diverged) 시연
scripts/mail-test.sh on | off | status       # 인젝션 시험 메일 섞기 (시험 끝나면 off)
scripts/check-mcp-tools.sh                   # n8n 이 나루에게 주는 도구 목록
```

- 회의 데이터: n8n → `seed-meetings` 열기 → **Execute workflow** (MODE `reset` 기본, 목표 뒤 모양은 `after`, 시연 영상용 오늘~2주 뒤 회의는 `ahead` — 둘 다 끝나면 다시 `reset`. `ahead` 동안은 가짜 회의도 10분 전 알림이 옴) — docs/meeting-diet.md

## 10. 시험 (코드 바꾼 뒤)

```bash
node --test scripts/*.test.ts                # 스크립트 전체
(cd naru-exec && npm test)                   # naru-exec
(cd relay && npm test)                       # 중계 서버
```

---

## 나루 DM 문구

### 아침 브리핑 (내 브리핑)
| 말 | 하는 일 |
|---|---|
| "지금 아침 루틴 실행", "브리핑 지금 보내줘" | 브리핑 한 번 (예약 시각 그대로) |
| "내 브리핑 설정 보여줘" | 시작 템플릿·보내는 때·순서 |
| "브리핑 템플릿 보여줘", "개발자 템플릿으로 바꿔줘" | 템플릿 보기·바꾸기 |
| "점심 메뉴 빼줘", "뉴스는 IT만 3개", "날씨를 맨 위로", "메일은 빌드 실패 위주로" | 항목·순서·개수 바꾸기 (카드) |
| "이번 주 남은 일정도 넣어줘", "결재 메일은 따로" | 직접 만든 항목 |
| "방금 바꾼 거 되돌려줘", "브리핑 처음 상태로" | 이전 설정 / 전체 템플릿 |
| "브리핑 8시로 바꿔줘", "주말에도 보내줘", "월수금만" | 시각·요일 |
| "다음 주 휴가라 쉬어줘", "12/8부터 다시 보내줘" | 기간 쉬기 |
| "브리핑 그만 보내줘" / "브리핑 다시 보내줘" | 멈춤 / 다시 |

### 일정·날씨·동기화
| 말 | 하는 일 |
|---|---|
| "오늘 일정 알려줘", "다음 주 화요일 일정은?" | 일정 조회 |
| "내일 오후에 1시간 코드 리뷰 잡아줘" | 빈 시간 → 확인 → [나루] 일정 등록 |
| "내일 10시 [나루] 코드 리뷰 3시로 옮겨줘" | [나루] 일정만 옮기기 (확인 뒤) |
| "내일 날씨 어때?", "이번 주 날씨 알려줘" | 오늘부터 7일까지 |
| "레포 동기화해줘", "payment-api 동기화해줘" | 소스 동기화 |

### 회의·루틴
| 말 | 하는 일 |
|---|---|
| "회의 분석해줘", "요즘 회의 너무 많아" | 지난 4주 회의 분석·차트·제안 |
| "2주 동안 회의 시간 20% 줄이기로 하자" | 회의 목표 (카드) → 결과 보고 예약 |
| "목표 어떻게 되고 있어?", "목표 결과 지금 보고해줘" | 목표 확인·당겨서 보고 |
| "매주 금요일 5시에 다음 주 일정 정리해줘" | 루틴 만들기 (확인 뒤) |
| "내 루틴 보여줘", "그 루틴 지금 한 번 실행해줘" | 루틴 목록·실행 |

### 공용 봇 DM에서만
| 말 | 하는 일 |
|---|---|
| `연결` | 이 PC 연결 코드 받기 → 터미널 `relay pair <코드>` |
| `연결 해제` | 공용 봇에서 이 PC 연결 끊기 |
