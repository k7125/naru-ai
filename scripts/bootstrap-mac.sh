#!/usr/bin/env bash
# 나루 설치 준비 (macOS, 동료 설치 0단계 — docs/install-colleague.md)
#
#   bash ~/naru-ai/scripts/bootstrap-mac.sh
#
# 하는 일 (이미 된 것은 건너뜀, 지우는 것 없음):
#   1. Homebrew 도구: git jq pnpm gh
#   2. Node 22 (nvm, 나노클로 마법사 최소 22.23.4) — 원래 쓰던 Node 는 그대로 둠
#   3. Docker Desktop 이 떠 있는지 (없으면 설치 안내 후 멈춤)
#   4. GitHub 로그인 (gh) + git 이 그 로그인을 쓰게
#   5. 끝에 다음 명령: cd ~/naru-ai && node scripts/naru.ts install
set -euo pipefail

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
ok() { printf '  ✅ %s\n' "$*"; }
stop() { printf '\n  ⛔ %s\n' "$*"; exit 1; }

[ "$(uname -s)" = "Darwin" ] || stop "macOS 에서만 돌립니다"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

say "1. Homebrew 도구"
if ! command -v brew >/dev/null 2>&1; then
  for b in /opt/homebrew/bin/brew /usr/local/bin/brew; do [ -x "$b" ] && eval "$("$b" shellenv)" && break; done
fi
command -v brew >/dev/null 2>&1 || stop 'Homebrew 가 없습니다. 먼저: /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)" → 끝에 나오는 "Next steps" 두 줄 실행 → 이 스크립트 다시'
for p in git jq pnpm gh; do
  if brew list --formula "$p" >/dev/null 2>&1 || command -v "$p" >/dev/null 2>&1; then ok "$p"; else brew install "$p"; ok "$p 설치"; fi
done

say "2. Node 22 (nvm)"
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

say "3. Docker Desktop"
if ! command -v docker >/dev/null 2>&1 && [ -x "$HOME/.docker/bin/docker" ]; then export PATH="$HOME/.docker/bin:$PATH"; fi
if ! command -v docker >/dev/null 2>&1; then
  stop "Docker Desktop 이 없습니다. docker.com → Download for Mac (Apple Silicon 이면 Apple Silicon) 설치 → 한 번 실행·Accept → Settings → Advanced → CLI tools installation 'System' → Apply·비밀번호 → 이 스크립트 다시. (회사 업무용 Docker Desktop 은 사내 라이선스 확인)"
fi
if ! docker info >/dev/null 2>&1; then
  open -a Docker || true
  printf '  Docker Desktop 이 뜨기를 기다리는 중 (최대 2분)'
  for _ in $(seq 1 60); do docker info >/dev/null 2>&1 && break; printf '.'; sleep 2; done; echo
fi
docker info >/dev/null 2>&1 || stop "Docker 엔진이 응답하지 않습니다 — Docker Desktop 을 열고 고래 아이콘이 Running 이 되면 다시"
[ -x /usr/local/bin/docker ] || printf '  ⚠️ /usr/local/bin/docker 가 없습니다: Docker Desktop → Settings → Advanced → CLI tools installation 을 "System" 으로 → Apply·비밀번호 (나노클로 서비스가 docker 를 찾게)\n'
mem=$(docker info --format '{{.MemTotal}}' 2>/dev/null || echo 0)
[ "$mem" -ge 3500000000 ] 2>/dev/null || printf '  ⚠️ Docker 메모리 %s MB — Settings → VM resources → Advanced → Memory limit 4GB 이상 권장\n' "$((mem/1024/1024))"
ok "docker $(docker version --format '{{.Server.Version}}' 2>/dev/null)"
printf '  (Docker Desktop → Settings → General → "Start Docker Desktop when you sign in to your computer" 를 켜 두면 재부팅 뒤에도 나루가 뜹니다)\n'

say "4. GitHub 로그인 (비공개 저장소 naru-ai·naru-nanoclaw)"
if gh auth status -h github.com >/dev/null 2>&1; then ok "gh 로그인됨 ($(gh api user --jq .login 2>/dev/null || echo '?'))"; else
  echo "  브라우저가 열리면 8자리 코드를 넣고 Authorize (초대받은 GitHub 계정)"
  gh auth login -h github.com -p https -w
fi
gh auth setup-git >/dev/null
gh api repos/k7125/naru-nanoclaw --jq .full_name >/dev/null 2>&1 && ok "naru-nanoclaw 접근 가능" || printf '  ⚠️ k7125/naru-nanoclaw 에 접근이 안 됩니다 — GitHub 알림/메일의 초대를 수락했는지 확인 (github.com/k7125/naru-nanoclaw/invitations)\n'

say "준비 끝"
echo "  다음 (Node 22 가 잡힌 새 터미널에서):"
echo "    cd $REPO && node scripts/naru.ts install"
