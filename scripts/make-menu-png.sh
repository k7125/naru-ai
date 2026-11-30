#!/usr/bin/env bash
# make-menu-png.sh
#
# 용도: 시연용 가짜 주간식단표 data/mock/menu/weekly-menu.html 을 캡처해
#       data/mock/menu/weekly-menu.png 를 다시 만든다.
#
# 사용: scripts/make-menu-png.sh [YYYY-MM-DD]
#       - 날짜를 주면 그 날짜가 속한 주(월~금)를 그린다 (weekly-menu.html?today=<날짜>).
#       - 없으면 오늘이 속한 주. 토·일이면 다음 주 (weekly-menu.html과 같은 규칙).
#       - 형식이 틀리거나 없는 날짜면 오류로 멈춘다.
#       (다른 Chrome 경로) CHROME="/path/to/chrome" scripts/make-menu-png.sh
#       Linux·WSL2: google-chrome / chromium 을 PATH 에서 찾는다 (없으면 sudo apt install -y chromium 또는 Chrome .deb)
#
# 도구: 이미 설치된 Google Chrome의 headless 모드 (새로 설치하는 것 없음).
#       임시 프로필을 쓰고 끝나면 지운다. 네트워크 접속이 필요 없는 file:// 경로만 연다.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SRC="$ROOT/data/mock/menu/weekly-menu.html"
OUT="$ROOT/data/mock/menu/weekly-menu.png"
IS_MAC=0; [[ "$(uname -s)" == Darwin ]] && IS_MAC=1
if [[ $IS_MAC == 1 ]]; then
  CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
else
  if [[ -z "${CHROME:-}" ]]; then
    for c in google-chrome google-chrome-stable chromium chromium-browser; do
      if command -v "$c" >/dev/null 2>&1; then CHROME="$(command -v "$c")"; break; fi
    done
  fi
  CHROME="${CHROME:-google-chrome}"
fi

# 식단표 #poster 크기는 1600x1157. 배율 1배로 캡처한다.
WIDTH=1600
HEIGHT=1160

if [[ $# -gt 1 ]]; then
  echo "사용법: scripts/make-menu-png.sh [YYYY-MM-DD]" >&2
  exit 1
fi

DATE="${1:-}"
if [[ -n "$DATE" ]]; then
  # 형식 확인 + 실제로 있는 날짜인지 확인 (macOS date는 2026-02-30을 3월로 넘기므로 되돌려 비교)
  if [[ $IS_MAC == 1 ]]; then
    CHECKED="$(date -j -f '%Y-%m-%d' "$DATE" '+%Y-%m-%d' 2>/dev/null || true)"
  else
    CHECKED="$(date -d "$DATE" '+%Y-%m-%d' 2>/dev/null || true)"
  fi
  if [[ ! "$DATE" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]] || [[ "$CHECKED" != "$DATE" ]]; then
    echo "오류: 날짜 형식이 틀렸습니다: '$DATE' (예: 2026-11-16)" >&2
    exit 1
  fi
  URL="file://$SRC?today=$DATE"
else
  URL="file://$SRC"
fi

if [[ ! -x "$CHROME" ]]; then
  echo "오류: Chrome을 찾을 수 없습니다: $CHROME" >&2
  exit 1
fi

PROFILE_DIR="$(mktemp -d)"
trap 'rm -rf "$PROFILE_DIR"' EXIT

"$CHROME" \
  --headless=new \
  --disable-gpu \
  --no-first-run \
  --no-default-browser-check \
  --disable-background-networking \
  --disable-component-update \
  --disable-sync \
  --disable-extensions \
  --hide-scrollbars \
  --user-data-dir="$PROFILE_DIR" \
  --force-device-scale-factor=1 \
  --window-size="$WIDTH,$HEIGHT" \
  --screenshot="$OUT" \
  "$URL" >/dev/null 2>&1

if [[ $IS_MAC == 1 ]]; then
  echo "생성: $OUT ($(sips -g pixelWidth -g pixelHeight "$OUT" | awk '/pixel/ {print $2}' | paste -sd 'x' -))"
else
  echo "생성: $OUT ($(file -b "$OUT" 2>/dev/null | grep -oE '[0-9]+ x [0-9]+' | tr -d ' ' || echo '크기 확인 못 함'))"
fi
