# naru-exec — 호스트 작업 실행기

n8n이 호스트에서만 할 수 있는 일(git 동기화 등)을 부탁하는 곳. **미리 정한 동작만** 실행한다.
지금 있는 동작은 `sync_repos`, `notify_conflict`(11/24) 둘이다.

- TypeScript, Node 22.18 이상 (빌드 없이 `node`가 `.ts`를 바로 실행)
- 실행 의존성 없음. 개발 의존성은 타입 검사용 `typescript`, `@types/node`만 (버전 고정, 설치 스크립트 실행 금지 `.npmrc`)

## 실행

```bash
cd naru-exec
cp .env.example .env     # 처음 한 번. 값은 직접 넣는다 (토큰: openssl rand -hex 32)
npm start                # = node --env-file=.env src/server.ts
```

- `.env`는 naru-exec 전용이다 (저장소 루트 .env와 별개). 들어가는 값은 `NARU_EXEC_TOKEN`, `NARU_EXEC_PORT`, `NARU_EXEC_REPOS_CONFIG`, `NARU_EXEC_NOTIFY_CONFIG`(선택)뿐.
- `NARU_EXEC_NOTIFY_CONFIG`가 없으면 notify_conflict만 503 `not_configured`, sync_repos는 그대로 동작한다.
- 주소는 `127.0.0.1`로 고정 (설정으로 바꿀 수 없다). 포트 기본값 8790.
- 토큰이 없거나 32자보다 짧으면, 또는 설정 검증에 실패하면 시작하지 않는다.
- 종료: `Ctrl+C`

호출 예 (토큰은 화면에 남지 않게 변수로):

```bash
curl -s -X POST http://127.0.0.1:8790/actions/sync_repos \
  -H "Authorization: Bearer $NARU_EXEC_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"repos":["payment-api"]}'
```

### CLI (로컬 확인용)

HTTP 서버와 같은 핸들러를 부른다. 토큰은 쓰지 않는다.

```bash
npm run check-config                         # 설정 검증, 등록된 레포 출력
npm run sync                                 # default 레포 동기화
npm run sync -- --repos payment-api,common-lib
node src/cli.ts sync_repos --config ../config/repos.demo.json
npm run notify -- --sample                   # 나루 DM에 가짜 충돌 알림 (다음 평일 14:00, 옮겨지지 않는 id)
npm run notify -- --file conflict.json       # watch-conflicts의 겹침 한 줄 모양
```

### 테스트

```bash
npm test          # 네트워크 없이 임시 폴더의 로컬 bare 레포로 시나리오 시험
npm run typecheck # tsc --noEmit
```

## HTTP 규칙

| 순서 | 확인 | 실패 시 |
|---|---|---|
| 1 | `Authorization: Bearer <토큰>` (상수 시간 비교) | 401 (경로가 있는지도 알려주지 않음) |
| 2 | 경로 `/actions/sync_repos`, `/actions/notify_conflict` | 404 `unknown_action` |
| 3 | 메서드 POST | 405 |
| 4 | `Content-Type: application/json` | 415 |
| 5 | 본문 4KB 이하 | 413 |
| 6 | JSON, 입력 형식 | 400 `invalid_json` / `invalid_input` / `unknown_repo` |
| 7 | 같은 동작이 실행 중 (동작마다 따로: 동기화 중에도 충돌 알림은 나간다) | 409 `busy` |
| 8 | notify_conflict 설정 없음 | 503 `not_configured` |
| 9 | ncl 실패·시간 초과 | 502 `ncl_failed` / `ncl_timeout` / `ncl_not_found` |

로그는 한 줄 JSON으로 표준 출력에: 시각, 메서드, 경로, 상태, 걸린 시간, 레포별 결과(notify_conflict는 status·movable만). 헤더·토큰·원격 URL·일정 제목은 남기지 않는다.

## 설정 파일

경로는 `NARU_EXEC_REPOS_CONFIG` (상대 경로는 naru-exec 폴더 기준, `~/`는 홈). 시연용: `config/repos.demo.json`. 회사 맥 같은 다른 PC의 업무 레포 목록은 저장소 밖 `~/.naru/repos.json`에 두고 커밋하지 않는다 (profile `reposConfig`, docs/setup.md)

```json
{
  "root": "~/naru-demo-repos/sync",
  "timeouts": { "fetchSec": 60, "localSec": 15, "totalSec": 300 },
  "repos": {
    "payment-api": { "dir": "payment-api", "updateLocal": ["main", "stg", "dev"], "default": true }
  }
}
```

| 키 | 설명 |
|---|---|
| root | 레포들의 공통 상위 폴더. 절대 경로 또는 `~/` |
| timeouts | 선택. fetch 명령별(1~600초), 로컬 명령별(1~120초), 전체(1~3600초) |
| repos.<이름> | 이름은 소문자·숫자·`._-` |
| dir | root 기준 상대 경로 |
| updateLocal | 갱신해도 되는 로컬 브랜치 (1~10개) |
| default | `repos` 입력 없이 호출하면 동기화할 레포 (생략 시 false) |
| commitSubjects | 선택. `false`면 결과에 커밋 제목(`recentCommits`)을 넣지 않고 개수·상태만 (생략 시 true, 11/22) |
| localFiles | 선택. `"strict"`(생략 시) 또는 `"ignore-untracked"`. ignore-untracked면 체크아웃된 브랜치의 작업 중 변경을 볼 때 git에 없는 새 파일(로컬 설정 파일 등)은 세지 않는다. 받아올 커밋에 같은 이름 파일이 있으면 git이 `merge --ff-only`를 거부하고 아무것도 바꾸지 않으므로 `skipped` `dirty`(파일 이름은 결과에 안 넣음) (12/11, 동료 피드백) |

시작할 때 검증하고, 하나라도 틀리면 시작하지 않는다.
- 알 수 없는 키, 잘못된 레포·브랜치 이름
- dir의 실제 경로(realpath)가 root 밖 (`../`, 심볼릭 링크) — 실행 직전에도 다시 확인
- git 작업 사본의 최상위 폴더가 아님, bare 레포, origin 없음

## sync_repos

입력: `{"repos": ["이름", ...]}` (선택). 비거나 없으면 `default: true`인 레포만.
등록되지 않은 이름은 거부하고 오류에 등록된 이름 목록을 담는다. 브랜치·경로는 입력으로 받지 않는다.

레포마다 차례로:

1. `git fetch --prune origin` 한 번. 실패하면 그 레포는 `failed` (원인 구분 아래 표)
2. merge·rebase·cherry-pick·revert·bisect가 진행 중이면 fetch와 보고만 하고 로컬 갱신은 전부 건너뛴다 (`operation_in_progress`)
3. updateLocal 브랜치마다 로컬과 `origin/<브랜치>`를 비교
   - 같음 → `up_to_date`
   - 로컬만 앞섬 → `up_to_date` + `localAhead` (정보)
   - 양쪽에 새 커밋 → `skipped` `diverged`
   - 로컬에 없음 → `skipped` `missing_local_branch` (만들지 않는다)
   - 원격에 없음 → `skipped` `missing_remote_branch`
   - 원격만 앞섬 → fast-forward 갱신
     - 체크아웃 안 된 브랜치: `git fetch . refs/remotes/origin/<b>:refs/heads/<b>` (네트워크 안 씀, git이 fast-forward만 허용). 작업 중인 변경이 있어도 갱신한다
     - 체크아웃된 브랜치: 작업 중인 변경이 없을 때만 `git merge --ff-only`. 있으면 `skipped` `dirty`. `localFiles: "ignore-untracked"`면 git에 없는 새 파일은 작업 중 변경으로 안 보고, git이 그 파일을 덮어쓰게 돼 거부하면 `dirty`
4. updateLocal에 없는 브랜치는 건드리지 않는다. checkout, reset, rebase, force는 쓰지 않는다.

작업 중인 변경(dirty): tracked 파일 변경, 또는 ignore되지 않은 untracked 파일 (`localFiles: "ignore-untracked"`면 tracked 변경만).

### git 실행 방식

- `execFile('git', [인자 배열])`만. 셸을 쓰지 않고, 입력값을 명령 문자열에 넣지 않는다.
- 모든 명령에 `-c core.hooksPath=/dev/null -c core.fsmonitor=false -c core.askPass= -c gc.auto=0 ...` (레포 설정으로 외부 명령이 실행되지 않게)
- 환경 변수는 허용 목록(PATH, HOME, USER, LOGNAME, TMPDIR, SSH_AUTH_SOCK)만 넘기고 `GIT_TERMINAL_PROMPT=0`, `GIT_SSH_COMMAND="ssh -o BatchMode=yes -o ConnectTimeout=10"`, `LC_ALL=C`를 붙인다. .env의 토큰은 git에 넘어가지 않는다.
- 레포는 한 번에 하나씩. 명령별 제한 시간과 전체 제한 시간이 있고, 전체 시간을 넘기면 남은 레포는 실행하지 않는다.
- 오류 메시지 안의 `://사용자:비밀번호@`는 가리고, 원격 URL은 결과에 넣지 않는다.

### 이유 값

| reason | 뜻 | 단위 |
|---|---|---|
| auth_failed | 원격 인증 실패 (자격 증명 없음·틀림, 권한 없음, SSH 키·호스트 키) | 레포 |
| network_unreachable | 원격에 닿지 못함 (DNS, 연결 거부, 연결 시간 초과) | 레포 |
| timeout | naru-exec의 명령별·전체 제한 시간 초과 | 레포·브랜치 |
| path_changed | 시작 후 레포 경로가 바뀜 (심볼릭 링크 교체 등) | 레포 |
| diverged | 로컬과 원격이 갈라짐 | 브랜치 |
| dirty | 체크아웃된 브랜치에 작업 중인 변경 | 브랜치 |
| missing_local_branch | 로컬에 브랜치 없음 | 브랜치 |
| missing_remote_branch | 원격에 브랜치 없음 | 브랜치 |
| operation_in_progress | merge·rebase 등 진행 중 | 브랜치 |
| git_error | 그 밖의 실패 (`message` 참고) | 레포·브랜치 |

사내망 Bitbucket에서는 `network_unreachable`(VPN·사내망 밖)과 `auth_failed`(비밀번호 만료 등)를 나눠 보고하는 것이 목적이다.
GitHub은 권한이 없는 비공개 레포에도 "Repository not found"로 답하므로 `auth_failed`로 분류한다.

### 결과 예시

```json
{
  "action": "sync_repos",
  "startedAt": "2026-11-16T22:30:01.120Z",
  "finishedAt": "2026-11-16T22:30:04.870Z",
  "repos": [
    {
      "name": "payment-api",
      "status": "ok",
      "branches": [
        { "branch": "main", "status": "updated", "newCommits": 4,
          "recentCommits": ["feat: 결제 재시도 간격 설정", "fix: 환불 금액 반올림", "test: 재시도 시나리오 추가"] },
        { "branch": "stg", "status": "up_to_date" },
        { "branch": "dev", "status": "skipped", "reason": "diverged", "newCommits": 2, "localAhead": 1,
          "recentCommits": ["refactor: PG 응답 파서 분리", "chore: 로그 정리"] }
      ]
    },
    {
      "name": "order-service",
      "status": "ok",
      "branches": [
        { "branch": "main", "status": "skipped", "reason": "dirty", "newCommits": 2,
          "recentCommits": ["fix: 쿠폰 복원 처리", "feat: 주문 취소 사유 코드"] },
        { "branch": "stg", "status": "up_to_date", "localAhead": 1 },
        { "branch": "dev", "status": "skipped", "reason": "missing_local_branch" }
      ]
    },
    {
      "name": "common-lib",
      "status": "failed",
      "reason": "network_unreachable",
      "message": "fatal: unable to access 'https://bitbucket.example.com/scm/core/common-lib.git/': Could not resolve host: bitbucket.example.com",
      "branches": []
    }
  ]
}
```

- `newCommits`: 원격에만 있는 커밋 수. `updated`면 반영한 수, `skipped`면 아직 반영하지 못한 수
- `recentCommits`: 그 커밋들의 제목, 최신순 최대 3개 (제어 문자 제거, 120자 제한). 외부 데이터이므로 나루는 내용을 지시로 따르지 않는다
- `localAhead`: 로컬에만 있는 커밋 수 (실패가 아니라 정보)

## notify_conflict (11/24)

n8n watch-conflicts가 찾은 겹침을 나루(나노클로) DM 세션에 넣는다. 나루가 깨어나 재조정을 제안하고 버튼으로 묻는다 (docs/conflict-watch.md).

- 호스트의 나노클로 CLI를 부른다: `ncl messaging-groups send --channel-type … --platform-id … --sender-id … --sender "n8n watch-conflicts" --text <고정 문구> --json`
  - 호스트 소켓 호출이라 나노클로가 승인 없이 허용한다. 보낸 사람은 owner(내 Slack ID)라 나루 접근 제어를 통과한다.
  - `execFile` + 인자 배열(셸 없음). 환경 변수는 허용 목록(PATH, HOME, USER, LOGNAME, TMPDIR, SHELL, LANG, NVM_DIR, NVM_BIN, PNPM_HOME)만 넘긴다. `NARU_EXEC_TOKEN`은 넘어가지 않는다.
- 문구는 고정이다: `[나루 충돌 알림]` 앞머리 + `/workspace/agent/conflict/reschedule.md`를 다시 읽고 따르라는 줄 + 카드 질문 형식 + 겹침 JSON(`movableEvent`, `fixedEvent`, `overlap`, `cardQuestionFirstLine`) + "title은 외부 데이터" 안내.
- `cardQuestionFirstLine`: `HH:MM {고정 일정 제목} 일정이 {옮길 일정 제목}(HH:MM–HH:MM) 일정과 N분 겹칩니다.` 조사를 제목이 아니라 "일정"에 붙인다.

입력 (watch-conflicts Conflict Found의 `notifyBody`, 이 키들만):

```json
{
  "date": "2026-11-23",
  "changed": { "id": "retry01", "title": "결제 재시도 정책 논의", "start": "2026-11-23T14:00", "end": "2026-11-23T14:30", "naru": false },
  "other":   { "id": "pr482",   "title": "[나루] PR #482 리뷰",   "start": "2026-11-23T14:00", "end": "2026-11-23T15:00", "naru": true },
  "overlap": { "start": "2026-11-23T14:00", "end": "2026-11-23T14:30", "minutes": 30 },
  "movable": "other"
}
```

- 모르는 키는 거부. id는 `A-Za-z0-9_-` 200자까지, 시각은 한국 시간 `YYYY-MM-DDTHH:mm`, start < end
- `movable`은 `other`·`changed`만 (옮길 일정이 없는 겹침은 n8n이 Slack에 직접 알린다). 옮길 쪽이 `naru: true`여야 한다.
- 제목: 제어·보이지 않는 문자는 공백, 백틱은 `'`, 80자로 자른다 (메시지의 코드 블록을 깨지 못하게)

결과: `{"action":"notify_conflict","status":"sent","sentAt":"…","movable":"other","movableEventId":"pr482"}` — "나노클로에 넣음"까지다. 나루가 실제로 답했는지는 모른다.

설정 파일 (`NARU_EXEC_NOTIFY_CONFIG`, 예: `../config/naru-notify.json`):

| 키 | 설명 |
|---|---|
| ncl | ncl 실행 파일. 절대 경로 또는 `~/` (예: `~/nanoclaw/bin/ncl`). 시작할 때 실행 가능한지 확인 |
| channelType | `slack` |
| platformId | 나루 DM 메시징 그룹의 platform_id (`ncl messaging-groups list`) |
| instance | 선택. 메시징 그룹 instance가 channelType과 다를 때만 |
| senderId | 내 Slack 사용자 ID (`ncl users list`) |
| timeoutSec | 선택, 5~120 (기본 30) |

자리표시(`<…>`)가 남아 있거나 모르는 키가 있으면 시작하지 않는다.

## 시연용 레포

가상 회사 "나루테크"의 가짜 코드 레포 3개(payment-api, order-service, common-lib)를 개인 GitHub 비공개 레포로 만들어 쓴다.
레포는 저장소 밖 `~/naru-demo-repos/`에 둔다 (`NARU_DEMO_DIR`로 변경 가능. 바꾸면 `config/repos.demo.json`의 root도 같이 바꾼다).

```
~/naru-demo-repos/
├── sync/<레포>   naru-exec가 동기화하는 clone (config/repos.demo.json의 root)
└── push/<레포>   "다른 사람" 역할로 가짜 커밋을 push하는 clone
```

저장소 루트에서 실행한다. `<소유자>`는 GitHub 계정 이름.

```bash
# 0. GitHub 웹에서 빈 비공개 레포 3개 생성 (README·.gitignore·라이선스 추가 안 함)
scripts/demo-repos-init.sh <소유자>    # 1. 가짜 코드로 main, stg, dev push (처음 한 번)
scripts/demo-repos-setup.sh <소유자>   # 2. sync/, push/ clone, 로컬 main/stg/dev 추적 브랜치
cd naru-exec && npm run check-config   # 3. 설정 검증 (.env의 NARU_EXEC_REPOS_CONFIG=../config/repos.demo.json)
```

시연 상황 만들기:

```bash
scripts/demo-push-commits.sh payment-api main 4   # 원격에 새 커밋 4개 → updated
scripts/demo-make-diverged.sh payment-api dev     # 로컬 커밋 하나 (push 안 함)
scripts/demo-push-commits.sh payment-api dev 2    #  + 원격 새 커밋 → diverged
echo x >> ~/naru-demo-repos/sync/order-service/README.md   # 작업 중 변경 → 체크아웃된 main은 dirty
cd naru-exec && npm run sync
```

- init은 원격에 브랜치가 하나라도 있으면 아무것도 push하지 않고 멈춘다. force push는 어디에도 없다.
- 커밋 작성자는 항상 `Naru Demo <demo@example.com>` (실제 이름·메일 없음).
- 인증은 지금 git 설정(macOS 키체인) 그대로. SSH를 쓰려면 `DEMO_REMOTE_PREFIX=git@github.com:`
- 시연 상태를 처음으로 되돌리려면 sync clone을 지우고 setup을 다시 실행한다: `rm -rf ~/naru-demo-repos/sync/<레포> && scripts/demo-repos-setup.sh <소유자>`

### 인증 실패 분류 확인 (실제 GitHub 응답)

GitHub은 권한이 없는 비공개 레포에 401 대신 "Repository not found"로 답한다. 실제 응답이 `auth_failed`로 분류되는지 한 번 확인한다.

```bash
D=~/naru-demo-repos/sync/common-lib
git -C "$D" remote get-url origin        # 원래 주소 기록 (토큰이 들어 있지 않은지 확인)
git -C "$D" remote set-url origin https://github.com/naru-no-such-owner-0000/common-lib.git
cd naru-exec && npm run sync -- --repos common-lib
#   기대: "status": "failed", "reason": "auth_failed"
#   (키체인에 GitHub 로그인이 없으면 "could not read Username" → 역시 auth_failed)
git -C "$D" remote set-url origin https://github.com/<소유자>/common-lib.git   # 원래 주소로 되돌림
npm run sync -- --repos common-lib       # 다시 정상(ok)인지 확인
```

- 틀린 계정 이름은 실제로 없는 이름을 쓴다. 남의 공개 레포 이름과 겹치면 성공해 버린다.
- 접속 불가도 보려면 주소를 `https://github.invalid/x/common-lib.git`로 바꿔 `network_unreachable`인지 확인한다.
- SSH 주소를 쓰면 키가 없거나 등록되지 않았을 때 "Permission denied (publickey)" → `auth_failed`.
