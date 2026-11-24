#!/usr/bin/env bash
# naru-relay-switch — 중계가 붙을 Slack 워크스페이스(공용 앱) 바꾸기 (VM, root). docs/relay.md R3-7
#
#   sudo naru-relay-switch status            지금 쓰는 것·보관된 목록
#   sudo naru-relay-switch init <이름>        지금 relay.env 의 토큰·연결 기록을 <이름> 묶음으로 옮김 (처음 한 번)
#   sudo naru-relay-switch add <이름>         새 묶음(빈 토큰 파일) → sudoedit 로 토큰 2개 넣기
#   sudo naru-relay-switch use <이름>         중계 멈춤 → <이름>으로 → 시작 → Slack 에 붙었는지 확인 (실패하면 원래 것으로 되돌림)
#
# 묶음 = /etc/naru-relay/workspaces/<이름>.env (root 600: SLACK_BOT_TOKEN·SLACK_APP_TOKEN·SLACK_TEAM_ID·RELAY_DATA_DIR)
#      + /var/lib/naru-relay/workspaces/<이름>/ (연결 기록 users.json, naru-relay 700)
# 지금 쓰는 것 = /etc/naru-relay/active.env → 묶음 파일 (systemd 가 relay.env 다음에 읽어 덮어씀)
# 중계는 한 번에 하나만 붙는다. 꺼진 쪽 PC 는 돌아왔을 때 나노클로 재시작이 한 번 필요하다 (invalid_auth 뒤 다시 시도 안 함).
# 비밀값을 출력하지 않는다 (있는지·모양만 본다).
set -euo pipefail

# 시험(relay/test/switch.test.ts)에서만 바꾸는 경로들
ETC=${NARU_RELAY_ETC:-/etc/naru-relay}
DATA=${NARU_RELAY_DATA:-/var/lib/naru-relay}
NODE=${NARU_RELAY_NODE:-/usr/local/bin/node}
HEALTHZ=${NARU_RELAY_HEALTHZ:-http://127.0.0.1:8791/healthz}
WS_ETC=$ETC/workspaces
ACTIVE=$ETC/active.env
BASE_ENV=$ETC/relay.env
WS_DATA=$DATA/workspaces
SVC=naru-relay

die() { printf '❌ %s\n' "$*" >&2; exit 1; }
say() { printf '%s\n' "$*"; }

[ "$(id -u)" = 0 ] || [ -n "${NARU_RELAY_TEST:-}" ] || die "root로: sudo naru-relay-switch …"
name_ok() { [[ "${1:-}" =~ ^[a-z0-9][a-z0-9-]{0,30}$ ]] || die "이름은 소문자·숫자·- 31자까지 (예: naru-dev, corp)"; }
current() { [ -L "$ACTIVE" ] && basename "$(readlink "$ACTIVE")" .env || true; }

# 토큰 모양 검사 (값은 출력하지 않음)
tokens_ok() { # 파일
  grep -qE '^SLACK_BOT_TOKEN=xoxb-[A-Za-z0-9-]+$' "$1" && grep -qE '^SLACK_APP_TOKEN=xapp-[A-Za-z0-9-]+$' "$1"
}

ws_dirs() { # 이름
  install -d -m 700 -o root -g root "$WS_ETC"
  install -d -m 755 -o root -g root "$WS_DATA"
  install -d -m 700 -o naru-relay -g naru-relay "$WS_DATA/$1"
}

paired() { # 데이터 폴더 → 연결된 사람 수
  local f="$1/users.json"
  [ -f "$f" ] || { echo 0; return; }
  "$NODE" -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Object.keys(j.users||{}).length)' "$f" 2>/dev/null || echo '?'
}

cmd_status() {
  local cur; cur=$(current)
  if [ -z "$cur" ]; then
    say "지금: 묶음 없음 (relay.env 의 토큰을 그대로 씀) — 처음이면: sudo naru-relay-switch init <이름>"
  else
    say "지금: $cur"
  fi
  say "보관된 묶음:"
  shopt -s nullglob
  local any=0
  for f in "$WS_ETC"/*.env; do
    any=1
    local n; n=$(basename "$f" .env)
    local mark=" "; [ "$n" = "$cur" ] && mark="*"
    local tok="토큰 있음"; tokens_ok "$f" || tok="토큰 비었거나 모양이 이상함"
    say "  $mark $n  ($tok, 연결된 PC $(paired "$WS_DATA/$n"))"
  done
  [ "$any" = 1 ] || say "  (없음)"
  local last; last=$(journalctl -u "$SVC" -o cat --no-pager 2>/dev/null | grep '"kind":"start"' | tail -1 || true)
  [ -n "$last" ] && say "마지막 시작 로그: $last"
  say "중계: $(systemctl is-active "$SVC")"
}

cmd_init() { # 지금 relay.env 의 토큰 → 묶음
  local n="$1"; name_ok "$n"
  [ -z "$(current)" ] || die "이미 묶음을 씁니다 ($(current)) — status 로 확인"
  [ -f "$BASE_ENV" ] || die "$BASE_ENV 없음"
  tokens_ok "$BASE_ENV" || die "$BASE_ENV 에 토큰이 없거나 모양이 이상함 — 새로 시작이면 add/use 를 쓰기"
  [ ! -e "$WS_ETC/$n.env" ] || die "$WS_ETC/$n.env 가 이미 있음"
  ws_dirs "$n"
  local f="$WS_ETC/$n.env"
  ( umask 077
    { echo "# 공용 앱 묶음 $n (root 600) — naru-relay-switch"
      grep -E '^(SLACK_BOT_TOKEN|SLACK_APP_TOKEN|SLACK_TEAM_ID)=' "$BASE_ENV"
      echo "RELAY_DATA_DIR=$WS_DATA/$n"; } > "$f" )
  chmod 600 "$f"
  systemctl stop "$SVC"
  [ -f "$DATA/users.json" ] && mv "$DATA/users.json" "$WS_DATA/$n/users.json"
  [ -f "$WS_DATA/$n/users.json" ] && chown naru-relay:naru-relay "$WS_DATA/$n/users.json" && chmod 600 "$WS_DATA/$n/users.json"
  # relay.env 에는 공통 값만 남김 (토큰·데이터 폴더는 묶음으로)
  sed -i -E '/^(SLACK_BOT_TOKEN|SLACK_APP_TOKEN|SLACK_TEAM_ID|RELAY_DATA_DIR)=/d' "$BASE_ENV"
  ln -sfn "workspaces/$n.env" "$ACTIVE"
  start_and_check "$n" || die "옮긴 뒤 중계가 Slack 에 못 붙음 — journalctl -u $SVC -n 30"
  say "✅ 지금 설정을 묶음 '$n' 으로 옮겼습니다 (연결된 PC $(paired "$WS_DATA/$n"), 다시 연결할 필요 없음)"
}

cmd_add() {
  local n="$1"; name_ok "$n"
  [ ! -e "$WS_ETC/$n.env" ] || die "$WS_ETC/$n.env 가 이미 있음 (토큰 고치기: sudoedit $WS_ETC/$n.env)"
  ws_dirs "$n"
  ( umask 077
    printf '# 공용 앱 묶음 %s (root 600) — 값은 Slack 앱 화면에서 복사해 붙인다. 따옴표 없이.\nSLACK_BOT_TOKEN=\nSLACK_APP_TOKEN=\nSLACK_TEAM_ID=\nRELAY_DATA_DIR=%s\n' "$n" "$WS_DATA/$n" > "$WS_ETC/$n.env" )
  chmod 600 "$WS_ETC/$n.env"
  say "✅ 묶음 '$n' 을 만들었습니다. 토큰 2개 넣기:  sudoedit $WS_ETC/$n.env"
  say "   그다음:  sudo naru-relay-switch use $n"
}

start_and_check() { # 이름 → 0: Slack 에 붙음
  local since; since=$(date '+%Y-%m-%d %H:%M:%S')
  systemctl start "$SVC"
  for _ in $(seq 1 "${NARU_RELAY_WAIT:-20}"); do
    sleep "${NARU_RELAY_SLEEP:-1}"
    if curl -fsS "$HEALTHZ" 2>/dev/null | grep -q '"slack":true'; then
      local line; line=$(journalctl -u "$SVC" -o cat --no-pager --since "$since" 2>/dev/null | grep '"kind":"start"' | tail -1 || true)
      say "   중계 시작: ${line:-(start 로그 없음)}"
      return 0
    fi
    systemctl is-active --quiet "$SVC" || break
  done
  return 1
}

cmd_use() {
  local n="$1"; name_ok "$n"
  local f="$WS_ETC/$n.env"
  [ -f "$f" ] || die "묶음 '$n' 없음 — sudo naru-relay-switch add $n"
  tokens_ok "$f" || die "$f 의 토큰이 비었거나 모양이 이상함 (xoxb-…, xapp-…) — sudoedit $f"
  local prev; prev=$(current)
  [ -n "$prev" ] || die "아직 묶음을 안 씁니다 — 먼저 sudo naru-relay-switch init <지금 워크스페이스 이름>"
  if [ "$prev" = "$n" ]; then say "이미 '$n' 입니다"; return 0; fi
  ws_dirs "$n"
  say "'$prev' → '$n' 으로 바꿉니다 (중계 잠깐 멈춤)"
  systemctl stop "$SVC"
  ln -sfn "workspaces/$n.env" "$ACTIVE"
  if start_and_check "$n"; then
    say "✅ 지금 '$n' (연결된 PC $(paired "$WS_DATA/$n"))."
    say "   '$prev' 에 연결된 PC 들은 지금 공용 봇이 멈춘 상태 — 나중에 '$prev' 로 돌아오면 그 PC 에서 나노클로 재시작 한 번"
    return 0
  fi
  say "❌ '$n' 으로 Slack 에 못 붙었습니다 (토큰·앱 설치·Socket Mode 확인: journalctl -u $SVC -n 30) → '$prev' 로 되돌립니다"
  systemctl stop "$SVC" || true
  ln -sfn "workspaces/$prev.env" "$ACTIVE"
  start_and_check "$prev" && say "↩︎ '$prev' 로 되돌림" || say "❌ 되돌리기도 실패 — journalctl -u $SVC -n 30"
  exit 1
}

case "${1:-status}" in
  status) cmd_status ;;
  init) cmd_init "${2:-}" ;;
  add) cmd_add "${2:-}" ;;
  use) cmd_use "${2:-}" ;;
  *) die "사용법: naru-relay-switch status | init <이름> | add <이름> | use <이름>" ;;
esac
