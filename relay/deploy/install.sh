#!/usr/bin/env bash
# naru-relay 설치·업데이트 (중계 VM에서 root로). docs/relay.md R3-3
#
#   sudo bash install.sh /tmp/naru-relay.tgz
#
#   - naru-relay.tgz: 맥에서 `git archive -o /tmp/naru-relay.tgz HEAD relay` 로 만든 것 (relay/ 폴더만)
#   - 처음: Node 22(공식 tarball + SHA256 확인)·Caddy(공식 apt 저장소)·자동 보안 업데이트 설치,
#           전용 사용자 naru-relay, /opt/naru-relay(코드, root 소유·읽기만), /var/lib/naru-relay(연결 기록, 700),
#           /etc/naru-relay/relay.env(비밀값, root 600 — 없으면 이름만 있는 틀을 만들고 멈춤)
#   - 다시 실행하면 코드만 바꾸고 서비스 재시작 (relay.env·연결 기록은 그대로)
#   - 비밀값을 읽거나 출력하지 않는다 (relay.env 는 있는지·빈 칸이 있는지만 본다)
set -euo pipefail

NODE_VERSION="22.23.4"   # 맥과 같은 판 (나노클로 마법사 최소값)
APP_DIR=/opt/naru-relay
DATA_DIR=/var/lib/naru-relay
ETC_DIR=/etc/naru-relay
ENV_FILE="$ETC_DIR/relay.env"
TARBALL="${1:-}"

say() { printf '\n== %s\n' "$*"; }
die() { printf '\n❌ %s\n' "$*" >&2; exit 1; }

[ "$(id -u)" = 0 ] || die "root로 실행: sudo bash install.sh <tgz>"
[ -n "$TARBALL" ] && [ -f "$TARBALL" ] || die "사용법: sudo bash install.sh /tmp/naru-relay.tgz"
. /etc/os-release
[ "${ID:-}" = debian ] || die "Debian 12에서만 시험했습니다 (지금: ${PRETTY_NAME:-?})"

# ---------- 외부 IP → sslip.io 주소 ----------
IP=$(curl -fsS -H 'Metadata-Flavor: Google' \
  http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip) \
  || die "메타데이터에서 외부 IP를 못 읽음 (GCE VM이 맞는지, 외부 IP가 있는지)"
[[ "$IP" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "외부 IP 형식이 이상함: $IP"
HOST="${IP//./-}.sslip.io"
say "중계 주소: https://$HOST"

# ---------- 패키지 ----------
say "패키지 (curl, gnupg, xz, 자동 보안 업데이트)"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg xz-utils debian-keyring debian-archive-keyring apt-transport-https unattended-upgrades
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'CONF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
CONF
systemctl enable --now apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true

# ---------- 쓰지 않는 바깥 포트 끄기 (systemd-resolved 의 LLMNR 5355, R3-6) ----------
if systemctl is-active --quiet systemd-resolved; then
  mkdir -p /etc/systemd/resolved.conf.d
  printf '[Resolve]\nLLMNR=no\nMulticastDNS=no\n' > /etc/systemd/resolved.conf.d/naru-relay.conf
  systemctl restart systemd-resolved
fi

# ---------- Node (버전 고정, SHA256 확인) ----------
if [ "$(/usr/local/bin/node --version 2>/dev/null || true)" != "v$NODE_VERSION" ]; then
  say "Node v$NODE_VERSION"
  tmp=$(mktemp -d)
  base="https://nodejs.org/dist/v$NODE_VERSION"
  file="node-v$NODE_VERSION-linux-x64.tar.xz"
  curl -fsSLo "$tmp/$file" "$base/$file"
  curl -fsSLo "$tmp/SHASUMS256.txt" "$base/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -) || die "Node 체크섬 불일치"
  rm -rf "/usr/local/lib/node-v$NODE_VERSION"
  mkdir -p /usr/local/lib
  tar -xJf "$tmp/$file" -C /usr/local/lib
  mv "/usr/local/lib/node-v$NODE_VERSION-linux-x64" "/usr/local/lib/node-v$NODE_VERSION"
  for b in node npm npx; do ln -sf "/usr/local/lib/node-v$NODE_VERSION/bin/$b" "/usr/local/bin/$b"; done
  rm -rf "$tmp"
fi
/usr/local/bin/node --version

# ---------- Caddy (공식 apt 저장소) ----------
if ! command -v caddy >/dev/null 2>&1; then
  say "Caddy"
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/gpg.key' | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf 'https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt' -o /etc/apt/sources.list.d/caddy-stable.list
  apt-get update -q
  apt-get install -y -q caddy
fi
caddy version

# ---------- 사용자·폴더 ----------
say "사용자 naru-relay, 폴더"
id naru-relay >/dev/null 2>&1 || useradd --system --home-dir "$DATA_DIR" --no-create-home --shell /usr/sbin/nologin naru-relay
install -d -m 700 -o naru-relay -g naru-relay "$DATA_DIR"
install -d -m 700 -o root -g root "$ETC_DIR"

# ---------- 코드 ----------
say "코드 → $APP_DIR"
stage=$(mktemp -d)
tar -xzf "$TARBALL" -C "$stage"
[ -f "$stage/relay/package.json" ] && [ -f "$stage/relay/src/main.ts" ] || die "tgz 안에 relay/ 폴더가 없음 (git archive … HEAD relay)"
rm -rf "$APP_DIR.new"
mv "$stage/relay" "$APP_DIR.new"
rm -rf "$stage"
(cd "$APP_DIR.new" && /usr/local/bin/npm ci --omit=dev --ignore-scripts --no-audit --no-fund --loglevel=error)
chown -R root:root "$APP_DIR.new"
chmod -R go-w "$APP_DIR.new"
rm -rf "$APP_DIR.old"
[ -d "$APP_DIR" ] && mv "$APP_DIR" "$APP_DIR.old"
mv "$APP_DIR.new" "$APP_DIR"

# ---------- systemd·Caddy ----------
say "systemd 유닛, Caddyfile, naru-relay-switch"
install -m 755 -o root -g root "$APP_DIR/deploy/switch.sh" /usr/local/sbin/naru-relay-switch
install -m 644 "$APP_DIR/deploy/naru-relay.service" /etc/systemd/system/naru-relay.service
sed "s/__HOST__/$HOST/" "$APP_DIR/deploy/Caddyfile.template" > /etc/caddy/Caddyfile
caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null
systemctl daemon-reload
systemctl enable caddy >/dev/null 2>&1
systemctl restart caddy

# ---------- 비밀값 파일 ----------
if [ ! -f "$ENV_FILE" ]; then
  say "비밀값 틀 만들기: $ENV_FILE"
  umask 077
  cat > "$ENV_FILE" <<CONF
# naru-relay 비밀값 (root 600). 값은 Slack 앱 화면에서 복사해 붙인다. 따옴표 없이.
SLACK_BOT_TOKEN=
SLACK_APP_TOKEN=
SLACK_TEAM_ID=
RELAY_PUBLIC_URL=https://$HOST
RELAY_PORT=8791
RELAY_DATA_DIR=$DATA_DIR
CONF
  chmod 600 "$ENV_FILE"
fi
chown root:root "$ENV_FILE"; chmod 600 "$ENV_FILE"
missing=$(grep -E '^(SLACK_BOT_TOKEN|SLACK_APP_TOKEN|RELAY_PUBLIC_URL|RELAY_DATA_DIR)=$' "$ENV_FILE" | cut -d= -f1 | tr '\n' ' ' || true)
if [ -n "$missing" ]; then
  systemctl enable naru-relay >/dev/null 2>&1
  printf '\n⚠️  %s 에 값이 비어 있음: %s\n' "$ENV_FILE" "$missing"
  printf '   sudoedit %s 로 채운 뒤: sudo systemctl restart naru-relay\n' "$ENV_FILE"
  exit 0
fi

say "서비스 재시작"
systemctl enable naru-relay >/dev/null 2>&1
systemctl restart naru-relay
sleep 3
systemctl is-active --quiet naru-relay || die "naru-relay 가 안 떴음 → sudo journalctl -u naru-relay -n 30 --no-pager"
hz=$(curl -fsS http://127.0.0.1:8791/healthz) || die "healthz 응답 없음 → sudo journalctl -u naru-relay -n 30 --no-pager"
echo "healthz: $hz"
printf '\n✅ 끝. 맥에서: curl -s https://%s/healthz\n' "$HOST"
