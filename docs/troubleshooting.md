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

**원인**: 미확인. Slack 연결(Socket Mode)이 잠자기 중 끊긴 뒤 바로 재연결되지 않는 것으로 보인다. (decisions 문서 10장 미결 사항에서 추적)

**해결**: 서비스를 재시작한다.

```bash
launchctl kickstart -k gui/$(id -u)/<LABEL>
```

**확인**:

```bash
pmset -g log | grep -E ' (Sleep|Wake) ' | tail -n 5              # 마지막 잠자기·깨어남 시각
launchctl print gui/$(id -u)/<LABEL> | grep -E 'state|pid'       # pid가 새로 바뀌었는지
tail -n 20 ~/nanoclaw/logs/nanoclaw.log                          # Slack 연결 로그
```

그 뒤 Slack에서 나루에게 DM을 보내 응답이 오는지 확인한다.

---

## 6. "Google Calendar API has not been used in project ..." (2026-11-12)

**증상**: n8n Google Calendar 노드에서 구글 로그인은 성공했는데 캘린더 목록 조회나 일정 조회가 이 오류로 실패한다.

**원인**: Google Cloud 프로젝트에서 Google Calendar API를 사용 설정하지 않았다. OAuth 로그인은 API 사용 설정과 별개라 로그인 단계에서는 오류가 나지 않는다.

**해결**: 오류 메시지의 링크(또는 API 및 서비스 → 라이브러리 → Google Calendar API)에서 상단 프로젝트가 맞는지 확인하고 사용(Enable)을 누른다. 반영까지 몇 분 걸릴 수 있다. n8n 자격 증명은 다시 만들 필요 없다.

**확인**: n8n Google Calendar 노드의 Calendar 목록에 "나루 데모"가 보이고, Execute step으로 일정이 조회된다.
