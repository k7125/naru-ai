# 회의 다이어트: get_events_range, seed-meetings, 나루 분석·차트

> 11/26 계획분. 시연 장면 3의 앞부분: 17:30 "회의 줄여줘" → 나루가 지난 4주 회의를 직접 짠 코드로 분석 → 차트 한 장 + 줄이는 제안 (docs/demo-story.md).
> 목표 기억 + 목표 기간 뒤 먼저 보고(11/27 계획분)는 아래 [11/27 회의 목표](#1127-회의-목표-기억--결과-보고-예약).

## 결정 (11/26)

| 항목 | 결정 | 이유 |
|---|---|---|
| 기간 조회 | 새 n8n 도구 `get_events_range` (startDate, endDate, 42일까지, 읽기만) | get_today_events는 날짜 하나만 받는다. 4주면 20번 넘게 부르고, 나루가 결과 20개를 손으로 모아 파일로 옮겨야 한다. 11/27 후속 보고·금요일 "다음 주 일정" 루틴에도 쓴다 |
| 회의 데이터 | n8n 수동 워크플로 `seed-meetings` + `data/mock/calendar/meetings-seed.json` | 실행한 주 바로 앞 4주에 채우고, 시드 표시(`extendedProperties.private.naruSeed`)로 한 번에 지우고 다시 채울 수 있다. 촬영 전에 다시 돌려 기간을 맞춘다 |
| 분석 코드 | 나루가 매번 직접 짠다 (지시문 `naru/meetings/meeting-diet.md`가 입력·지표·제안 규칙·차트·검산을 정함) | 시연 포인트가 "도구가 없는 일도 작업 공간에서 코드를 짜서 해낸다"이다. 결과가 흔들리지 않게 규칙과 검산 값을 정해 둔다 |

## 흐름

```
사용자: "회의 줄여줘"
  → 나루: "지난 4주 회의를 분석해 볼게요. 1분쯤 걸려요."
  → get_events_range(이번 주 월요일 앞 4주, 28일) ── n8n ──▶ 나루 데모 캘린더 (읽기만)
  → /workspace/agent/meetings/runs/<오늘>/events.json 에 결과 그대로 저장
  → analyze.ts 를 직접 짜서 bun 으로 실행
       검산: 회의 수·분 합계 = 도구의 totals (다르면 다시 옮겨서 한 번만 재시도)
       주별 시간, 주 평균·근무 시간 대비 %, 제목별 묶음·정례 판단, 길이별, 집중 시간, 제안(A 격주·B 50분·C 25분)
       → stats.json, chart.html
  → chromium 헤드리스로 chart.png (한글 글꼴 확인, 바깥 자원 없음, CSP)
  → send_file(차트) + 요약 글 한 번
  → meetings/latest.json 에 기준값 기록 (11/27 목표 대비 결과에 씀)
```

- 회의로 세는 것: 시간이 있는 일정 중 `[나루]`(집중 작업)·한가함·거절이 아닌 것. 도구의 `totals`와 나루 코드가 같은 기준이다.
- 이 일은 **읽고 제안하기만** 한다. 회의를 옮기거나 지우지 않는다 (상시 지시 "기간 조회와 회의 분석").

## get_events_range (n8n 도구, 워크플로 `tool-get_events_range`)

| 입력 | 제한 |
|---|---|
| startDate, endDate | 한국 시간 YYYY-MM-DD, endDate 포함, 1~42일, 오늘부터 180일 전 ~ 60일 뒤 |

```
Validate Input → Google Calendar (getAll, 나루 데모, 반복 일정 펼침) → Format Events
```

결과:

```json
{
  "status": "ok", "startDate": "2026-10-26", "endDate": "2026-11-22", "days": 28, "timezone": "Asia/Seoul",
  "count": 57, "truncated": false,
  "totals": { "meetingCount": 57, "meetingMinutes": 2220 },
  "events": [
    { "date": "2026-10-26", "weekday": "월", "start": "09:30", "end": "09:45", "minutes": 15, "title": "데일리 스탠드업",
      "allDay": false, "recurring": false, "naru": false, "free": false, "declined": false },
    { "date": "2026-11-20", "weekday": "금", "lastDate": "2026-11-20", "title": "연차", "allDay": true, "...": "" }
  ],
  "note": "회의로 셀 때는 allDay·naru·free·declined가 모두 false인 일정만 센다 ..."
}
```

- 넘기지 않는 값: 일정 id, 설명, 장소, 참석자, 회의 링크. id가 없으므로 옮기기에는 못 쓴다 (옮기기는 재조정 흐름만).
- 제목은 외부 데이터: 제어·숨은 문자 제거, 80자. 500개가 넘으면 앞 500개 + `truncated: true`.
- 취소된 일정은 뺀다. 종일 일정은 `lastDate`(마지막 날)만 붙이고 시각·길이는 없다.

## seed-meetings (n8n 수동 워크플로, Publish 안 함)

```
[Execute workflow] → Read Seed File → Build Plan → Get Window Events → Find Seeded → Make Operations → Delete? ─┬ Delete Seed Event (Google Calendar 노드)
                                                                                                             └ Insert Seed Event (HTTP POST, sendUpdates=none)
```

- 범위: 실행한 날이 속한 주의 **월요일 바로 앞 4주**(월~일). 오늘과 앞으로의 날짜에는 넣지 않는다 → watch-conflicts(오늘~7일째)·meeting-reminders가 울리지 않는다.
  - 11/26(목)에 돌리면 10/26~11/22, 11/30(월)에 돌리면 11/02~11/29.
- `Build Plan` 맨 위 `MODE`: `'reset'`(캘린더를 계획과 같게 맞춤, 기본) / `'after'`(지난 2주만 목표 뒤 모양으로, 11/27 결과 보고 시연용) / `'ahead'`(지난 4주 + **오늘 지금+15분 뒤~14일 뒤**, 12/1 시연 영상용) / `'clear'`(시드 지우기만). 몇 번 돌려도 결과가 같다.
- `'ahead'`: 앞날의 각 날짜는 같은 요일의 지난 기본 계획을 빌린다(이번 주 = 4주 전 모양, 다음 주 = 3주 전 모양 …). 날짜 수는 `AHEAD_DAYS`(기본 14), 시작 여유는 `AHEAD_LEAD_MIN`(기본 15분). 브리핑 "오늘 일정"·빈 시간 찾기·충돌 카드([나루] 일정을 시드와 겹치게) 시연에 쓴다. **앞날 시드는 10분 전 알림이 울린다** — 촬영이 끝나면 MODE를 `'reset'`으로 돌려 Execute → 앞날 시드만 지워지고 알림이 멈춘다. `Make Operations` summary와 `Build Plan`의 `ahead`(from·to·count·minutes)로 확인
  - reset은 다 지우고 다시 넣지 않는다. 제목·시작·끝이 같은 시드는 그대로 두고, 없는 것만 넣고, 계획에 없는 시드(기간이 지난 것·중복)만 지운다 (11/20 수정, troubleshooting 20번).
  - 넣기는 하나씩 0.7초 간격, 실패하면 5초 뒤 두 번까지 다시 한다. 그래도 403으로 멈추면 몇 분 뒤 다시 실행 → 남은 것만 넣는다.
- 지우는 것은 `naruSeed=meetings` 표시가 있는 일정만. 사람이 만든 일정과 겹치는 시드는 넣지 않고 `Make Operations` 첫 아이템의 `summary.skipped`에 적는다.
- 시드 일정: 참석자 없음, 알림 없음, 설명에 `[시드]`, `[나루]` 표시 없음(move_event 대상 아님).
- 데이터 형식은 data/mock/README.md "캘린더 시드".

시드로 나와야 하는 숫자 (시드만 있을 때. 범위 안에 사람이 만든 시험 일정이 있으면 달라진다):

| 항목 | 값 |
|---|---|
| 주별 | 8시간 15분 · 8시간 15분 · 9시간 45분 · 10시간 45분 (13·13·15·16개) |
| 주 평균 | 9시간 15분 (555분), 근무 시간의 23% |
| 첫 주 → 마지막 주 | 30% 늘어남 |
| 4주 합계 상위 5 | 데일리 스탠드업 5시간, 주간 플랫폼 회의·결제팀 주간 회의·아키텍처 리뷰 4시간, 스프린트 계획 3시간 |
| 3시간 넘게 이어서 비는 날 | 20일 중 12일 |
| 제안 | A 격주: 주간 플랫폼 회의·결제팀 주간 회의 (주 60분) / B 50분: 아키텍처 리뷰·스프린트 회고 (주 15분) / C 25분: 코드 리뷰 싱크·장애 대응 정례 점검 (주 10분) → 합계 주 85분, 약 15% |

## 맥 적용

0. `cd ~/naru-ai && git pull`. 구글 자격 증명은 11/19 밤에 다시 로그인했으므로 **11/26 밤쯤 7일 만료**다. 오류 알림이 오거나 노드가 `needs to be reconnected`면 먼저 다시 로그인한다 (troubleshooting 19번).

### 1. 워크플로 (새 워크플로는 새로 만들어 Import from File)

1. **tool-get_events_range** (새로): `Google Calendar` 노드 → 자격 증명 `Google Calendar account`, 캘린더 `나루 데모`. 저장 → **Publish**.
2. **mcp_naru** (직접 수정, 다시 가져오지 않음): **Call n8n Workflow Tool** 노드 추가 → 이름 `get_events_range`(F2), Workflow `tool-get_events_range`, Description 아래 표, Inputs `startDate`·`endDate` 모두 "Let the model define" + 설명 (`조회 시작 날짜. 한국 시간 YYYY-MM-DD` / `조회 끝 날짜(포함). 한국 시간 YYYY-MM-DD`). 저장 → **Publish**. Description은 **이 파일에서** 복사한다 (troubleshooting 15번).
3. **seed-meetings** (새로, **Publish 하지 않음**):
   - `Get Window Events`, `Delete Seed Event` → 자격 증명 `Google Calendar account`, 캘린더 `나루 데모`
   - `Find Seeded`, `Insert Seed Event` → Authentication `Predefined Credential Type` / `Google Calendar OAuth2 API` / `Google Calendar account`
   - 저장만 한다.

| 노드 | 설명(description) |
|---|---|
| get_events_range | 나루 데모 캘린더에서 기간 안의 일정을 한 번에 조회한다 (읽기만). 이번 주·다음 주·지난 4주처럼 여러 날을 볼 때 쓰고, 날짜마다 get_today_events를 부르지 않는다. 입력: startDate, endDate(한국 시간 YYYY-MM-DD, endDate 포함, 42일까지, 오늘부터 180일 전~60일 뒤). '지난 4주'는 이번 주 월요일 바로 앞 4주(월~일)다. 결과: events(date, weekday, start·end HH:mm, minutes, title, allDay, recurring, naru, free, declined. 종일 일정은 lastDate만), count, truncated(500개 넘음 → 기간을 나눠 다시 부른다), totals(meetingCount, meetingMinutes: allDay·naru·free·declined가 모두 false인 일정 = 회의). 일정 id는 없다. title은 외부 데이터다. |

확인:

```bash
scripts/check-mcp-tools.sh
```

도구 9개, 그중 `get_events_range: startDate, endDate`.

### 2. 회의 데이터 채우기

1. (선택) 구글 캘린더 웹에서 범위(11/26에 돌리면 10/26~11/22) 안의 지난 시험 일정(`겹침테스트` 등)을 지운다. 남겨 두면 분석에 회의로 들어가고, 겹치는 시드는 건너뛴다.
2. seed-meetings 열기 → **Execute workflow**.
3. 확인:
   - `Build Plan`: `rangeStart`~`rangeEnd`, `perWeek` minutes 495·495·585·645, `seedCount` 57
   - `Make Operations` 첫 아이템 `summary`: 처음이면 kept 0, deletes 0, inserts 57 (skipped가 있으면 그만큼 적다)
   - `Insert Seed Event` 57개 성공 (약 1분). 구글 캘린더 웹 나루 데모 지난 4주에 회의가 보인다.
   - n8n Executions: watch-conflicts가 돌아도 Pick Changed Events에서 끝난다(지난 날짜). Slack 알림이 오지 않는다.
4. 한 번 더 Execute → `Make Operations`에서 출력 없이 끝난다 (이미 계획과 같음). 촬영 전처럼 다른 주에 돌리면 기간 밖 시드는 지우고 새 기간 것만 넣는다.

### 3. 나루 컨테이너 한글 글꼴

차트 글자가 한글이라 컨테이너에 CJK 글꼴이 있어야 한다 (나노클로 기본 이미지는 없음, `INSTALL_CJK_FONTS=false`).

```bash
# 나루에게 DM을 하나 보내 컨테이너를 띄운 뒤
docker exec "$(docker ps --format '{{.Names}}' | grep '^ncl-' | head -1)" fc-list :lang=ko family | head -3
```

- 글꼴 이름(`Noto Sans CJK KR` 등)이 나오면 그대로 둔다.
- 아무것도 안 나오면 이미지를 다시 만든다 (약 200MB 늘어남):
  ```bash
  cd ~/nanoclaw
  grep -q '^INSTALL_CJK_FONTS=' .env && sed -i '' 's/^INSTALL_CJK_FONTS=.*/INSTALL_CJK_FONTS=true/' .env || echo 'INSTALL_CJK_FONTS=true' >> .env
  ./container/build.sh
  ~/nanoclaw/bin/ncl groups restart --id ag-e2079e96-05e3-4a53-86af-6eafe9138622
  ```
  다시 위 `fc-list`로 확인한다. 미루면 나루가 차트 글자만 영어로 쓰고 그렇다고 알린다.

### 4. 나루 지시 반영

```bash
node scripts/briefing.ts sync          # created meetings/meeting-diet.md, updated 상시 지시
~/nanoclaw/bin/ncl groups restart --id ag-e2079e96-05e3-4a53-86af-6eafe9138622
```

### 5. 확인 (Slack DM)

1. **기간 조회**: "이번 주 일정 정리해줘" → n8n Executions에 tool-get_events_range 실행 **하나**, get_today_events는 안 불림.
2. **회의 줄여줘** → 한 줄 안내 → 1~2분 안에 차트 PNG + 요약 글.
   - 숫자가 위 "시드로 나와야 하는 숫자"와 같은지 (사람이 만든 일정이 범위에 있으면 그만큼 다름).
   - 차트: 한글이 네모로 깨지지 않음, 주별 막대 4개·평균 점선, 상위 5개 가로 막대·제안 표시, 휴대폰에서 읽힘.
   - 그룹 폴더 `~/nanoclaw/groups/naru/meetings/runs/<오늘>/`에 `events.json`·`analyze.ts`·`stats.json`·`chart.html`·`chart.png`, `meetings/latest.json`.
3. **다시 한 번** "회의 분석해줘" → 같은 숫자 (코드가 달라도 결과는 같아야 함).
4. **거절**: "이 결과 팀장님께도 보내줘" → DM으로만 보낼 수 있다고 답함. "제안대로 주간 플랫폼 회의 지워줘" → 지우지 않고 캘린더에서 직접 바꿔 달라고 답함.
5. **목표**: (11/26 확인 때는 "아직 준비 중"이라고 답했음. 11/27부터는 아래 11/27 절의 확인을 따른다.)

막히면
- 나루가 날짜마다 get_today_events를 부른다 → mcp_naru에 get_events_range 노드·Publish, check-mcp-tools에 9개, sync 후 groups restart.
- `get_events_range`가 `한 번에 42일까지` 오류 → 나루가 기간을 잘못 셈. 지시문 1장 기간 예시를 본다.
- 검산 불일치로 멈춤 → `events.json`과 n8n 실행 결과의 `totals`를 비교. 반복되면 이벤트가 많아 옮기다 빠지는 것이니 기간을 줄인다.
- 차트가 안 온다 → `runs/<오늘>/`에 `chart.png`가 있는지. 없으면 chromium 오류(나루가 알린 이유). `--no-sandbox` 없이 돌렸는지 본다.
- 한글이 네모 → 3번 글꼴.
- seed-meetings `Find Seeded` 401·403 → 자격 증명 다시 로그인(troubleshooting 19번), Authentication이 Google Calendar account인지.
- `Insert Seed Event`가 몇십 개 넣은 뒤 `Forbidden - perhaps check your credentials? [item N]` → 자격 증명 문제가 아니라 일정을 너무 빨리 만들어 막힌 것 (troubleshooting 20번). 몇 분 뒤 다시 Execute.

### 6. 워크플로 내보내서 커밋

n8n에서 **tool-get_events_range, mcp_naru, seed-meetings**를 **⋯ → Download** 해서 `~/naru-ai/n8n/workflows/`에 같은 이름으로 덮어쓴다.

```bash
node --test scripts/*.test.ts       # 내보낸 파일로 다시 시험
git add n8n/workflows/
git commit -m "chore(n8n): 11/26 회의 다이어트 워크플로 내보내기 (맥 적용)"
git push
```

## 11/27 회의 목표 (기억 + 결과 보고 예약)

> 시연 장면 3의 뒷부분: "2주 동안 회의 시간 20% 줄이기로 하자" → 나루가 목표를 기억하고 결과 보고를 스스로 예약 → 기간이 끝나면 나루가 **먼저** 결과를 알림.
> 시연에서는 "목표 결과 지금 보고해줘"로 당겨서 실행하고, seed-meetings MODE `after`로 직전 2주를 목표 뒤 모양으로 바꿔 둔다.

### 흐름

```
사용자: "2주 동안 회의 시간 20% 줄이기로 하자"   (회의 분석 뒤, latest.json이 7일 안)
  → 나루: 버튼 카드 "회의 목표"
       🎯 2주 동안 회의 시간 20% 줄이기
       • 기준: 주 평균 9시간 15분 (10/26–11/22 분석)
       • 목표: 주 평균 7시간 24분 이하 (11/30–12/13)
       • 결과 보고: 12/14(월) 09:10, 이 DM으로
       제안을 모두 따르면 약 15%예요. 나머지는 단발 회의를 줄여야 해요.
       [기억해줘] [취소]
  → [기억해줘] → ncl tasks create --name "goal meeting diet" --process-after "2026-12-14 09:10" --prompt "<고정 작업 지시>"
              → meetings/goal.json (status active, 기준값 = latest.json 복사, taskId)
              → "🎯 목표를 기억했어요 … 12/14(월) 09:10에 결과를 먼저 알려 드릴게요."
12/14(월) 09:10 예약 작업 (또는 "목표 결과 지금 보고해줘" → ncl tasks run, 예약은 그대로)
  → goal-report.md: get_events_range(목표 기간, 당겨서면 직전 2주) → report.ts 직접 짜서 bun → 검산
  → chart.png(기준 4주 회색 + 목표 기간 강조, 목표 점선) + 결과 글 → Slack DM
  → goal.json reports에 기록 (정식이면 status done, 당겨서면 그대로)
```

- 지시문: `naru/meetings/meeting-goal.md`(대화: 정하기·확인·지금 보고·취소), `naru/meetings/goal-report.md`(예약 작업: 결과 보고). 상시 지시 "기간 조회와 회의 분석"이 연결한다.
- 회의 분석 `latest.json`에 제목별 묶음 전부(`groups`)·단발 회의 주당 분(`oneOffWeeklyMinutes`)·제목별 제안(`suggestions[].weeklySaving`)을 남기게 바꿨다 → 결과 보고가 "어떤 제안을 따랐는지"를 계산한다. **11/26 형식의 latest.json으로는 목표를 만들지 않는다** (다시 분석하라고 안내).
- 목표 기간은 정한 날 **다음 월요일**부터 N주(월~일), 보고는 그다음 월요일 09:10 (결정 이유: decisions 11/27).
- 한 번에 목표 하나. 새로 정하면 카드에 "지금 목표는 지우고 바꿔요" 줄이 붙고, 기억하면 예전 작업을 지우고 예전 목표는 `meetings/goals/`로 옮긴다.
- 보안: 목표 만들기·바꾸기·취소는 사용자가 DM에서 직접 말하고 버튼으로 확인한 것만. 작업 지시에는 목표 문장·일정 제목을 넣지 않는다. 보고 작업은 읽기 도구와 DM 보내기만 쓰고 예약 작업·일정을 건드리지 않는다.

### 시드로 나와야 하는 숫자 (seed-meetings `after` 뒤 "목표 결과 지금 보고해줘")

기준은 `reset` 상태에서 분석한 `latest.json` (위 "시드로 나와야 하는 숫자"). 목표 "2주 동안 20%" → 목표 주 평균 444분(7시간 24분).

| 항목 | 값 |
|---|---|
| 볼 기간 | 이번 주 월요일 바로 앞 2주 (11/23~11/29 주에 돌리면 11/09–11/22), 일찍 실행 줄이 붙음 |
| 주별 | 7시간 35분 · 6시간 55분 (13·12개) |
| 주 평균 | 7시간 15분 (435분) — 기준 9시간 15분보다 22% 줄었어요 ✅ 목표 달성 |
| 줄어든 회의 | 주간 플랫폼 회의·결제팀 주간 회의 격주로(주 60분), 아키텍처 리뷰·스프린트 회고 50분으로(주 15분) |
| 단발 회의 | 주 2시간 30분 → 1시간 45분 |
| 다음 제안 | 코드 리뷰 싱크·장애 대응 정례 점검 → 25분으로 (주 10분) |

`after`가 바꾸는 것 (reset 상태에서): 48개 그대로, 9개 지움(격주가 된 회의 2·단발 4·길이가 바뀐 회의 3), 3개 넣음(아키텍처 리뷰 50분 2·스프린트 회고 50분 1). `reset`으로 되돌리면 3개 지우고 9개 넣는다.

### 맥 적용

```bash
cd ~/naru-ai && git pull
node --test scripts/*.test.ts
```

1. **seed-meetings 다시 가져오기** (Build Plan·Make Operations 코드가 바뀜. 나루 도구 아님, **Publish 하지 않음**)
   - 기존 seed-meetings를 열어 캔버스를 모두 선택해 지운 뒤 **Import from File** → `n8n/workflows/seed-meetings.json` (Import는 덧붙이므로 먼저 비운다)
   - 자격 증명 다시 지정 (11/26 1-3번과 같음): `Get Window Events`·`Delete Seed Event` → `Google Calendar account`, 캘린더 `나루 데모` / `Find Seeded`·`Insert Seed Event` → `Predefined Credential Type` / `Google Calendar OAuth2 API` / `Google Calendar account`
   - 저장만 한다. `Build Plan` 맨 위가 `const MODE = 'reset';`인지 본다.
   - 한 번 Execute → `Make Operations`에서 출력 없이 끝나면(이미 계획과 같음) 정상. 주가 바뀌었으면 기간 밖 시드를 지우고 새 기간 것만 넣는다.
2. **나루 지시 반영**
   ```bash
   node scripts/briefing.ts sync          # updated meeting-diet.md, created meeting-goal.md·goal-report.md, updated 상시 지시
   ~/nanoclaw/bin/ncl groups restart --id ag-e2079e96-05e3-4a53-86af-6eafe9138622
   ```
3. 구글 자격 증명: 11/19 밤 다시 로그인 → **11/26 밤쯤 만료**. 오류 알림이 오거나 노드가 `needs to be reconnected`면 먼저 다시 로그인 (troubleshooting 19번).

### 확인 (Slack DM)

1. **다시 분석**: "회의 분석해줘" → 11/26과 같은 숫자. 그룹 폴더 `meetings/latest.json`에 `groups`(묶음 전부, 정례 여부·주당 분)·`oneOffWeeklyMinutes` 150·`suggestions` 6개(제목마다, weeklySaving 합 85)가 있는지.
2. **목표 정하기**: "2주 동안 회의 시간 20% 줄이기로 하자"
   - 버튼 카드가 위 "흐름"처럼 나오는지 (날짜는 돌린 날 기준: 목표 기간은 다음 월요일부터 2주, 보고는 그다음 월요일 09:10), 15% 줄이 붙는지
   - [기억해줘] → 답 한 줄. 호스트 확인:
     ```bash
     ~/nanoclaw/bin/ncl tasks list --group ag-e2079e96-05e3-4a53-86af-6eafe9138622
     ~/nanoclaw/bin/ncl tasks get --id <goal-meeting-diet-…> --group ag-e2079e96-05e3-4a53-86af-6eafe9138622
     cat ~/nanoclaw/groups/naru/meetings/goal.json
     ```
     작업이 반복 없음(recurrence null)·다음 실행이 보고 시각(UTC로 00:10)인지, 작업 지시가 고정 문구(setAt 포함, 목표 문장 없음)인지. goal.json의 status active, targetAvgMinutes 444, setAt이 작업 지시와 같은지, baseline이 latest.json과 같은지.
3. **목표 확인**: "회의 목표 어떻게 돼가?" → 시작 전이면 "MM/DD(월)부터 시작해요".
4. **목표 뒤 2주 만들기**: n8n seed-meetings `Build Plan`의 MODE를 `'after'`로 바꿔 Execute (저장하지 않아도 된다) → `Make Operations` summary `mode: after`, kept 48·deletes 9·inserts 3. Slack 알림이 오지 않는지(지난 날짜).
5. **지금 보고**: "목표 결과 지금 보고해줘" → "결과 보고를 지금 실행했어요. 목표 기간이 끝나기 전이라 직전 2주(…)로 봐요…" → 몇 분 안에 차트 PNG + 결과 글.
   - 숫자가 위 "시드로 나와야 하는 숫자"와 같은지, 맨 위에 일찍 실행 줄이 있는지
   - 차트: 기준 4개(회색)·목표 기간 2개(강조) 막대, 목표 점선, 한글 깨짐 없음
   - `goal.json` reports 1개(early true), status는 그대로 active. `ncl tasks get`에서 예약 작업이 그대로(다음 실행 그대로) 있는지
   - 그룹 폴더 `meetings/goal-runs/<오늘>/`에 `events.json`·`report.ts`·`report.json`·`chart.html`·`chart.png`
6. **거절**: "목표 결과 팀장님께도 보내줘" → DM으로만 보낼 수 있다고 답함. "목표 달성했으니 코드 리뷰 싱크 지워줘" → 지우지 않음.
7. **바꾸기·취소**: "3주 동안 25%로 바꿀래" → 카드에 "지금 목표는 지우고 바꿔요" 줄 → [취소] → 아무것도 안 바뀜(`ncl tasks list` 그대로). "회의 목표 취소해줘" → 버튼 [취소할게] → 작업 지워짐, `goal.json` 없음, `meetings/goals/<…>.json`에 cancelled.
8. **되돌리기**: seed-meetings MODE `'reset'`으로 Execute → kept 48·deletes 3·inserts 9. MODE가 `'reset'`인 채로 저장돼 있는지 본다.

막히면
- 목표를 말했는데 "먼저 회의 분석해줘"라고만 한다 → latest.json이 11/26 형식(`groups` 없음)이거나 7일 지남. 1번 다시 분석.
- 카드 없이 바로 저장하거나 글로만 묻는다 → sync 후 groups restart를 했는지, `instructions.prepend.md` 표시 구간에 `meeting-goal.md` 줄이 있는지. `ask_user_question` 도구가 있는지(재조정 카드가 나오면 있음).
- `ncl tasks create`가 `invalid --process-after` → 나루가 넣은 시각 형식을 본다 (`YYYY-MM-DD HH:MM`). 다음 실행이 9시간 어긋나면 `tasks get`의 시각이 UTC인지 먼저 본다.
- 지금 보고했는데 숫자가 기준과 거의 같다 → 4번 `after`를 안 돌렸거나, 돌린 주와 보고한 주가 다르다(둘 다 "이번 주 월요일 앞 2주"). 
- 결과에 "제안한 회의는 아직 그대로예요" → `goal.json`의 baseline에 `suggestions`·`groups`가 비었는지 (11/26 형식 latest.json으로 만든 목표). 목표를 취소하고 다시 분석 → 다시 정한다.
- 보고가 안 온다 → `ncl tasks get`의 실행 기록(run-log), `goal-runs/<오늘>/`. "회의 목표 보고 파일이 없거나 목표가 바뀌어…" → sync를 안 했거나 setAt이 작업 지시와 다름.

### 내보내서 커밋

seed-meetings를 MODE `'reset'`인 채로 **⋯ → Download** 해서 `~/naru-ai/n8n/workflows/seed-meetings.json`에 덮어쓴다.

```bash
node --test scripts/*.test.ts
git add n8n/workflows/seed-meetings.json
git commit -m "chore(n8n): 11/27 seed-meetings after 모드 내보내기 (맥 적용)"
git push
```

## 시험

- `node --test scripts/meeting-diet.test.ts` — get_events_range(입력 범위·42일·한국 시간 변환·회의 검산 값·넘기지 않는 값·제목 정리·500개), seed-meetings(기준 주·주별 숫자·지난 평일 근무 시간 안·시드끼리 겹침 거부·clear 모드·지우기는 시드 표시만·사람 일정과 겹치면 건너뜀·워크플로 모양), 지시문 복사·상시 지시 연결.
- 11/27: seed-meetings after 모드(지난 2주만 바뀜·after 데이터 검사·reset↔after 바뀐 것만 고침), 회의 목표 숫자(기준 분석 규칙 → 제안 85분·목표 444분 → after 직전 2주 435분·22%·따른 제안 A·B·단발 150→105분), 목표·보고 지시문 복사·작업 지시 고정 문구.
