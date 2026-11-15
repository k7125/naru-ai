# 나루 모닝 브리핑 — 예약 작업과 수동 실행

> 기준일: 2026-11-15 (11/19 계획분)
> 설정: `config/briefing.json` / 도구: `scripts/briefing.ts` / 지시문 원본: `naru/briefing/morning-briefing.md`

## 구성

```
[naru-ai 저장소]                                   [나루 그룹 폴더 ~/nanoclaw/groups/naru]   [컨테이너 안]
data/mock/menu/weekly-menu.png        ─ sync ─▶   briefing/weekly-menu.png        =  /workspace/agent/briefing/weekly-menu.png
naru/briefing/morning-briefing.md     ─ sync ─▶   briefing/morning-briefing.md    =  /workspace/agent/briefing/morning-briefing.md
naru/standing-instructions.md         ─ sync ─▶   instructions.prepend.md (표시 구간만)

나노클로 예약 작업 morning-briefing-xxxx (cron 30 8 * * 1-5, Asia/Seoul)
  └▶ 프롬프트: "morning-briefing.md를 읽고 그대로 수행"
       └▶ get_today_events · get_mails · sync_repos (n8n) + 식단표 이미지 직접 읽기
            └▶ send_message → Slack DM (destination slack-mg-17944) 한 번
```

- 예약 작업의 프롬프트는 짧게 두고, 브리핑 내용·형식은 지시문 파일에 둔다. 브리핑을 다듬을 때(11/20) 파일만 고치고 `sync`하면 된다. 작업을 다시 등록할 필요가 없다.
- 복사 경로(`groupDir`, `files[].dest`)와 예약 시각·대상은 모두 `config/briefing.json`에서만 정한다. `src`는 저장소 안, `dest`는 그룹 폴더 안만 허용한다.
- `instructions.prepend.md`는 나루도 직접 고칠 수 있는 파일이다. `sync`는 `<!-- naru-ai:begin -->` ~ `<!-- naru-ai:end -->` 구간만 바꾸고 나머지는 건드리지 않는다.
- 태스크 실행은 채팅과 분리된 세션에서 돈다. 최종 출력은 사용자에게 가지 않고 `groups/naru/tasks/<id>.md` 실행 기록에 남는다. 그래서 지시문이 `send_message`로 보내라고 명시한다.

## 처음 한 번 (맥, 저장소 루트)

```bash
node scripts/briefing.ts sync --regen        # 이번 주 식단표 PNG 생성 + 그룹 폴더로 복사 + 상시 지시 넣기
~/nanoclaw/bin/ncl groups restart --id ag-e2079e96-05e3-4a53-86af-6eafe9138622   # 상시 지시 적용 (sync가 바뀌었다고 알릴 때만)
node scripts/briefing.ts install-task        # 예약 작업 등록 (이미 있으면 그대로 둠)
node scripts/briefing.ts status              # 다음 실행 시각, 실행 횟수, 실행 기록 확인
```

- `--regen`은 `scripts/make-menu-png.sh`를 부른다 (Chrome headless). 날짜를 주면 그 주로: `--regen 2026-11-16`
- `--dry-run`으로 무엇이 바뀌는지만 볼 수 있다.

## 수동 실행 ("지금 아침 루틴 실행")

| 방법 | 명령 | 비고 |
|---|---|---|
| Slack DM | 나루에게 "지금 아침 루틴 실행" | 상시 지시에 따라 나루가 `ncl tasks run`으로 예약 작업을 한 번 실행한다. 브리핑은 채팅이 아니라 예약 작업이 보낸다 |
| 호스트 | `node scripts/briefing.ts run` | `ncl tasks run`과 같다 |

- `tasks run`은 지금 실행할 회차를 하나 더 넣을 뿐이라 평일 08:30 예약이 바뀌지 않는다 (`update --process-after now`와 다름).
- 시연·촬영 때는 수동 실행으로 시간을 당긴다.

## 바꿀 때

| 바꿀 것 | 고칠 곳 | 적용 |
|---|---|---|
| 브리핑 내용·형식·판단 기준 | `naru/briefing/morning-briefing.md` | `node scripts/briefing.ts sync` |
| 식단표 | `data/mock/menu/weekly-menu.html` | `sync --regen` |
| 수동 실행 문구 등 상시 지시 | `naru/standing-instructions.md` | `sync` 후 `ncl groups restart` |
| 예약 시각, 작업 프롬프트 | `config/briefing.json` 의 `task` | `install-task --update` |

- `ncl tasks update --recurrence`는 이미 잡힌 다음 실행 시각을 다시 계산하지 않는다(11/15 확인: 7:30→8:30으로 바꿨는데 다음 실행이 07:30 그대로). 그래서 `install-task --update`는 반복 시각이 바뀌면 작업을 지우고 다시 등록한다. 직접 고칠 때는 `ncl tasks update --id <id> --process-after "YYYY-MM-DD 08:30"`으로 다음 실행도 함께 바꾼다.
| 보낼 대상 | `config/briefing.json` 의 `destination` (`ncl destinations list`의 local_name) | `sync` |
| 복사 위치 | `config/briefing.json` 의 `groupDir`, `files` | `sync` |

## 알아둘 점

- **식단표는 주마다 새로 복사해야 한다.** 예약 작업의 `--script`는 컨테이너 안에서 돌아 호스트 파일을 복사할 수 없다. 지금은 주 첫 브리핑 전에 `sync --regen`을 사람이 실행한다. 자동화(launchd 등)는 로드맵. 나루는 이미지의 기준 주에 오늘이 없으면 메뉴를 지어내지 않고 "이번 주 것이 아님"이라고 쓴다.
- **잠자기**: 놓친 예약 작업은 깨어난 뒤 약 60초 안에 1회 실행되고 나머지 회차는 건너뛴다(코드 기준). 보내기는 Slack Web API라 소켓 연결이 죽어도 발송될 가능성이 있다(미확인). 08:30 전에 깨우기 예약(pmset)을 건다.
- **비용**: 평일 하루 1회. 나노클로의 하루 4회 초과 반복 제한에 걸리지 않는다.
- 그룹 폴더의 `plugins/weekly-menu.png`는 11/13 확인 때 남은 사본으로, 브리핑은 쓰지 않는다.

## 시험 (리눅스·맥 공통, 나노클로 없이)

```bash
node --test scripts/briefing.test.ts
```
