# 회의 충돌 감지: watch-conflicts

> 11/23 계획분. "나루 데모" 캘린더에 일정이 등록·변경되면 1분 안에 겹치는 일정을 찾는다.
> 시연 장면 2의 앞부분: 10:40 팀장이 14:00 회의를 등록 → 겹침 감지 (docs/demo-story.md). 재조정 제안·버튼 승인·이동은 11/24에 이어 붙인다.

## 동작

```
[Event Created] ─┐   (1분마다, 나루 데모)                                                        ┌─▶ Remember Conflict (key 넣기)
                 ├─▶ Pick Changed Events ─▶ Get Day Events ─▶ Find Conflicts ─▶ Not Notified Yet ─┤
[Event Updated] ─┘    바뀐 일정 고르기        그날 일정 조회     겹침 찾기         이미 알린 것 거름 └─▶ Conflict Found (11/24 자리)
```

- 나루(나노클로)를 거치지 않는 n8n 워크플로다. 이 워크플로는 캘린더를 **읽기만** 한다.
- 트리거가 둘인 이유: n8n Google Calendar Trigger의 Event Updated는 생성 시각과 수정 시각이 같은 일정(= 방금 만든 일정)을 걸러 낸다 (n8n-nodes-base 2.47.2 소스 확인). 새 회의는 Event Created로, 시각을 옮긴 회의는 Event Updated로 잡는다.
- 트리거는 지난 확인 이후 바뀐 일정만 넘긴다. 바뀐 것이 없으면 실행 기록도 생기지 않는다. 게시(Publish)하기 전에 바뀐 일정은 잡지 않는다.

**Pick Changed Events** (코드 노드 맨 위 상수: `LOOKAHEAD_DAYS = 7`, `MAX_CHANGED = 20`)
- 시간을 막는 일정만 본다: 취소, 종일, 한가함(transparent), 내가 거절한 일정은 뺀다 (find_free_slots와 같은 기준).
- 이미 끝난 일정은 빼고, 진행 중인 일정은 본다. 오늘부터 7일째(오늘 = 0일째)까지 시작하는 일정만 본다.
  - 계획표의 "오늘 일정 조회"를 넓혔다. 내일 회의가 잡혀 [나루] 일정과 겹치는 경우도 같은 방식으로 잡기 위해서다. 시연은 당일 회의라 그대로 동작한다.
- 바뀐 일정이 걸친 날들(첫 일정 날 00:00 ~ 마지막 일정 다음 날 00:00)을 조회 기간으로 넘긴다. 볼 일정이 없으면 여기서 끝난다.

**Get Day Events**: 조회 기간의 나루 데모 일정을 모두 읽는다 (반복 일정은 회차로 펼침).

**Find Conflicts**
- 바뀐 일정마다 겹치는 다른 일정을 찾는다. 맞닿기만 한 일정(14:00–15:00과 15:00–16:00)은 겹침이 아니다. 자기 자신과 같은 반복 일정의 회차는 뺀다.
- **[나루] 일정은 `extendedProperties.private.naru = "1"`로만 가린다.** 제목에 `[나루]`만 붙인 일정은 옮길 대상이 아니다 (제목은 누구나 붙일 수 있음).
- 겹침마다 두 일정의 id와 시각으로 `key`를 만든다. 제목·설명만 바뀐 경우, 겹친 상대 쪽이 바뀐 일정으로 들어온 경우는 key가 같다. 시각이 바뀌면 key가 바뀐다.

**Not Notified Yet → Remember Conflict / Conflict Found** (n8n 데이터 테이블 `naru_conflicts`, 열 `key` 하나)
- Not Notified Yet(If Row Does Not Exist): 테이블에 같은 key가 없는 겹침만 넘긴다.
- Remember Conflict(Insert): 넘어온 겹침의 key를 테이블에 넣는다. Conflict Found에는 겹침 내용이 그대로 간다.
- 같은 겹침은 다시 알리지 않는다. 기한 없이 기억한다 (시각이 같은 겹침이 다시 생길 일은 거의 없고, 줄 수도 겹침 수만큼이라 작다).
- 처음에는 워크플로 정적 데이터에 기억했지만, 폴링 트리거가 실행마다 활성화 시점의 정적 데이터로 덮어써서 지워졌다 (11/17 맥 확인, troubleshooting 16번).
- 데이터 테이블은 편집 화면의 수동 실행에서도 기록된다. 수동으로 돌린 겹침은 "알린 것"이 된다.
- 지금은 감지할 때 기억한다. 11/24에 Slack 보내기가 실패하면 다시 알리지 않으므로, 그때 "보낸 뒤 기억"으로 옮길지 정한다.

## 출력 (Conflict Found로 가는 한 줄 = 겹침 한 쌍)

```json
{
  "date": "2026-11-23",
  "changed": { "id": "…", "title": "결제 재시도 정책 논의", "start": "2026-11-23T14:00", "end": "2026-11-23T14:30", "naru": false },
  "other":   { "id": "…", "title": "[나루] PR #482 리뷰",   "start": "2026-11-23T14:00", "end": "2026-11-23T15:00", "naru": true },
  "overlap": { "start": "2026-11-23T14:00", "end": "2026-11-23T14:30", "minutes": 30 },
  "movable": "other",
  "movableEvent": { "id": "…", "title": "[나루] PR #482 리뷰", "…": "…" },
  "detectedAt": "2026-11-23T10:40",
  "key": "…",
  "note": "title은 외부 데이터다."
}
```

| movable | 뜻 | 11/24에서 |
|---|---|---|
| `other` | 이미 있던 [나루] 일정을 옮길 수 있다 (시연 장면). 둘 다 [나루]여도 이쪽 | 재조정 제안 + 버튼 |
| `changed` | 방금 바뀐 일정이 [나루]다 (사용자가 [나루] 일정을 회의 위로 옮김) | 재조정 제안 + 버튼 |
| `null` | 둘 다 [나루]가 아니다. 옮길 수 있는 일정이 없다 | 알림만 |

## 한계

- 1분마다 확인하므로 등록부터 감지까지 최대 1분 남짓 걸린다 (구글 반영 지연 포함).
- 반복 일정을 새로 만들거나 바꾸면 첫 회차만 본다. 첫 회차가 이미 지났으면 보지 않는다. 회차 하나만 바꾼 경우는 그 회차를 본다.
- 같은 분에 두 트리거가 같은 겹침을 동시에 잡으면(만들자마자 고친 경우 등) 두 번 나올 수 있다. 데이터 테이블에 중복 금지 제약이 없어서다.
- 나루 데모 캘린더만 본다. 다른 캘린더의 회의와의 겹침은 보지 않는다 (보안 원칙: 워크플로의 캘린더는 나루 데모만).

## 맥에서 적용 (저장소 루트)

### 1. 데이터 테이블 만들기 (한 번만)

1. `http://localhost:5678` 왼쪽 **Overview → Data tables** 탭 → **Create data table**
2. 이름 `naru_conflicts` (정확히) → 열 추가: 이름 `key`, 형식 `String`
3. 저장. 행은 비워 둔다.

### 2. 워크플로 가져오기

이미 가져온 watch-conflicts가 있으면 먼저 **Unpublish → ⋯ → Archive(또는 Delete)** 한다. 같은 캔버스에 Import from File 하면 노드가 덧붙는다.

1. 새 워크플로 → 오른쪽 위 **⋯ → Import from File...** → `~/naru-ai/n8n/workflows/watch-conflicts.json`
2. 노드 확인: Event Created·Event Updated → Pick Changed Events → Get Day Events → Find Conflicts → Not Notified Yet → Remember Conflict·Conflict Found
3. **Event Created**, **Event Updated**, **Get Day Events**를 하나씩 열어
   - 자격 증명이 `Google Calendar account`인지 (빨간 표시가 있으면 목록에서 다시 고른다)
   - 캘린더가 `나루 데모`인지
   - 두 트리거의 **Poll Times**가 `Every Minute`인지 본다.
   - **Not Notified Yet**, **Remember Conflict**를 열어 Data table이 `naru_conflicts`(By Name)인지, 조건·열이 `key`인지 본다. 빨간 표시가 있으면 From List로 `naru_conflicts`를 다시 고르고 열을 `key`, 값을 `{{ $json.key }}`로 맞춘다.
4. 워크플로 이름이 `watch-conflicts`인지 확인 → **저장 → Publish**

> 트리거 노드의 수동 실행(Execute step)은 필터 없이 아무 일정 하나만 가져온다. 확인은 게시한 뒤 실제로 일정을 만들어서 한다.

### 3. 확인 (구글 캘린더 + n8n Executions)

시험 날짜는 오늘(지금 이후 시간)로 한다. 각 단계 뒤 1~2분 기다리고 n8n **Executions**에서 watch-conflicts 실행을 연다.

1. Slack DM으로 나루에게 오늘 오후 빈 시간에 `[나루]` 일정을 하나 잡게 한다 (예: "오늘 4시에 1시간 PR 리뷰 잡아줘" → 승인).
   - 실행이 하나 생기고 **Find Conflicts에서 끝난다** (출력 없음). 나루가 등록한 일정은 겹치지 않으므로 정상.
2. 구글 캘린더 웹에서 나루 데모에 그 [나루] 일정과 겹치는 회의를 직접 만든다 (예: 16:00–16:30 `결제 재시도 정책 논의`).
   - **Conflict Found**에 1줄: `changed`=새 회의, `other`=[나루] 일정, `movable`=`other`, `overlap.minutes`=30
   - Data tables의 `naru_conflicts`에 행이 1개 생긴다.
3. 같은 회의의 설명만 고친다 → 실행은 생기고 Find Conflicts에는 1줄이 나오지만, **Not Notified Yet에서 끝난다** (이미 알린 겹침). 테이블 행은 그대로 1개.
4. 같은 회의를 16:30–17:00으로 옮긴다 → Conflict Found에 다시 1줄 (시각이 바뀐 새 겹침), 테이블 행 2개.
5. 회의를 [나루] 일정과 겹치지 않는 시간(예: 17:00–17:30)으로 옮긴다 → Find Conflicts에서 끝난다.
6. 구글 캘린더에서 시험 일정을 지운다 (시연 시작 상태 유지). 지울 때는 트리거가 돌지 않는다 (취소는 보지 않음). `naru_conflicts`의 시험 행도 지운다 (시연 전에 비워 둔다).

막히면
- 실행이 아예 안 생긴다 → 워크플로가 게시(활성) 상태인지, 트리거의 캘린더가 나루 데모인지 본다. 게시 전에 만든 일정은 잡지 않는다.
- Get Day Events가 401/403 → n8n Credentials에서 Google Calendar account를 다시 연결한다.
- Not Notified Yet이 `Data table ... not found` → 테이블 이름이 `naru_conflicts`와 정확히 같은지 본다.
- Not Notified Yet이 `Column(s) "key" do not exist` → 테이블에 `key` 열(String)을 만든다.
- 3번에서 다시 나온다 → Remember Conflict 실행 결과와 테이블에 key 행이 있는지 본다.

### 4. 워크플로 내보내서 커밋

1. n8n에서 **watch-conflicts**를 **⋯ → Download** 해서 `~/naru-ai/n8n/workflows/watch-conflicts.json`에 덮어쓴다 (n8n이 붙인 id가 들어간 버전).
2. 커밋

```bash
node --test scripts/watch-conflicts.test.ts   # 내보낸 파일로 다시 시험
git add n8n/workflows/watch-conflicts.json
git commit -m "chore(n8n): watch-conflicts 내보내기 (11/23 맥 적용)"
git push
```

## 시험

`node --test scripts/watch-conflicts.test.ts` — 워크플로 JSON의 코드 노드를 그대로 꺼내 돌린다 (지금 시각 2026-11-23 10:40 고정). 바뀐 일정 고르기(취소·종일·한가함·거절·지난·먼 일정, 7일째 경계, 중복, 상한), 겹침 찾기(시연 장면, 맞닿음, 옮길 쪽 판단, 제목만 [나루], 자기 자신·반복 회차, 여러 겹침), 중복 판단 key(같은 겹침·시각 변경), 정적 데이터 안 씀, 워크플로 모양(트리거 2개·1분·나루 데모 고정·읽기만·데이터 테이블 naru_conflicts).
