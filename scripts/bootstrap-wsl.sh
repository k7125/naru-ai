#!/usr/bin/env bash
# 나루 설치 준비 (Windows WSL2 Ubuntu, 로드맵 2-B S-4 — docs/setup.md "Windows (WSL2)")
#   ※ 코드로 맞춰 둔 단계: 실제 Windows PC 확인은 아직 안 함 (예선 뒤)
#
#   Windows 에서 먼저 (PowerShell, 한 번):
#     wsl --install -d Ubuntu-24.04      # 재부팅을 물으면 재부팅
#     Docker Desktop 설치 → Settings → General "Use the WSL 2 based engine" 켜기
#                       → Settings → Resources → WSL integration → Ubuntu-24.04 켜기
#     %UserProfile%\.wslconfig 에:  [wsl2]  networkingMode=mirrored     (이 스크립트가 만들어 줌)
#
#   그다음 Ubuntu 창에서:
#     git clone https://github.com/k7125/naru-ai.git ~/naru-ai   (Windows 드라이브 /mnt/c 가 아닌 리눅스 홈)
#     bash ~/naru-ai/scripts/bootstrap-wsl.sh
#
# 하는 일 (이미 된 것은 건너뜀, 지우는 것 없음):
#   1. systemd 켜기 (/etc/wsl.conf [boot] systemd=true) — 바꿨으면 wsl --shutdown 안내 후 멈춤
#   2. WSL 네트워크 mirrored (.wslconfig) — Docker Desktop 컨테이너(n8n)가 127.0.0.1 의 naru-exec 에 닿게
#   3. apt 도구: git curl jq unzip ca-certificates fonts-noto-cjk(식단표 PNG 한글) + gh
#   4. Node 22 (nvm, 나노클로 마법사 최소 22.23.4) + pnpm(corepack)
#   5. Docker Desktop(WSL 통합) 이 응답하는지
#   6. linger (WSL 창을 닫아도 사용자 서비스 유지 — 단, WSL 자체가 꺼지면 같이 꺼짐)
#   7. GitHub 로그인 (gh) + git 이 그 로그인을 쓰게
#   8. 끝에 다음 명령: cd ~/naru-ai && node scripts/naru.ts install
set -euo pipefail

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  ✅ %s\n' "$*"; }
warn() { printf '  ⚠️ %s\n' "$*"; }
stop() { printf '\n  ⛔ %s\n' "$*"; exit 1; }

[ "$(uname -s)" = "Linux" ] || stop "WSL2(Ubuntu) 안에서 돌립니다 — macOS 는 scripts/bootstrap-mac.sh"
grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null || warn "WSL 이 아닌 리눅스로 보입니다 (WSL 전용 단계 2는 건너뜀)"
IS_WSL=0; grep -qiE 'microsoft|wsl' /proc/version 2>/dev/null && IS_WSL=1
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
case "$REPO" in /mnt/[a-z]/*) stop "저장소가 Windows 드라이브($REPO)에 있습니다. 리눅스 홈에 다시 clone: cd ~ && git clone https://github.com/k7125/naru-ai.git" ;; esac

say "1. systemd"
if [ "$(ps -p 1 -o comm= 2>/dev/null)" = "systemd" ]; then ok "PID 1 systemd"; else
  [ $IS_WSL = 1 ] || stop "systemd 가 없는 리눅스입니다 (naru-exec·나노클로를 systemd 사용자 서비스로 띄움)"
  if ! grep -qE '^\s*systemd\s*=\s*true' /etc/wsl.conf 2>/dev/null; then
    printf '[boot]\nsystemd=true\n' | sudo tee -a /etc/wsl.conf >/dev/null
    ok "/etc/wsl.conf 에 [boot] systemd=true 넣음"
  fi
  stop "Windows PowerShell 에서 wsl --shutdown → Ubuntu 를 다시 열고 이 스크립트 다시"
fi
systemctl --user show-environment >/dev/null 2>&1 && ok "systemctl --user 됨" || stop "systemctl --user 가 안 됩니다 — sudo 로 바꾼 셸이 아닌 기본 사용자 셸에서 다시"

if [ $IS_WSL = 1 ]; then
  say "2. WSL 네트워크 (mirrored)"
  mode="$(wslinfo --networking-mode 2>/dev/null || true)"
  if [ "$mode" = "mirrored" ]; then ok "mirrored"; else
    winhome="$(wslpath "$(cmd.exe /c 'echo %UserProfile%' 2>/dev/null | tr -d '\r')" 2>/dev/null || true)"
    if [ -n "$winhome" ] && [ -d "$winhome" ]; then
      cfg="$winhome/.wslconfig"
      if grep -qiE '^\s*networkingMode\s*=' "$cfg" 2>/dev/null; then
        warn "$cfg 에 networkingMode 가 이미 있습니다 (지금 ${mode:-?}) — mirrored 로 직접 바꾼 뒤 wsl --shutdown"
      else
        if grep -qiE '^\s*\[wsl2\]' "$cfg" 2>/dev/null; then
          sed -i 's/^\s*\[wsl2\]\s*$/[wsl2]\nnetworkingMode=mirrored/I' "$cfg"
        else
          printf '\n[wsl2]\nnetworkingMode=mirrored\n' >> "$cfg"
        fi
        ok "$cfg 에 networkingMode=mirrored 넣음"
      fi
      stop "Windows PowerShell 에서 wsl --shutdown → Ubuntu 를 다시 열고 이 스크립트 다시 (WSL 이 오래돼 mirrored 를 모르면 먼저 wsl --update)"
    else
      warn "Windows 홈을 못 찾았습니다 — %UserProfile%\\.wslconfig 에 [wsl2] networkingMode=mirrored 를 직접 넣고 wsl --shutdown"
    fi
  fi
fi

say "3. apt 도구"
need=()
for p in git curl jq unzip ca-certificates fonts-noto-cjk; do dpkg -s "$p" >/dev/null 2>&1 || need+=("$p"); done
if [ ${#need[@]} -gt 0 ]; then sudo apt-get update -qq && sudo apt-get install -y -qq "${need[@]}"; ok "설치: ${need[*]}"; else ok "git curl jq unzip ca-certificates fonts-noto-cjk"; fi
if ! command -v gh >/dev/null 2>&1; then
  sudo mkdir -p -m 755 /etc/apt/keyrings
  curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null
  sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null
  sudo apt-get update -qq && sudo apt-get install -y -qq gh
  ok "gh 설치"
else ok "gh"; fi
command -v google-chrome >/dev/null 2>&1 || command -v chromium >/dev/null 2>&1 || warn "Chrome/Chromium 없음 — 시연 식단표 PNG 를 새로 만들 때만 필요 (sudo apt install -y chromium 또는 Chrome .deb)"

say "4. Node 22 (nvm) + pnpm"
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if [ ! -s "$NVM_DIR/nvm.sh" ]; then
  curl -fsSL -o /tmp/nvm-install.sh https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh
  bash /tmp/nvm-install.sh >/dev/null && rm -f /tmp/nvm-install.sh
  ok "nvm 설치"
fi
# shellcheck disable=SC1091
. "$NVM_DIR/nvm.sh"
need_ok() { node -e 'const [a,b,c]=process.versions.node.split(".").map(Number);process.exit(a===22&&(b>23||(b===23&&c>=4))?0:1)' 2>/dev/null; }
if ! need_ok; then nvm install 22 >/dev/null; fi
nvm alias default 22 >/dev/null
nvm use 22 >/dev/null
need_ok || stop "Node 22.23.4 이상이 아닙니다: $(node -v) — nvm install 22 를 직접 해 보세요"
ok "node $(node -v) ($(command -v node))"
command -v pnpm >/dev/null 2>&1 || { corepack enable >/dev/null 2>&1 || npm i -g pnpm >/dev/null; }
command -v pnpm >/dev/null 2>&1 && ok "pnpm $(pnpm --version)" || warn "pnpm 을 못 깔았습니다 — npm i -g pnpm"

say "5. Docker Desktop (WSL 통합)"
command -v docker >/dev/null 2>&1 || stop "docker 명령이 없습니다. Windows 에 Docker Desktop 설치 → Settings → Resources → WSL integration 에서 이 배포판 켜기 → Ubuntu 다시 열고 이 스크립트 다시. (회사 업무용 Docker Desktop 은 사내 라이선스 확인)"
docker info >/dev/null 2>&1 || stop "Docker 엔진이 응답하지 않습니다 — Windows 에서 Docker Desktop 을 열고 Running 이 되면 다시"
osname="$(docker info --format '{{.OperatingSystem}}' 2>/dev/null || true)"
case "$osname" in *"Docker Desktop"*) ok "Docker Desktop ($osname)" ;; *) warn "Docker Desktop 이 아닙니다 ($osname) — 배포판 안 docker-ce 는 n8n → naru-exec(127.0.0.1) 이 안 닿아 시험하지 않은 구성" ;; esac
mem=$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)
[ "$mem" -ge 3500000000 ] 2>/dev/null || warn "Docker 메모리 $((mem/1024/1024)) MB — .wslconfig [wsl2] memory=6GB 처럼 4GB 이상 권장"
printf '  (Docker Desktop → Settings → General → "Start Docker Desktop when you sign in to your computer" 를 켜 두면 재부팅 뒤에도 n8n 이 뜹니다)\n'

say "6. linger (사용자 서비스 유지)"
if loginctl show-user "$USER" -p Linger 2>/dev/null | grep -q 'Linger=yes'; then ok "켜져 있음"; else
  sudo loginctl enable-linger "$USER" && ok "켬" || warn "못 켬 — sudo loginctl enable-linger $USER"
fi
printf '  (WSL 은 창을 모두 닫고 잠시 지나면 통째로 꺼질 수 있습니다. 08:30 브리핑을 받으려면 Ubuntu 창 하나를 열어 두거나\n   Windows 작업 스케줄러에 "로그온할 때: wsl.exe -d <배포판> --exec /bin/true" 를 걸어 둡니다 — docs/setup.md "Windows (WSL2)")\n'

say "7. GitHub 로그인 (비공개 저장소 naru-ai·naru-nanoclaw)"
if gh auth status -h github.com >/dev/null 2>&1; then ok "gh 로그인됨 ($(gh api user --jq .login 2>/dev/null || echo '?'))"; else
  echo "  브라우저 주소와 8자리 코드가 나오면 Windows 브라우저에서 열어 넣고 Authorize (초대받은 GitHub 계정)"
  gh auth login -h github.com -p https -w
fi
gh auth setup-git >/dev/null
gh api repos/k7125/naru-nanoclaw --jq .full_name >/dev/null 2>&1 && ok "naru-nanoclaw 접근 가능" || warn "k7125/naru-nanoclaw 에 접근이 안 됩니다 — 초대를 수락했는지 확인 (github.com/k7125/naru-nanoclaw/invitations)"

say "준비 끝"
echo "  다음 (Node 22 가 잡힌 새 터미널에서):"
echo "    cd $REPO && node scripts/naru.ts preflight && node scripts/naru.ts install"
