# 문제 해결 기록

> 설치나 운영 중 막혔던 문제와 해결 방법을 모은다. 토큰이나 실제 비밀값은 쓰지 않는다.
> 환경: Intel Mac (x86_64), macOS 15

나노클로 서비스 이름(launchd 라벨)은 설치마다 뒤에 붙는 값이 다르다. 아래 명령의 `<LABEL>`은 다음 명령으로 확인한 값으로 바꾼다.

```bash
ls ~/Library/LaunchAgents | grep nanoclaw     # 예: com.nanoclaw-v2-xxxxxxxx.plist → 라벨은 .plist를 뺀 이름
PLIST=~/Library/LaunchAgents/<LABEL>.plist
```

---

## 1. CLT가 macOS 15를 지원하지 않는다는 에러 (2026-11-12)

**증상**: 설치 중 Command Line Tools(CLT)가 현재 macOS 버전을 지원하지 않는다는 에러가 난다.

**원인**: 설치된 CLT가 오래된 버전이고, `softwareupdate` 목록에 새 CLT가 나오지 않는다.

**해결**: 표시 파일을 만들어 `softwareupdate` 목록에 CLT가 나오게 한 뒤 16.4를 설치한다.

```bash
touch /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
softwareupdate --list                      # "Command Line Tools for Xcode-16.4" 같은 Label 확인
softwareupdate --install "<위에서 확인한 Label>"
rm /tmp/.com.apple.dt.CommandLineTools.installondemand.in-progress
```

**확인**:

```bash
pkgutil --pkg-info=com.apple.pkg.CLTools_Executables | grep version   # 16.4.x
xcode-select -p                                                          # /Library/Developer/CommandLineTools
```

---

## 2. "Couldn't install the basics" — Node 22 소스 빌드 실패 (2026-11-12)

**증상**: 나노클로 설치 스크립트가 "Couldn't install the basics"로 멈춘다.

**원인**: Intel Mac은 Homebrew Tier 3라 Node 22가 미리 빌드된 패키지 없이 소스 빌드로 넘어가고, 빌드가 실패한다.

**해결**: nvm으로 미리 빌드된 Node 22를 설치한다. 다른 프로젝트에 영향이 없도록 `nvm alias default`는 바꾸지 않는다.

```bash
nvm install 22
nvm use 22          # 현재 셸에서만 22 사용
# nvm alias default 22 는 실행하지 않는다
```

**확인**:

```bash
nvm ls                       # v22.x 설치 확인
nvm alias default            # 기존 기본값 그대로인지 확인
~/.nvm/versions/node/v22.*/bin/node -v
```

---

## 3. 서비스 시작 실패 "spawnSync docker ENOENT" (2026-11-12)

**증상**: 터미널에서는 동작하는데 launchd 서비스로 띄우면 `spawnSync docker ENOENT`로 실패한다.

**원인**: launchd는 셸 설정(`.zshrc`)을 읽지 않는다. plist의 `EnvironmentVariables:PATH`에 docker가 있는 폴더(`~/.docker/bin`)가 없다.

**해결**: plist의 PATH에 docker 폴더를 추가하고 서비스를 내렸다 다시 올린다.

```bash
which docker                                                     # docker 폴더 확인 (예: ~/.docker/bin)
/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:PATH' "$PLIST"
/usr/libexec/PlistBuddy -c "Set :EnvironmentVariables:PATH <기존 PATH>:$HOME/.docker/bin" "$PLIST"
launchctl bootout gui/$(id -u)/<LABEL>
launchctl bootstrap gui/$(id -u) "$PLIST"
```

**주의**: `bash nanoclaw.sh`를 다시 실행하면 plist가 템플릿(`~/nanoclaw/launchd/com.nanoclaw.plist`)으로 다시 만들어질 수 있다. 재실행 후에는 PATH를 다시 확인한다.

**확인**:

```bash
/usr/libexec/PlistBuddy -c 'Print :EnvironmentVariables:PATH' "$PLIST" | tr ':' '\n' | grep docker
launchctl print gui/$(id -u)/<LABEL> | grep -E 'state|pid'      # state = running
tail -n 20 ~/nanoclaw/logs/nanoclaw.error.log                    # ENOENT가 더 없는지
```

---

## 4. Node 보안 패치 후 서비스가 옛 Node를 쓰거나 시작 실패

**증상**: `nvm install 22`로 보안 패치 버전을 설치했는데 서비스가 여전히 옛 버전으로 돌거나, 옛 버전을 지우면 서비스가 시작되지 않는다.

**원인**: plist에 Node 경로가 버전 폴더(`~/.nvm/versions/node/v22.x.y/bin`)째로 들어 있다. `ProgramArguments`의 첫 항목과 `EnvironmentVariables:PATH` 두 곳이다.

**해결**: 두 곳의 버전 폴더를 새 버전으로 바꾸고 서비스를 내렸다 다시 올린다.

```bash
grep -n 'versions/node/v22' "$PLIST"                             # 바꿀 위치 확인
/usr/libexec/PlistBuddy -c "Set :ProgramArguments:0 $HOME/.nvm/versions/node/<새 버전>/bin/node" "$PLIST"
/usr/libexec/PlistBuddy -c "Set :EnvironmentVariables:PATH <새 버전 폴더로 바꾼 PATH>" "$PLIST"
launchctl bootout gui/$(id -u)/<LABEL>
launchctl bootstrap gui/$(id -u) "$PLIST"
```

**확인**:

```bash
/usr/libexec/PlistBuddy -c 'Print :ProgramArguments:0' "$PLIST"  # 새 버전 경로
grep -n 'versions/node/v22' "$PLIST"                             # 두 줄 모두 새 버전인지
launchctl print gui/$(id -u)/<LABEL> | grep -E 'state|pid'
```

---

## 5. 잠자기 후 DM 미수신 (2026-11-12)

**증상**: Mac이 잠자기에서 깨어난 뒤 약 10분간 나루가 DM을 받지 못한다.

**원인**: 미확인. 11/12에 한 번 관찰했고, 11/15 재현 테스트(전원 연결, 약 20시간)에서는 재현되지 않았다 (아래 결과 참고). 다시 생기면 decisions 문서 10장에 새 미결 항목으로 추적한다. 11/13 코드 조사로 좁힌 후보는 두 가지다. @slack/socket-mode 2.0.7 기본값(ping 5초·30초, 자동 재연결)이라 끊김 감지 자체는 빨라야 한다.

1. 깨어난 직후 재연결 실패가 반복되며 대기 시간이 상한 없이 늘어난다.
2. 복구 불가 오류로 재연결을 포기한다 (`Unhandled rejection`).

11/12에는 재시작으로 복구해서 저절로 회복되는지는 확인하지 못했다. 아래 "재현 테스트"로 확인한다.

11/15 재현 테스트(전원 연결, 약 20시간 잠자기)에서는 증상이 재현되지 않았다. 끊김을 감지할 때마다 새 연결로 재연결했고, 깨어나고 85초 이내에 DM을 받았다. 후보 ①·② 모두 해당하지 않는다. 11/12 원인은 미확인으로 남긴다 (그때의 전원 상태 등 조건이 달랐을 가능성). 자세한 내용은 아래 "결과 (2026-11-15)".

**해결**: 서비스를 재시작한다.

```bash
launchctl kickstart -k gui/$(id -u)/<LABEL>
```

**확인**:

```bash
pmset -g log | grep -E '^[0-9-]+ [0-9:]+ [+-][0-9]{4} (Sleep|Wake|DarkWake) ' | tail -n 5              # 마지막 잠자기·깨어남 시각
launchctl print gui/$(id -u)/<LABEL> | grep -E 'state|pid'       # pid가 새로 바뀌었는지
tail -n 20 ~/nanoclaw/logs/nanoclaw.log                          # Slack 연결 로그
```

그 뒤 Slack에서 나루에게 DM을 보내 응답이 오는지 확인한다.

### 재현 테스트

저절로 회복되는지, 원인 후보 중 어느 쪽인지 확인한다. 결과 파일은 저장소 밖(`~/sleep-test-*.txt`)에 둔다.

1. 재우기 전에 터미널 두 개를 열고 `~/nanoclaw/logs`에서 로그에 읽은 시각을 붙여 기록한다.

   ```bash
   cd ~/nanoclaw/logs

   # 터미널 1: 에러 로그 전체
   tail -n 0 -F nanoclaw.error.log | while IFS= read -r l; do printf '%s %s\n' "$(date +%T)" "$l"; done | tee ~/sleep-test-error.txt

   # 터미널 2: 메인 로그에서 DM 수신·전달·컨테이너 깨우기만
   tail -n 0 -F nanoclaw.log | grep --line-buffered -F -e 'Inbound DM received' -e 'Message routed' -e 'Waking container' | while IFS= read -r l; do printf '%s %s\n' "$(date +%T)" "$l"; done | tee ~/sleep-test-main.txt
   ```

2. 잠자기 설정을 기록한 뒤 재운다. 5분 이상 재우고, 실제 상황에 가깝게 하려면 밤새 재운다.

   ```bash
   pmset -g | grep -E 'powernap|tcpkeepalive'
   pmset sleepnow
   ```

3. 깨어나면 휴대폰으로 2분마다 나루에게 DM을 보내고, 보낸 시각과 답이 온 시각을 적는다. 최대 15분간은 서비스를 재시작하지 않는다.

4. 끝나면 잠자기·깨어남 시각과 `Unhandled rejection` 횟수를 확인한다.

   ```bash
   pmset -g log | grep -E '^[0-9-]+ [0-9:]+ [+-][0-9]{4} (Sleep|Wake|DarkWake) ' | tail -n 10   # 실제 이벤트 줄만 (Kernel Client Acks 줄 제외)
   grep -c -F 'Unhandled rejection' ~/sleep-test-error.txt
   ```

**참고**: socket-mode 로그는 시각 없이 `nanoclaw.error.log`에 찍힌다. 그래서 1번에서 읽은 시각을 붙인다. 재연결 성공 로그는 따로 없으므로, 경고가 멈추고 `Inbound DM received`가 다시 나오는지로 판단한다. 끊김을 감지할 때마다 pong/ping 경고 한 쌍이 찍히고 SlackWebSocket 번호가 1씩 늘어난다. 이 경고만 있으면 정상 재연결이다.

#### 결과 (2026-11-15)

- 조건: 전원 연결(AC), TCPKeepAlive=active. 약 20시간 잠자기(01:02경 ~ 21:46:33 덮개 열기)
- 잠자기 중 약 18분 간격으로 Maintenance DarkWake(각 45초)
- 에러 로그 180줄은 모두 socket-mode의 `pong wasn't received(5000ms)`와 `ping wasn't received(30000ms)` 쌍이다. SlackWebSocket 번호가 12에서 102로 늘었다. 끊김을 감지할 때마다 새 연결로 재연결했다.
- `WebSocket error`·`closed before established` 0건, `Unhandled rejection` 0건
- 깨어난 뒤 첫 DM 수신 21:47:58(깨어나고 85초 이내). 이후 2분 간격으로 보낸 DM은 모두 수신·전달됐다.
- 판단: 11/12 증상(깨어난 뒤 약 10분 미수신)은 재현되지 않았다. 원인 후보 ①(재연결 대기 누적)·②(재연결 포기) 모두 해당 없음. 11/12 원인은 미확인으로 남긴다 (그때의 전원 상태 등 조건이 달랐을 가능성).

---

## 6. "Google Calendar API has not been used in project ..." (2026-11-12)

**증상**: n8n Google Calendar 노드에서 구글 로그인은 성공했는데 캘린더 목록 조회나 일정 조회가 이 오류로 실패한다.

**원인**: Google Cloud 프로젝트에서 Google Calendar API를 사용 설정하지 않았다. OAuth 로그인은 API 사용 설정과 별개라 로그인 단계에서는 오류가 나지 않는다.

**해결**: 오류 메시지의 링크(또는 API 및 서비스 → 라이브러리 → Google Calendar API)에서 상단 프로젝트가 맞는지 확인하고 사용(Enable)을 누른다. 반영까지 몇 분 걸릴 수 있다. n8n 자격 증명은 다시 만들 필요 없다.

**확인**: n8n Google Calendar 노드의 Calendar 목록에 "나루 데모"가 보이고, Execute step으로 일정이 조회된다.

---

## 7. OneCLI "Agent not found" (2026-11-13)

**증상**: `onecli agents grants attach-secret`로 비밀값을 에이전트에 붙이려 하면 "Agent not found"가 난다.

**원인**: `--id`에 나노클로 그룹 ID(`ag-...`)를 넣었다. `--id`는 `onecli agents list`가 보여주는 OneCLI 에이전트의 `id`다. 나노클로 그룹 ID는 같은 목록의 `identifier` 항목에 있다.

**해결**: `onecli agents list`에서 `identifier`가 나루 그룹 ID인 줄을 찾아, 그 줄의 `id`로 다시 실행한다.

- `onecli` 명령에는 OneCLI 에이전트 ID(`id`)를 쓴다.
- `ncl` 명령에는 나노클로 그룹 ID(`ag-...`)를 쓴다.

```bash
onecli agents list --fields id,identifier,name          # identifier = 나노클로 그룹 ID, id = OneCLI 에이전트 ID
onecli agents grants attach-secret --id <OneCLI 에이전트 id> --secret-id <비밀값 id> --dry-run   # 먼저 검증
onecli agents grants attach-secret --id <OneCLI 에이전트 id> --secret-id <비밀값 id>
```

**확인**:

```bash
onecli agents secrets --id <OneCLI 에이전트 id>         # 붙인 비밀값이 목록에 있는지 (값은 나오지 않음)
```

---

## 8. "Workflow is not active and cannot be executed" (2026-11-13)

**증상**: 나루가 MCP 도구(예: get_today_events)를 부르면 이 오류가 돌아온다. MCP 서버 워크플로(mcp_naru)는 활성화되어 있다.

**원인**: MCP 도구가 호출하는 하위 워크플로(tool-<도구 이름>)가 게시(Publish)되지 않았다. MCP 서버만 게시해서는 안 되고, 하위 워크플로도 게시해야 한다.

**해결**: n8n에서 하위 워크플로를 열고 저장한 뒤 Publish한다. 하위 워크플로를 고칠 때마다 다시 Publish한다.

**확인**:

- n8n 워크플로 목록에서 MCP 서버와 하위 워크플로가 모두 게시(활성) 상태인지 본다.
- 나루에게 다시 물어본 뒤 n8n **Executions**에서 하위 워크플로 실행이 성공(Succeeded)으로 남는지 본다.

---

## 9. 도구 입력이 inputSchema에 `input`(문자열 하나)으로만 보임 (2026-11-13)

**증상**: 나루가 보는 도구 정의에 원래 입력(예: `date`) 대신 `input` 하나만 있다. 나루가 입력 이름을 모르고 값을 엉뚱하게 넣는다.

**원인**: 도구 노드(Call n8n Workflow Tool)의 입력 칸에 `$fromAI(...)`를 넣었지만 적용되지 않았다. 칸이 Fixed 모드라 표현식이 글자 그대로 들어갔다.

**해결**: 해당 칸을 Expression 모드로 바꾸거나, 칸 옆의 "Let the model define this parameter" 버튼을 쓴다. 저장 후 MCP 서버 워크플로를 다시 Publish한다.

**확인**:

```bash
scripts/check-mcp-tools.sh        # 아래 요약에 "get_today_events: date"처럼 원래 입력 이름이 나오는지
```

---

## 10. 하위 워크플로 트리거 OUTPUT이 `{"data": ""}`처럼 빈 값 (2026-11-13)

**증상**: 하위 워크플로가 실행은 되는데, 트리거(When Executed by Another Workflow)의 OUTPUT에 값이 비어 있거나 다른 필드 이름으로 들어온다. 다음 노드에서 날짜 형식 오류가 난다.

**원인**: 둘 중 하나다.

- 트리거의 입력 필드 이름에 오타가 있어 도구 노드가 보내는 이름과 다르다.
- 필드 이름을 고친 뒤 하위 워크플로를 다시 Publish하지 않아, 게시된 버전이 옛 필드 이름을 쓴다.

**해결**:

1. 트리거의 필드 이름을 도구 입력 이름(예: `date`)과 똑같이 맞춘다.
2. 하위 워크플로를 저장하고 다시 Publish한다.
3. MCP 서버 워크플로의 도구 노드에서 Workflow Inputs를 Refresh해 새 필드가 보이게 하고, 저장 후 다시 Publish한다.

**확인**:

- n8n **Executions**에서 하위 워크플로의 최근 실행을 열고, 트리거 노드 OUTPUT에 `date` 값이 들어 있는지 본다.
- `scripts/check-mcp-tools.sh`로 도구 입력 이름이 트리거 필드 이름과 같은지 본다.

---

## 11. 값 앞에 공백이 붙어(`" 2026-11-13"`) 형식 오류 (2026-11-13)

**증상**: 날짜가 맞아 보이는데 "date는 YYYY-MM-DD 형식이어야 합니다." 오류가 난다. 트리거 OUTPUT을 보면 값 앞에 공백이 있다.

**원인**: Expression 칸에서는 `{{ }}` 바깥의 공백도 값에 포함된다. `= {{ ... }}`처럼 `=` 뒤나 `{{` 앞에 공백이 있으면 값 앞에 공백이 붙는다.

**해결**:

- Expression 칸에서 `{{ }}` 바깥 공백을 지운다.
- 입력 검증 쪽에서도 막는다: Validate Date 코드 노드에서 `trim()`한 뒤 형식을 검사한다 (tool-get_today_events에 반영됨).
- 저장 후 해당 워크플로를 다시 Publish한다.

**확인**:

- n8n **Executions**에서 트리거 노드 OUTPUT의 값 앞뒤에 공백이 없는지 본다.
- Validate Date 노드 OUTPUT의 `date`가 `YYYY-MM-DD` 형식인지 본다.

---

## 12. OneCLI 조회 출력에 비밀값이 섞일 수 있음 (2026-11-13)

**증상**: `onecli` 목록·조회 명령의 출력에 토큰 같은 비밀값이 섞여 나올 수 있다. 화면에 나오면 터미널 기록이나 Claude Code 대화에도 남는다.

**예방**:

- `onecli` 목록 명령은 항상 `--fields`로 비밀이 아닌 필드만 고른다.
- 출력을 파일로 저장해 우회하지 않는다.
- 토큰이 출력될 수 있는 명령(`agents regenerate-token` 등)은 `>/dev/null 2>&1`로 출력을 버리고 exit 코드만 확인한다.

```bash
onecli agents list --fields id,identifier,name
```

**해결 (노출이 의심될 때)**: `onecli agents regenerate-token`으로 재발급하고 나노클로 그룹을 재시작한다. 새 토큰은 컨테이너가 뜰 때 받아 간다.

```bash
onecli agents regenerate-token --id <OneCLI 에이전트 id> >/dev/null 2>&1; echo "exit: $?"   # 0이면 성공
ncl groups restart --id <나노클로 그룹 id>      # 그룹 ID는 ag-..., OneCLI 에이전트 id와 다르다 (7번 참고)
```

**확인**:

- 두 명령의 exit 코드가 0인지 본다.
- 재시작 뒤 Slack에서 나루에게 DM을 보내 응답이 오는지 본다 (컨테이너는 다음 메시지에 새로 뜬다).
- 재발급 후 Slack DM으로 도구 호출까지 정상 동작 확인(2026-11-13)

---

## 13. 날씨 API 호출이 시간 초과되고 웹 검색으로 대신 답함 (2026-11-14)

**증상**: "내일 날씨는 어때"에 답이 오기까지 3분이 걸린다. 나루 대화 기록상 순서는 이렇다.

1. Bash로 `curl https://api.open-meteo.com/...` 호출 → 120초 동안 응답이 없어 백그라운드로 넘어감
2. 같은 요청을 `--max-time 20`으로 다시 시도 → 20초 시간 초과(`exit=28`)
3. WebSearch로 찾은 기사로 답함

**원인**: 미확인. 확인한 사실은 아래와 같다 (시각은 UTC).

- 호스트에서 프록시 없이 같은 주소를 부르면 1.5초 안에 200 응답이 온다.
- OneCLI 게이트웨이 로그에는 03:32:15에 `CONNECT mode="mitm"`이 있다. 차단하지 않고 통과시켰다는 뜻이다. 그 뒤 바깥으로 요청을 넘긴 줄(`forward: MITM method=...`)은 없다. 나루가 연결을 끊은 03:34:20과 03:34:41에 `connection error ... serving MITM connection`만 남았다. 판단: **통과 후 대기**.
- 바로 전인 03:32:12~13에 게이트웨이의 api.anthropic.com 주소 조회가 `failed to lookup address information: Try again`으로 3번 실패했다. 게이트웨이의 일시적인 DNS 문제로 보이지만 확정하지 못했다.
- 25분 뒤 같은 경로(나루 컨테이너 → 게이트웨이 → open-meteo)로 다시 부르니 0.56초 만에 200이 왔다. 게이트웨이 네트워크에서 한 DNS 조회와 접속 시험도 정상이었다.
- 그 시각에 잠자기 기록은 없다.

**해결**: 다시 물어본다. 같은 일이 반복되면 아래 확인을 한다.

**확인**: 비밀값이 출력되지 않도록 한다 (12번 참고). 게이트웨이 로그는 해당 호스트 줄만 고르고 긴 값은 가린다.

```bash
# 1) 호스트에서 프록시 없이 호출
curl -s --noproxy '*' --max-time 10 -o /dev/null -w '%{http_code} %{time_total}s\n' \
  'https://api.open-meteo.com/v1/forecast?latitude=37.5665&longitude=126.978&daily=weather_code&timezone=Asia%2FSeoul'

# 2) 게이트웨이 로그 (시각은 UTC, 예: 2026-11-14T03:31:00Z)
docker logs --since <시작> --until <끝> onecli 2>&1 | grep -F 'api.open-meteo.com' \
  | sed -E 's/agent_id="[^"]*"/agent_id=<…>/; s/[A-Za-z0-9_+\/=-]{32,}/<long>/g' | cut -c1-250
docker logs --since <시작> --until <끝> onecli 2>&1 | grep -c 'Try again'    # 게이트웨이 DNS 실패 횟수
```

로그 읽는 법:

- `CONNECT`만 있고 `forward` 줄이 없다: 게이트웨이가 통과시킨 뒤 바깥 응답을 기다리다 끊겼다.
- `forward` 줄에 `status=`가 있다: 상대 서버가 응답했다.
- 해당 호스트 줄이 아예 없다: 요청이 게이트웨이를 거치지 않았다.

### 함께 확인한 외부 접속 상태 (2026-11-14)

- **경로**: 나루 컨테이너에는 `HTTPS_PROXY`·`HTTP_PROXY`가 설정되어 있고 `NO_PROXY`는 없다. 그래서 외부 HTTPS와 n8n MCP 요청(`http://host.docker.internal:5678/mcp/naru`) 모두 OneCLI 게이트웨이를 거친다. 게이트웨이 로그에서 n8n 요청에 토큰이 주입되는 것(`injection_count=1`)도 확인했다.
- **허용 목록**: 없다. 게이트웨이는 처음 보는 주소(api.open-meteo.com, www.wikipedia.org)도 통과시킨다.
  - 지금 쓰는 OneCLI(자체 호스팅)는 규칙 기능을 쓸 수 없다. `onecli org policy ...`는 "OneCLI Cloud or an Enterprise self-hosted release" 전용이라고 거부되고, `onecli rules list`는 `GONE`(폐지)으로 응답한다.
- **NANOCLAW_EGRESS_LOCKDOWN**: 실제로는 꺼져 있다. 나루 컨테이너가 기본 `bridge` 네트워크에 있고, `nanoclaw-egress` 네트워크가 없으며, 호스트 로그에 `Egress lockdown: gateway attached`가 없다. `.env`에 적힌 값 자체는 열지 않아서 확인하지 않았다.
- **프록시 우회**: 컨테이너에서 `curl --noproxy '*'`로 www.wikipedia.org에 직접 접속하면 200이 온다. 게이트웨이를 거치지 않는 요청도 나갈 수 있다는 뜻이다.
- example.com은 호스트에서도 응답이 없어 접속 시험 대상으로 쓰지 않는다.

---

## 14. 게이트웨이 DNS 일시 실패로 외부 요청 대기 (2026-11-14)

**증상**: 나루의 도구 호출(Bash의 curl 등 외부 요청)이 2분 넘게 응답이 없다. 결국 시간 초과(curl `exit=28`)가 나거나, 나루가 웹 검색 같은 다른 방법으로 돌아간다. 실제 사례는 13번.

**원인 (추정)**: OneCLI 게이트웨이 컨테이너의 주소 조회(DNS)가 잠시 실패한다. 게이트웨이는 요청을 받아 통과시켰지만 바깥으로 넘기지 못하고 기다린다. 13번 사례에서 DNS 실패와 대기가 같은 시각에 있었지만, 대기의 직접 원인인지는 확정하지 못했다.

**확인**: 비밀값이 출력되지 않도록 한다 (12번 참고). 시각은 UTC.

```bash
# 게이트웨이 DNS 실패 줄 (긴 값은 가린다)
docker logs --since <시작> --until <끝> onecli 2>&1 | grep -F 'failed to lookup address' \
  | sed -E 's/agent_id="[^"]*"/agent_id=<…>/; s/[A-Za-z0-9_+\/=-]{32,}/<long>/g' | cut -c1-250
```

- 이 줄이 있고, 같은 시각 대상 호스트에 `CONNECT`만 있고 `forward` 줄이 없으면 이 경우다 (로그 읽는 법은 13번).
- 호스트에서 프록시 없이 같은 주소가 정상인지도 본다 (13번 확인 1). 호스트도 안 되면 게이트웨이가 아니라 상대 서버나 네트워크 문제다.

**해결**: 잠시 뒤 다시 물어본다. 13번 사례는 저절로 회복됐다(25분 뒤 정상).

- 계속되면 Docker Desktop의 네트워크 상태를 확인하고, 나노클로 /debug의 "Repairing the gateway" 절차로 게이트웨이를 점검한다. 게이트웨이 컨테이너를 손으로 지우거나 다시 만들지 않는다.
- 게이트웨이는 Anthropic API 요청도 처리한다. 장애가 길어지면 나루 자체가 답하지 못하므로, 실패 알림은 나루를 거치지 않고 n8n이 Slack에 직접 보낸다 (계획 11/24).

---

## 15. `$fromAI` 표현식에서 `[invalid syntax]` (2026-11-14)

**증상**: 도구 노드(Call n8n Workflow Tool)의 입력 칸에 `$fromAI(...)`를 붙여넣으면 미리보기에 `[invalid syntax]`가 뜬다.

**원인**: 터미널(채팅)에 보이는 문구를 복사할 때 화면 폭에서 접힌 자리에 줄바꿈과 들여쓰기 공백이 같이 들어갔다. 작은따옴표 문자열 안에 줄바꿈이 있으면 JavaScript 문법 오류다.

**해결**:

- 칸을 비우고 한 줄짜리 표현식을 다시 붙여넣는다. 또는 칸 옆의 "Let the model define this parameter" 버튼을 쓰고 설명 칸에는 설명 문장만 넣는다.
- 이번에는 버튼으로 넣었다. 내보낸 JSON에는 `{{ /*n8n-auto-generated-fromAI-override*/ $fromAI('repos', `…`, 'string') }}`처럼 설명이 백틱 문자열로 저장된다.
- 저장 후 MCP 서버 워크플로를 다시 Publish한다.

**확인**:

- 입력 칸 미리보기에 `[invalid syntax]`가 없다.
- `scripts/check-mcp-tools.sh` 요약에 `sync_repos: repos`가 나온다 (9번 참고).
- 도구 설명(description)도 같은 방식으로 복사했다면 문장 중간에 줄바꿈·공백이 들어갔는지 본다. 동작에는 문제가 없지만 나루가 읽는 설명이 깨져 보인다.

---

## 16. 코드 노드의 워크플로 정적 데이터가 다음 실행에서 사라짐 (2026-11-17)

**증상**: watch-conflicts에서 이미 알린 겹침을 `$getWorkflowStaticData('global')`에 기억했는데, 같은 회의의 설명만 고쳐도 겹침이 다시 나온다 (게시된 상태, 캘린더 변경으로 실행).

**원인** (n8n 2.47.3 소스 확인):

- 폴링 트리거(Google Calendar Trigger)는 워크플로를 활성화할 때 만든 Workflow 객체를 메모리에 두고 계속 쓴다. 트리거 자신의 기록(`lastTimeChecked`)도 이 객체의 정적 데이터에 있다.
- 트리거가 일정을 찾으면 실행을 시작하기 전에 이 객체의 정적 데이터 **전체**를 DB에 저장한다 (`trigger-execution-context.factory.js`의 `__emit` → `saveStaticData(workflow)`).
- 코드 노드가 실행 중에 바꾼 정적 데이터는 실행이 끝날 때 DB에 저장되지만, 메모리의 트리거 객체에는 반영되지 않는다. 다음 폴링이 활성화 시점의 `global`(비어 있음)로 다시 덮어쓴다.
- 결국 코드 노드가 쓴 값은 다음 실행 전에 지워진다. 같은 트리거로 시작하는 워크플로에서는 정적 데이터를 실행 간 기억 장소로 쓸 수 없다.

**해결**: 실행 간에 기억할 값은 n8n **데이터 테이블**(Data table 노드)에 둔다. watch-conflicts는 `naru_conflicts` 테이블(열 `key`)을 쓴다: Not Notified Yet(If Row Does Not Exist)로 거르고 Remember Conflict(Insert)로 넣는다. 자세한 내용은 docs/conflict-watch.md.

**확인**:

- 같은 회의의 설명만 고친 실행이 Not Notified Yet에서 끝난다.
- Data tables의 `naru_conflicts`에 겹침마다 행이 하나씩만 생긴다.
- 다른 폴링·스케줄 트리거 워크플로에서도 코드 노드의 `$getWorkflowStaticData`로 실행 간 상태를 남기지 않는다.

---

## 17. HTTP Request가 연결 거부로 워크플로 전체가 실패 (2026-11-18)

**증상**: naru-exec를 끈 채 [나루] 일정과 겹치는 회의를 만들었더니 "나루에게 전달하지 못했어요" 대신 error-alert의 `🚨 n8n 워크플로 오류: watch-conflicts / 노드: Notify Naru / 오류: The service refused the connection - perhaps it is offline`가 왔다.

**원인**: HTTP Request 노드의 Options → Response → **Never Error**는 4xx·5xx 응답만 오류로 보지 않게 한다. 연결 거부·시간 초과처럼 응답이 아예 없으면 여전히 노드 오류가 되어 실행이 멈춘다. watch-conflicts의 Notify Naru(와 tool-move_event의 Get Event·Move Event)에 노드 설정 On Error가 빠져 있었다. tool-sync_repos·tool-create_event에는 들어 있다.

**해결**: 노드 열기 → **Settings** 탭 → **On Error: Continue** (JSON의 `"onError": "continueRegularOutput"`) → 저장 → Publish. 연결 실패가 `statusCode` 없는 출력으로 다음 노드에 넘어가고, 다음 노드가 이것을 연결 실패로 처리한다.

- 새로 만드는 HTTP Request 노드는 Never Error와 On Error: Continue를 같이 켠다. `scripts/*.test.ts`의 워크플로 모양 시험이 이 값을 확인한다.
- 이번 일로 error-alert(워크플로 오류 → Slack 직접 알림)가 동작하는 것은 확인됐다.

## 18. egress lockdown을 켜면 n8n 도구가 모두 실패, 끈 뒤에도 계속 실패 (2026-11-19)

**증상**: `NANOCLAW_EGRESS_LOCKDOWN=true` 후 나루가 "n8n 연결이 끊겼어요(ECONNRESET)". 나루 컨테이너에서 `curl http://host.docker.internal:5678/healthz` → `52 Empty reply from server`. 게이트웨이 로그에는 `host=host.docker.internal:5678 … forwarding to http://host.docker.internal:5678/healthz` 다음에 `error sending request`. **false로 되돌리고 서비스·그룹을 재시작해도 그대로.**

**원인**: lockdown은 게이트웨이(onecli)를 `nanoclaw-egress` 네트워크에 **`host.docker.internal` 별칭으로** 붙인다. 그러면 onecli 안에서도 `host.docker.internal`이 자기 자신(egress IP, 이번에는 172.20.0.2)으로 찾아져, n8n으로 가야 할 요청을 자기 자신의 5678로 보낸다. 나노클로는 lockdown을 꺼도 새 컨테이너를 egress에 넣지 않을 뿐, **붙여 둔 게이트웨이를 떼지 않는다** (upstream `src/egress-lockdown.ts`에 disconnect 없음). 그래서 끈 뒤에도 같은 증상이 남는다.

**확인**
```bash
docker exec onecli sh -c 'getent hosts host.docker.internal 2>/dev/null || grep host.docker.internal /etc/hosts'
# 172.20.x.x(egress) → 고장 / 192.168.65.254(Docker Desktop 호스트) → 정상
docker ps --format '{{.Names}}\t{{.Networks}}' | grep onecli    # nanoclaw-egress가 있으면 아직 붙어 있음
```

**해결** (lockdown false 후)
```bash
docker network disconnect nanoclaw-egress onecli
docker network rm nanoclaw-egress          # 다시 켜면 나노클로가 새로 만든다
~/nanoclaw/bin/ncl groups restart --id ag-e2079e96-05e3-4a53-86af-6eafe9138622   # 끊긴 MCP 연결을 든 세션 버리기
```
나루가 앞선 실패를 기억하고 도구를 부르지 않으면 "다시 n8n 도구로 조회해줘"라고 한 번 더 요청한다.

- lockdown과 n8n 연결을 같이 쓰려면 n8n 주소를 `host.docker.internal`이 아닌 이름으로 바꿔야 한다 (decisions 9장 로드맵, 배포 단계).
- 같이 본 것 (확인 필요): 게이트웨이 로그에서 `/healthz` 요청에도 `injection_count=1`이 찍혔다. n8n MCP 토큰이 `/mcp/naru`만이 아니라 `host.docker.internal:5678` 전체에 주입되고 있을 수 있다. OneCLI 콘솔에서 그 비밀값의 경로 패턴을 확인한다.

## 19. "The credential "Google Calendar account" needs to be reconnected" 오류 알림이 1분마다 옴 (2026-11-19)

**증상**: error-alert DM이 1분마다 온다 (watch-conflicts, meeting-reminders의 Get Upcoming Events). n8n 자격 증명 화면은 그대로 "Account connected"로 보인다.

**원인**: OAuth 동의 화면이 **테스트 모드**인 프로젝트의 refresh token은 동의 후 7일이 지나면 만료된다. 11/12 연결 → 11/19 만료. "Account connected"는 n8n이 예전 토큰을 들고 있다는 뜻일 뿐이다. naru_conflicts 데이터 테이블 행 삭제와는 관계없다.

**해결**
1. n8n → Credentials → Google Calendar account → **Switch account**(안 되면 Disconnect → Sign in with Google) → 같은 개인 계정 → "확인되지 않은 앱"이면 고급 → 이동 → 권한 모두 허용 → Save. 자격 증명은 지우지 않는다 (워크플로 7개가 이것을 쓴다).
2. 1~2분 뒤 오류 알림이 멈추는지, DM "오늘 일정 알려줘"가 되는지 확인.

**재발 방지 (11/19 결정)**: 테스트 모드를 유지한다. 다시 로그인한 날로부터 7일 뒤 다시 만료되므로, 시연·촬영 직전에 1번을 미리 한다 (plan 시연 전 체크리스트).
- 프로덕션 게시(Google Auth Platform → 대상 → 앱 게시)는 브랜딩 페이지에 홈페이지·개인정보처리방침 링크가 없으면 버튼이 막힌다 ("앱을 게시하려면 브랜딩 페이지에서 구성을 완료해야 합니다", 빈 칸에 "잘못된 도메인" 표시). 링크용 공개 페이지가 필요해 보류했다.
- 앱 로고는 올리지 않는다. 외부·프로덕션 앱은 로고를 올리면 검증 대상이 된다.

## 20. seed-meetings `Insert Seed Event`가 `Forbidden - perhaps check your credentials? [item 54]`로 멈춤 (2026-11-20)

**증상**: 시드 회의 57개를 넣다가 55번째(item 54)에서 403으로 멈춘다. 앞의 54개는 캘린더에 들어가 있다. `Find Seeded`(조회)는 성공했다.

**원인**: 자격 증명 문제가 아니다 (그렇다면 첫 아이템부터 실패한다). 구글 캘린더는 짧은 시간에 일정을 많이 만들면 403(`rateLimitExceeded`·`quotaExceeded`, "Calendar usage limits exceeded")으로 막는다. 처음 워크플로는 1초에 5개씩 넣었다. n8n은 403 본문 대신 "check your credentials"라고만 보여 준다 (노드 오류의 상세에서 `reason`을 볼 수 있다).

**해결 (11/20 seed-meetings 수정)**
1. `n8n/workflows/seed-meetings.json`을 다시 가져온다 (캔버스를 비운 뒤 Import from File, 노드 4개 자격 증명 다시 지정, 저장만).
   - `Make Operations`: 다 지우고 다시 넣지 않고 차이만 고친다. 이미 있는 시드는 두고 없는 것만 넣는다.
   - `Insert Seed Event`: 하나씩 0.7초 간격, Retry On Fail(3번, 5초).
2. 몇 분 기다린 뒤 Execute → `Make Operations` summary `kept 54, inserts 3`.
3. 한 번 더 Execute → `Make Operations`에서 출력 없이 끝나면 다 들어간 것.

**참고**: `clear` 모드는 시드를 한꺼번에 지운다. 지우기도 같은 제한에 걸리면(Delete Seed Event 403) 몇 분 뒤 다시 실행하면 남은 것만 지운다.

## 21. 나노클로에 로컬 커밋을 한 뒤 DM에 대답이 없음 — "update did not go through the supported path" (2026-11-24)

**증상**: `~/nanoclaw`에 커밋(R3-2 `setup: apply add-slack`·`naru: …` 패치)하고 재시작했더니 DM에 대답이 없다. `launchctl list | grep nanoclaw` 가운데 숫자가 `1`, `nanoclaw.error.log`에 `ERROR Upgrade tripwire: install not on the sanctioned path`와 `NanoClaw stopped: update did not go through the supported path`, 이어서 `Circuit breaker: delaying startup due to repeated crashes`(10초 → 30초 → 120초 → 300초 → 900초).

**원인**: 나노클로는 정식 경로(`/setup`, `/update-nanoclaw`, `/migrate-nanoclaw`)로 마지막 설치한 커밋·tree를 `data/upgrade-state.json`에 적어 두고, 시작할 때 지금 코드와 비교한다. 로컬 커밋은 commit·tree가 바뀌므로 시작을 거부한다 (upstream `docs/upgrade-recovery.md`). 죽을 때마다 `data/circuit-breaker.json`의 시도 횟수가 늘어 시작이 점점 늦어진다.

**해결** (upstream 문서 "If you committed a local customization"): 커밋 내용이 의도한 것뿐인지 확인 → 빌드·시험 → 지금 커밋을 정상으로 기록 → 크래시 방지 기록 지우고 재시작.

```bash
cd ~/nanoclaw
git status --short                                   # 아무것도 없어야 함 (기록은 마지막 커밋 기준)
git show --stat --format='%h %s' HEAD                # 의도한 파일만
pnpm run build
pnpm exec tsx scripts/upgrade-state.ts set
pnpm exec tsx scripts/upgrade-state.ts get           # commit = git rev-parse HEAD
rm -f data/circuit-breaker.json                       # 없으면 초기 상태 (안 지우면 다음 시작이 최대 15분 미뤄짐)
launchctl kickstart -k gui/$(id -u)/$(launchctl list | awk '/com\.nanoclaw/{print $3; exit}')
```

- 로그의 "CODING AGENT: … 자동으로 지워라"는 **정식 업그레이드를 막 끝낸 경우**용이다. 로컬 커밋은 위처럼 확인한 뒤에 기록한다
- `upgrade-state.ts set`은 "이 설치는 지금 코드로 정상"이라는 선언이다. 커밋할 때마다(패치를 다시 넣거나 빼거나 되돌릴 때도) 다시 해야 한다
- `git pull`로 upstream을 받은 경우에는 기록만 하지 말고 `/update-nanoclaw`를 쓴다 (마이그레이션·의존성·이미지 작업이 빠질 수 있음)

## 22. 회사 유선망에서 Gemini 나루의 첫 질문이 "문제가 생겨 대답하지 못했어요" (2026-12-02, 원인 확정 전)

**증상** (동료 맥, 공용 봇만·Gemini, 회사 유선망): 나루를 다시 시작한 뒤 **첫 질문**에 1분쯤 답이 없다가 일반 실패 안내가 온다. 같은 질문을 다시 보내면 바로 답이 오고, 그 뒤 일정 질문도 정상이다. 실패할 때마다 실행기를 새로 띄우므로 연달아 실패하면 계속 "첫 질문" 상태가 되어 실패가 이어진다. Wi-Fi에서는 생기지 않는다. 내 회사 맥(같은 Gemini 구성)은 유선에서 겪지 않았다.

**로그에서 본 것**
- 에이전트 컨테이너(`docker ps --filter name=ncl-`, 이름은 `nanoclaw-v2-…`가 아니라 `ncl-…-sess-…`): `Query error: Error: OpenCode event stream silent for 60000ms; server dropped`, 이어서 `OpenCode event stream died; dropping shared runtime so the next turn respawns it`. 이 문구는 실패 안내 분류(korean-failure-notice)에 없어서 일반 문구가 나간다
- OpenCode 실행기 로그(`docker exec <ncl 컨테이너> tail -n 80 /opencode-xdg/opencode/log/opencode.log`): 매번 `stream providerID=google … agent=build`(본 질문 요청) 뒤로 기록이 끊긴다. `Failed to fetch models.dev … 502 GET https://models.opencode.ai/api.json`도 있지만 두 맥 모두 유선에서 502라 원인이 아니다 (실패해도 계속 진행)
- 게이트웨이(onecli) 로그에 오류 줄 없음. 실행기가 새로 뜰 때 `registry.npmjs.org`(32번)·`models.opencode.ai`(15번)에 나감
- `scripts/diag-gemini-stream.sh`(나루 컨테이너 안에서 게이트웨이를 거쳐 Gemini 스트림을 받아 줄마다 도착 시각을 찍음): 동료 맥·내 맥 모두 유선에서 첫 바이트 3~4초, 스트림 정상 → "회사망이 스트림을 붙잡음"은 아님. 큰 요청(약 120KB) 시험은 증상이 사라진 뒤라 돌리지 않음
- `/clear`는 Slack이 `/` 명령으로 가로채므로 **앞에 공백 하나**(` /clear`)를 넣어 보낸다. 이번에는 `/clear` 뒤에도 실패해서 대화 기록 문제는 아니었다

**짐작**: 새로 뜬 OpenCode 실행기가 바깥 준비(npm·모델 목록)를 회사 유선망 검사 장비를 거쳐 하느라 느려지고, 첫 질문이 60초 무응답 제한(`OPENCODE_STREAM_SILENCE_MS`, 기본 60000)에 걸린다. 준비가 끝난 뒤에는 정상.

**지금 대응**: 한 번 더 물어본다 (또는 Wi-Fi). 다시 생기면 실패 직후 `bash scripts/diag-gemini-stream.sh`와 위 컨테이너·실행기 로그를 본다.

**결선 진출 시 할 일** (12/2 결정): (1) 실패 안내 분류에 `event stream silent|server dropped` → "처음 준비하느라 응답이 끊겼어요. 한 번 더 물어봐 주세요" (2) 첫 질문 대기 시간(`OPENCODE_STREAM_SILENCE_MS`)을 늘릴 수 있는지 확인

**12/11 반영** — 덧패치 `scripts/naru/nanoclaw-patches/korean-failure-notice-stall.patch` (러너만, 재빌드 없이 그룹 재시작):
- (1) 새 원인 `stall`: `event stream silent`·`server dropped`·`event stream died`·`SSE stream ended unexpectedly` → "⚠️ 응답이 한참 오지 않아 끊겼어요. 나루가 처음 준비하는 중일 수 있어요. 같은 질문을 한 번 더 보내 주세요. (원인: 응답 지연)"
- (2) 확인 결과: `OPENCODE_STREAM_SILENCE_MS`는 러너(컨테이너)가 읽지만 **나노클로 호스트가 컨테이너로 넘기는 목록(`src/providers/opencode.ts` PASSTHROUGH_KEYS)에 없어 `~/nanoclaw/.env`에 넣어도 효과가 없다**. 호스트를 고치면 빌드가 필요하므로, 러너의 기본값을 60초 → **180초**로 바꿨다(OpenCode·Gemini에만 해당, Claude는 그대로). 실행기는 10초마다 하트비트를 보내므로 정상일 때는 영향이 없고, 진짜 죽은 실행기를 알아채는 데 3분이 걸리게 된다
- 짐작(새 실행기의 바깥 준비가 느림)에 근거한 조치라 회사 유선망 첫 질문에서 실제로 사라지는지는 확인 전

## 23. 공용 봇이 며칠 동안 "PC가 꺼져 있거나 연결이 끊겨 있어요" → 맥이 잠들어 있었음 (2026-12-09)

**증상**: 12/4(금) 10시쯤부터 회사 맥 공용 봇 DM에 중계의 "PC 꺼짐" 안내. 12/7(월) 아침 잠금 해제하자 앱·메뉴 막대·시스템 서비스가 전부 다시 켜지고, 손대지 않아도 나루가 살아나 09:30에 브리핑이 옴.

**확인한 것** (재부팅·로그아웃 아님)
- `sysctl -n kern.boottime` → 11/10 (재부팅 없음), `ps -o lstart= -p <loginwindow PID>` → 12/3 23:01 (로그인 세션 그대로)
- `LC_ALL=C ps -axo lstart=,comm= | grep 'Dec  7' | sort -k4` → 12/7 09:28:22 한 초에 크롬·Slack·ControlCenter·WindowManager·tccd 등이 함께 시작 (깨어나며 사용자 백그라운드가 다시 올라옴)
- `~/nanoclaw/logs/nanoclaw.log`: 금 08:58 다음 줄이 월 09:28:21 `Killing container … reason="absolute-ceiling"` — 나노클로는 죽지 않고 **멈춰** 있다가 깨어나 수명이 지난 대화 컨테이너를 정리함
- `pmset -g log`: 금 10:00~ `MaintenanceWake`(15분마다)·10:06 `Holding in darkwake` → 그때 이미 잠듦. loginwindow 10:01:40 `no displays`
- 잠들기 시작 줄(`Entering Sleep … due to …`)은 로그에서 지워져 **덮개 닫기인지 배터리인지는 모름**

**원인**: 맥이 금 10시쯤 잠들어 월 09:28 깨어날 때까지 나노클로·naru-exec가 멈춤. 전원 연결 시 `sleep 0`은 원래 설정돼 있었으므로(`pmset -g`) 덮개를 닫았거나 전원이 빠진 경우로 본다

**대응**
- 나루를 돌리는 맥은 **덮개를 열고 전원을 꽂아 둔다** (화면은 꺼져도 됨). 덮개를 닫아야 하면 외부 모니터 + 전원 연결(클램셸)
- `sudo pmset -c sleep 0` (전원 연결 중에만, 배터리 경고 문구는 무시) — 회사 관리 정책이 덮어쓰지 않는지 `pmset -g`로 확인
- 다음에 또 생기면 바로 `pmset -g log | grep -iE 'Entering Sleep|Clamshell|Using (AC|Batt)' | tail -n 5`로 이유를 본다
- 깨어나면 나루는 스스로 이어서 동작한다(놓친 아침 브리핑도 깨어난 뒤 바로 나감)
- (12/10) 브리핑 전에 깨우기: `node scripts/naru.ts wake install` — doctor에 "잠자기 설정"·"깨우기 예약"·"Docker 자동 시작" 줄 추가 (docs/maintenance.md "깨우기 예약")
