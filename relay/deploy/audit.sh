#!/usr/bin/env bash
# naru-relay VM 보안 점검 (읽기만, root). docs/relay.md R3-6
#
#   맥에서:  gcloud compute ssh naru-relay --command='sudo bash -s' < relay/deploy/audit.sh
#   VM에서:  sudo bash /opt/naru-relay/deploy/audit.sh
#
# 비밀값을 출력하지 않는다: 토큰은 "있는지·몇 개인지"만 센다. 아무것도 바꾸지 않는다.
set -uo pipefail

FAIL=0; WARN=0
ok()   { printf '✅ %-24s %s\n' "$1" "$2"; }
bad()  { printf '❌ %-24s %s\n' "$1" "$2"; FAIL=$((FAIL+1)); }
warn() { printf '⚠️  %-24s %s\n' "$1" "$2"; WARN=$((WARN+1)); }
info() { printf 'ℹ️  %-24s %s\n' "$1" "$2"; }

# bash -s 로 받을 때 스크립트 전체를 먼저 읽도록 함수 하나로 감싼다
main() {
[ "$(id -u)" = 0 ] || { echo "root로: sudo bash -s < audit.sh"; return 2; }
APP=/opt/naru-relay; DATA=/var/lib/naru-relay; ENVF=/etc/naru-relay/relay.env
NODE=/usr/local/bin/node

echo "== 서비스"
id naru-relay >/dev/null 2>&1 || { bad "사용자 naru-relay" "없음 (install.sh 다시)"; }
for s in naru-relay caddy; do
  if systemctl is-active --quiet "$s"; then ok "$s" "실행 중 ($(systemctl is-enabled "$s" 2>/dev/null))"; else bad "$s" "실행 중 아님"; fi
done
u=$(systemctl show -p User --value naru-relay)
pid=$(systemctl show -p MainPID --value naru-relay)
pu=$(ps -o user= -p "$pid" 2>/dev/null | tr -d ' ')
if [ "$u" = naru-relay ] && [ "$pu" = naru-relay ]; then ok "중계 실행 사용자" "naru-relay (root 아님)"; else bad "중계 실행 사용자" "설정 ${u:-?}, 실제 ${pu:-?}"; fi
score=$(systemd-analyze security naru-relay --no-pager 2>/dev/null | tail -1 | sed 's/^→ //')
[ -n "$score" ] && info "systemd 보호 점수" "$score (낮을수록 좋음, 참고)"

echo; echo "== 열린 포트"
pub=""; loc8791=0; admin=0
while read -r addr; do
  port=${addr##*:}; host=${addr%:*}
  case "$host" in 127.*|\[::1\]|::1) [ "$addr" = "127.0.0.1:8791" ] && loc8791=1; [ "$port" = 2019 ] && admin=1; continue;; esac
  [ "$port" = 2019 ] && admin=1
  pub="$pub $port"
done < <(ss -H -ltn | awk '{print $4}')
pub=$(echo "$pub" | tr ' ' '\n' | sed '/^$/d' | sort -un | tr '\n' ' ')
extra=$(echo "$pub" | tr ' ' '\n' | sed '/^$/d' | grep -vxE '22|80|443' | tr '\n' ' ')
if [ -z "$extra" ]; then ok "바깥에 열린 TCP" "${pub:-없음} (22·80·443만)"; else
  who=""
  for p in $extra; do who="$who $p=$(ss -H -ltnp "sport = :$p" 2>/dev/null | grep -oE 'users:\(\("[^"]+' | head -1 | sed 's/users:(("//')"; done
  bad "바깥에 열린 TCP" "$pub — 뜻밖의 포트:$who (GCP 방화벽이 막고 있어도 VM에서 끈다)"
fi
if [ "$loc8791" = 1 ]; then ok "중계 8791" "127.0.0.1 에만 (Caddy 뒤)"; else bad "중계 8791" "127.0.0.1:8791 이 아님 (ss -ltn 확인)"; fi
if [ "$admin" = 0 ]; then ok "Caddy 관리 포트" "꺼짐 (admin off)"; else bad "Caddy 관리 포트" "2019 열림"; fi

echo; echo "== 파일 권한"
chk() { # 경로 기대(소유자:그룹 권한)
  if [ ! -e "$1" ]; then bad "$1" "없음"; return; fi
  got=$(stat -c '%U:%G %a' "$1")
  if [ "$got" = "$2" ]; then ok "$1" "$got"; else bad "$1" "$got (기대 $2)"; fi
}
chk "$ENVF" "root:root 600"
chk "/etc/naru-relay" "root:root 700"
chk "$DATA" "naru-relay:naru-relay 700"
USERS=()
[ -f "$DATA/users.json" ] && USERS+=("$DATA/users.json")
for f in "$DATA"/workspaces/*/users.json; do [ -f "$f" ] && USERS+=("$f"); done
if [ -L /etc/naru-relay/active.env ]; then
  ok "워크스페이스 묶음" "지금 $(basename "$(readlink /etc/naru-relay/active.env)" .env) (naru-relay-switch)"
  chk "/etc/naru-relay/workspaces" "root:root 700"
  for f in /etc/naru-relay/workspaces/*.env; do [ -f "$f" ] && chk "$f" "root:root 600"; done
  for d in "$DATA"/workspaces/*/; do [ -d "$d" ] && chk "${d%/}" "naru-relay:naru-relay 700"; done
fi
if [ "${#USERS[@]}" = 0 ]; then info "users.json" "없음 (연결한 사람 0)"; fi
for f in "${USERS[@]}"; do chk "$f" "naru-relay:naru-relay 600"; done
if runuser -u naru-relay -- test -w "$APP/src/main.ts" 2>/dev/null; then bad "코드 쓰기" "naru-relay 가 $APP 를 고칠 수 있음"; else ok "코드 쓰기" "naru-relay 는 $APP 읽기만"; fi
if runuser -u naru-relay -- test -r "$ENVF" 2>/dev/null || runuser -u naru-relay -- test -r /etc/naru-relay/active.env 2>/dev/null; then bad "비밀값 읽기" "naru-relay 가 토큰 파일을 직접 읽을 수 있음"; else ok "비밀값 읽기" "토큰 파일은 root만 (systemd가 넘김)"; fi

echo; echo "== 비밀값·내용이 남지 않는지"
for f in "${USERS[@]}"; do
  n=$(grep -cE 'xox[abp]-|xapp-' "$f" || true)
  if [ "$n" = 0 ]; then ok "연결 기록 토큰" "원문 없음 (해시만) — ${f#"$DATA"/}"; else bad "연결 기록 토큰" "${f}: 토큰 원문 모양 ${n}줄"; fi
done
jr=$(journalctl -u naru-relay --no-pager -o cat 2>/dev/null)
lines=$(printf '%s\n' "$jr" | grep -c . || true)
n=$(printf '%s\n' "$jr" | grep -cE 'xox[abp]-[A-Za-z0-9]|xapp-[A-Za-z0-9]' || true)
if [ "$n" = 0 ]; then ok "중계 로그 토큰" "없음 (로그 ${lines}줄)"; else bad "중계 로그 토큰" "토큰 모양 ${n}줄"; fi
keys=$(printf '%s\n' "$jr" | "$NODE" -e '
  const ok = new Set("t kind user method status ok error result state host port team bot paired type bytes path event delayMs signal reason pc code count".split(" "));
  const bad = new Set(["text","blocks","token","message","body","attachments","files","url","upload_url","name","pcName"]);
  const seen = new Set(), odd = new Set(); let parsed = 0, other = 0;
  for (const l of require("fs").readFileSync(0, "utf8").split("\n")) {
    if (!l.trim()) continue;
    let j; try { j = JSON.parse(l); } catch { other++; continue; }
    parsed++;
    for (const k of Object.keys(j)) { seen.add(k); if (!ok.has(k)) odd.add(k); }
  }
  const forbidden = [...seen].filter((k) => bad.has(k));
  console.log(JSON.stringify({ parsed, other, forbidden, odd: [...odd].filter((k) => !bad.has(k)) }));
' 2>/dev/null || echo '{}')
forb=$(printf '%s' "$keys" | "$NODE" -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")||"{}");console.log((j.forbidden||[]).join(","))')
odd=$(printf '%s' "$keys" | "$NODE" -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")||"{}");console.log((j.odd||[]).join(","))')
other=$(printf '%s' "$keys" | "$NODE" -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8")||"{}");console.log(j.other??"?")')
if [ -z "$forb" ]; then ok "중계 로그 내용" "본문·토큰·주소 칸 없음 (JSON 아닌 줄 ${other})"; else bad "중계 로그 내용" "들어가면 안 되는 칸: $forb"; fi
[ -n "$odd" ] && warn "중계 로그 칸" "목록에 없는 칸: $odd (내용인지 확인)"
n=$(journalctl -u caddy --no-pager -o cat 2>/dev/null | grep -c 'http.log.access' || true)
if [ "$n" = 0 ]; then ok "Caddy 접근 로그" "없음 (요청 주소·IP를 남기지 않음)"; else warn "Caddy 접근 로그" "${n}줄"; fi
jsize=$(journalctl --disk-usage 2>/dev/null | grep -oE '[0-9.]+[KMG]' | head -1)
info "journald 크기" "${jsize:-?} (systemd 기본 한도: 디스크 10%)"

echo; echo "== 보안 업데이트·SSH"
uu=""; ul=""
eval "$(apt-config shell uu APT::Periodic::Unattended-Upgrade ul APT::Periodic::Update-Package-Lists 2>/dev/null)"
timer=$(systemctl is-active apt-daily-upgrade.timer 2>/dev/null)
if [ "$uu" = 1 ] && [ "$ul" = 1 ] && [ "$timer" = active ] && command -v unattended-upgrade >/dev/null; then ok "자동 보안 업데이트" "켜짐 (apt-daily-upgrade.timer, Unattended-Upgrade=1)"
else bad "자동 보안 업데이트" "Unattended-Upgrade=${uu:-없음}, Update-Package-Lists=${ul:-없음}, timer=${timer:-?} (install.sh 다시)"; fi
last=$(ls -t /var/log/unattended-upgrades/unattended-upgrades.log* 2>/dev/null | head -1)
[ -n "$last" ] && info "마지막 자동 업데이트" "$(grep -oE '^[0-9-]+ [0-9:]+' "$last" | tail -1)"
up=$(apt list --upgradable 2>/dev/null | grep -c -- '-security' || true)
if [ "$up" = 0 ]; then ok "밀린 보안 업데이트" "없음"; else warn "밀린 보안 업데이트" "${up}개 (곧 자동 적용, 바로: sudo unattended-upgrade -v)"; fi
if [ -f /var/run/reboot-required ]; then warn "재부팅 필요" "커널 등 — sudo reboot (IP 유지, 중계 자동 시작)"; else ok "재부팅 필요" "없음"; fi
pa=$(sshd -T 2>/dev/null | awk '/^passwordauthentication /{print $2}')
pr=$(sshd -T 2>/dev/null | awk '/^permitrootlogin /{print $2}')
if [ "$pa" = no ]; then ok "SSH 암호 로그인" "꺼짐 (키만)"; else bad "SSH 암호 로그인" "${pa:-?}"; fi
case "$pr" in no|prohibit-password|without-password) ok "SSH root 로그인" "$pr";; *) bad "SSH root 로그인" "${pr:-?}";; esac

echo; echo "== 버전"
info "OS" "$(. /etc/os-release; echo "$PRETTY_NAME"), 커널 $(uname -r)"
info "Node" "$($NODE --version 2>/dev/null)"
info "Caddy" "$(caddy version 2>/dev/null | cut -d' ' -f1)"

echo
if [ "$FAIL" -gt 0 ]; then echo "❌ ${FAIL}개 실패 — 그 줄을 보여 주세요"; return 1; fi
if [ "$WARN" -gt 0 ]; then echo "⚠️  실패 없음, 확인할 것 ${WARN}개"; else echo "✅ VM 점검 통과"; fi
}
main "$@" </dev/null
