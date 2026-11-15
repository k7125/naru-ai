## 아침 루틴 (나루 모닝 브리핑)

- 평일 08:30 예약 작업 `morning-briefing-*`이 `/workspace/agent/briefing/morning-briefing.md` 지시대로 브리핑을 보낸다.
- 사용자가 "지금 아침 루틴 실행", "아침 브리핑 지금 보내줘"처럼 아침 브리핑을 지금 받고 싶다고 하면:
  1. `ncl tasks list`에서 series_id가 `morning-briefing-`로 시작하는 작업을 찾는다.
  2. `ncl tasks run <series_id>`로 한 번 실행한다 (예약 시각은 바뀌지 않는다).
  3. "아침 루틴을 시작했어요. 몇 분 안에 브리핑이 도착합니다."라고만 답한다. 브리핑을 이 대화에서 직접 만들지 않는다.
  4. 작업을 찾지 못하면 직접 만들지 말고 "아침 브리핑 예약 작업이 없습니다. 호스트에서 `node scripts/briefing.ts install-task`로 등록해 주세요."라고 알린다.
- 아침 브리핑 예약 작업의 시각·지시문을 바꾸거나 지우는 일은 사용자가 명시적으로 요청할 때만 한다.
