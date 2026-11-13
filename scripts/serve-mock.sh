#!/usr/bin/env bash
# serve-mock.sh
#
# 용도: 목업 그룹웨어를 띄운다. 먼저 식단표 이미지를 지정한 주(없으면 오늘이 속한 주,
#       주말이면 다음 주)로 다시 만들고, data/mock을 127.0.0.1:8080으로 서빙한다.
#
# 사용: scripts/serve-mock.sh               # 오늘 기준
#       scripts/serve-mock.sh 2026-11-16    # 그 날짜가 속한 주 (촬영용)
#       접속: http://127.0.0.1:8080/groupware/login.html
#       촬영 시 메일도 같은 날짜로: mail.html?today=2026-11-16
#
# 보안: 반드시 127.0.0.1에만 바인딩한다 (CLAUDE.md 보안 원칙).

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${PORT:-8080}"
DAY="${1:-}"

if [[ -n "$DAY" && ! "$DAY" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  echo "오류: 날짜는 YYYY-MM-DD 형식이어야 합니다. (받은 값: $DAY)" >&2
  exit 1
fi

# 1) 날짜 확인 + 기준 주 계산 (식단표와 같은 규칙: 토·일이면 다음 주)
WEEK="$(python3 - "$DAY" <<'EOF'
import sys, datetime as dt
arg = sys.argv[1]
try:
    base = dt.date.fromisoformat(arg) if arg else dt.date.today()
except ValueError:
    sys.exit(f"오류: 존재하지 않는 날짜입니다. ({arg})")
wd = base.weekday()  # 0=월 ... 6=일
mon = base + dt.timedelta(days=7 - wd) if wd >= 5 else base - dt.timedelta(days=wd)
fri = mon + dt.timedelta(days=4)
print(f"{mon:%Y.%m.%d} ~ {fri:%m.%d}")
EOF
)"

# 2) 식단표 이미지 다시 만들기
if [[ -n "$DAY" ]]; then
  "$ROOT/scripts/make-menu-png.sh" "$DAY"
else
  "$ROOT/scripts/make-menu-png.sh"
fi

echo "식단표 기준 주: $WEEK"

# 3) 서버 실행
echo "목업 그룹웨어: http://127.0.0.1:${PORT}/groupware/login.html (종료: Ctrl+C)"
exec python3 -m http.server "$PORT" --bind 127.0.0.1 --directory "$ROOT/data/mock"
