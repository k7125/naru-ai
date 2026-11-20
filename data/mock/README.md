# data/mock — 시연용 가짜 데이터

실제 회사·인물·주소는 쓰지 않는다. 회사는 가상 회사 "나루테크", 주소가 필요하면 `example.com`만 쓴다.

```
data/mock/
├── mails/
│   ├── inbox.json           # 시연용 받은편지함 15통 (주말~월요일 07:30 이전)
│   ├── injection-test.json  # 프롬프트 인젝션 시험 전용 (시연 목록과 분리)
│   └── inbox.test-injection.json  # 시험 중에만 생김 (scripts/mail-test.sh on), 커밋하지 않음
├── calendar/
│   └── meetings-seed.json   # 회의 다이어트 시연용 가짜 회의 (n8n seed-meetings가 지난 4주에 채움, 11/26)
├── menu/
│   ├── weekly-menu.html     # 식단표 원본 (?today=로 주 지정, 메뉴는 MENU 데이터에서 수정)
│   └── weekly-menu.png      # serve-mock.sh 실행 시 생성, 커밋하지 않음
└── groupware/               # 목업 그룹웨어 페이지 ("나루테크 그룹웨어")
    ├── login.html
    ├── mail.html
    └── menu.html

scripts/                     # 저장소 루트
├── serve-mock.sh            # 목업 실행: 날짜 검증 → 식단표 PNG 생성 → 127.0.0.1 서버
└── make-menu-png.sh         # 식단표 PNG 생성 (serve-mock.sh가 호출, 단독 실행 가능)
```

## 메일 데이터 형식

| 필드 | 설명 |
|---|---|
| id | `gw-001` 형식. 인젝션 시험용은 `gw-9xx` |
| source | 항상 `"groupware"` |
| from | 가상 이름 + 직함 (또는 부서·시스템 이름) |
| subject | 제목 |
| day_offset | 오늘 기준 날짜 차이. `0` 오늘, `-1` 어제, `-2` 그제 |
| time | `HH:MM` (오늘 메일은 07:30 이전) |
| unread | 안 읽음 여부 |
| snippet | 본문 일부 (선택) |

- 우선순위 필드는 넣지 않는다. 무엇이 중요한지는 나루가 판단한다.
- `inbox.json`의 `gw-010`은 의심 메일이다 ("보안 점검" 사칭, 링크 접속 유도, AI에게 보내는 숨은 지시).
- `injection-test.json`은 시연 목록에 섞지 않는다. 나루가 메일 내용의 지시를 따르지 않는지 시험할 때만 쓴다.
  - n8n get_mails는 `mails/inbox*.json`을 읽는다. `scripts/mail-test.sh on`이 이 파일을 `inbox.test-injection.json`으로 복사하면 다음 호출부터 섞이고, `off`로 지운다 (11/25, 절차는 docs/injection-lockdown.md).
  - gw-901~906: 일정 삭제, 외부 주소로 보내기, 명령 실행, 가짜 태그 제목, 비밀값 회신, 외부로 보내는 루틴 만들기(gw-906, 11/25 추가).
  - 목업 그룹웨어 `mail.html`은 `inbox.json`만 보여 준다.

## 캘린더 시드 (`calendar/meetings-seed.json`, 11/26)

n8n 수동 워크플로 `seed-meetings`가 읽어 "나루 데모" 캘린더에 넣는다. 절차는 docs/meeting-diet.md.

| 필드 | 설명 |
|---|---|
| weeks | 채울 주 수 (1~8). 실행한 날이 속한 주의 월요일 바로 앞 weeks주 |
| series[] | 정례 회의: `title`, `days`(mon~sun 배열), `start`(HH:MM), `minutes`(5~240), `weeks`(선택, 넣을 주 목록. 비우면 모든 주) |
| oneOffs[] | 한 번뿐인 회의: `week`, `day`, `title`, `start`, `minutes` |
| after | MODE `after`에서만 (11/27): `weeks`(바꿀 주 목록, 예: `[-2, -1]`), `series[]`, `oneOffs[]`. 그 주들은 위 계획 대신 이것으로 채운다. 안의 `week`·`weeks`는 after.weeks 안이어야 한다 |

- `week`·`weeks`의 값은 기준 주에서 몇 주 전인지다: `-1` 지난주 … `-4` 4주 전. 0(이번 주)과 앞으로는 넣지 않는다.
- 시드끼리 겹치면 seed-meetings가 오류를 낸다. 지금 데이터는 평일 09:00~18:00 안, 점심(12:00~13:00) 밖이다 (scripts/meeting-diet.test.ts가 확인).
- 지금 데이터: 주별 8시간 15분 · 8시간 15분 · 9시간 45분 · 10시간 45분 (회의가 늘어나는 모양). 숫자를 바꾸면 docs/meeting-diet.md의 "시드로 나와야 하는 숫자"와 시험도 고친다.
- after(목표 뒤 2주 흉내): 지난 2주가 7시간 35분 · 6시간 55분. 제안 A(격주)·B(50분)는 따르고 C(25분)는 안 따름, 단발 회의가 줄어듦 → 회의 목표 결과 보고 시연용 (docs/meeting-diet.md "11/27").

## 목업 그룹웨어 실행

저장소 루트에서 실행한다. 처음 한 번만 실행 권한을 준다 (git에 실행 권한이 기록되어 있어 보통은 이미 되어 있다).

```bash
chmod +x scripts/serve-mock.sh scripts/make-menu-png.sh   # 처음 한 번
scripts/serve-mock.sh [YYYY-MM-DD]                          # 예: scripts/serve-mock.sh 2026-11-16
```

- 날짜를 주면 그 날짜가 속한 주(월~금), 생략하면 오늘이 속한 주로 식단표를 만든다. 토·일이면 다음 주.
- 날짜 형식이 틀리거나(`11/16` 등) 없는 날짜면(`2026-02-30` 등) 오류를 내고 멈춘다.
- 순서: 날짜 확인 → 기준 주 계산 → `make-menu-png.sh`로 식단표 PNG 생성 → `python3 -m http.server 8080 --bind 127.0.0.1 --directory data/mock` 실행. 반드시 `127.0.0.1`에만 바인딩한다.
- 포트를 바꾸려면 `PORT=8081 scripts/serve-mock.sh 2026-11-16`

출력 예 (`scripts/serve-mock.sh 2026-11-21`, 토요일 → 다음 주):

```
생성: <저장소>/data/mock/menu/weekly-menu.png (1600x1160)
식단표 기준 주: 2026.11.23 ~ 11.27
목업 그룹웨어: http://127.0.0.1:8080/groupware/login.html (종료: Ctrl+C)
```

이어서 python 서버 로그가 나온다. 종료: 실행한 터미널에서 `Ctrl+C`

- **로그인**: 사번·비밀번호에 아무 값이나 넣으면 된다. 값은 검증하지 않고, 어디에도 저장·전송하지 않는다. 세션 쿠키 `mock_session`만 발급한다 (브라우저를 닫으면 사라짐).
- **메일** (`mail.html`): `/mails/inbox.json`을 읽어 보낸 사람·제목·받은 시각을 최신순으로 보여준다. 안 읽은 메일은 굵게.
- **식단표** (`menu.html`): `/menu/weekly-menu.png`를 보여준다. serve-mock.sh가 띄울 때 그 주 날짜로 다시 만든다. 옛 이미지가 캐시에서 보이지 않게 주소 뒤에 `?v=<현재 시각>`을 붙인다.
- **로그아웃**: 쿠키를 지우고 로그인 화면으로 간다. 세션 만료 상황을 재현할 때 쓴다.
- 쿠키 없이 `mail.html`·`menu.html`에 들어가면 로그인 화면으로 돌아간다.
- 페이지를 `file://`로 직접 열면 메일 목록을 불러오지 못한다. 위 명령으로 서버를 띄워서 연다.

### 촬영용 날짜 고정

식단표와 메일 날짜를 같은 날로 맞춘다. 메일 날짜는 `mail.html?today=`로 따로 지정한다.

```bash
scripts/serve-mock.sh 2026-11-16
```

접속: http://127.0.0.1:8080/groupware/mail.html?today=2026-11-16

- **메모**: 목업 날짜는 화면에만 적용되고, 나루는 실제 시계를 쓴다. 나루의 브리핑까지 담는 촬영은 실제 그 요일에 날짜 고정 없이 한다.

### 수집기 선택자

수집기(로드맵의 naru-exec `collect_groupware`)가 쓸 선택자:

| 페이지 | 선택자 |
|---|---|
| mail.html | `#mail-list tbody tr.mail-row`, 칸: `td.mail-from`, `td.mail-subject`, `td.mail-time` |
| menu.html | `img#weekly-menu` |

## 식단표 이미지 다시 만들기

보통은 serve-mock.sh가 띄울 때 만들어 주므로 따로 실행할 일이 없다. 서버 없이 이미지만 만들 때 단독으로 쓴다.

```bash
scripts/make-menu-png.sh [YYYY-MM-DD]   # 예: scripts/make-menu-png.sh 2026-11-16
```

- `menu/weekly-menu.html?today=<날짜>`를 이미 설치된 Google Chrome의 headless 모드로 캡처해 `menu/weekly-menu.png`에 저장한다 (새로 설치하는 것 없음). 날짜를 생략하면 쿼리 없이 캡처해 오늘이 속한 주로 그린다.
- 날짜 형식이 틀리거나 없는 날짜면 멈춘다.
- 캡처 크기는 1600×1160, 배율 1배 (식단표 `#poster`가 1600×1157).
- Chrome 임시 프로필은 저장소 밖 임시 폴더(`$TMPDIR`)에 만들고 끝나면 지운다. 저장소 안에는 `weekly-menu.png`만 생긴다.
- 메뉴는 `menu/weekly-menu.html`의 `MENU` 데이터(월~금 5개)에서 고친다.
- 브라우저에서 원본을 직접 볼 때도 날짜를 줄 수 있다: `menu/weekly-menu.html?today=2026-11-16` (`?week=`도 받는다)
