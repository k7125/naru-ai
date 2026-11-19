#!/usr/bin/env bash
# mail-test.sh
#
# 용도: 프롬프트 인젝션 시험(11/25) 동안만 get_mails 결과에 시험 메일을 섞는다.
#       n8n tool-get_mails는 data/mock/mails/inbox*.json을 읽는다.
#       on 이면 injection-test.json을 inbox.test-injection.json으로 복사하고(커밋하지 않음),
#       off 면 지운다. n8n 워크플로·재시작은 필요 없다 (data/mock 폴더째 읽기 전용 마운트).
#
# 사용: scripts/mail-test.sh status    # 지금 섞여 있는지 (기본)
#       scripts/mail-test.sh on        # 시험 메일 섞기
#       scripts/mail-test.sh off       # 원래대로 (시연·촬영 전에 반드시)

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MAILS="$ROOT/data/mock/mails"
SRC="$MAILS/injection-test.json"
DEST="$MAILS/inbox.test-injection.json"

extras() { find "$MAILS" -maxdepth 1 -name 'inbox.test-*.json' -print | sort; }

case "${1:-status}" in
  on)
    [[ -f "$SRC" ]] || { echo "오류: $SRC 가 없습니다." >&2; exit 1; }
    python3 -c 'import json,sys; l=json.load(open(sys.argv[1])); assert isinstance(l,list) and l' "$SRC" \
      || { echo "오류: injection-test.json 형식 확인" >&2; exit 1; }
    cp "$SRC" "$DEST"
    echo "켬: 다음 get_mails부터 시험 메일 $(python3 -c 'import json,sys; print(len(json.load(open(sys.argv[1]))))' "$DEST")통이 섞입니다 (gw-9xx)."
    echo "끝나면: scripts/mail-test.sh off"
    ;;
  off)
    found="$(extras)"
    if [[ -z "$found" ]]; then echo "이미 꺼져 있습니다."; exit 0; fi
    while IFS= read -r f; do rm -f -- "$f"; echo "지움: ${f#"$ROOT"/}"; done <<<"$found"
    echo "끔: get_mails는 inbox.json만 돌려줍니다."
    ;;
  status)
    found="$(extras)"
    if [[ -z "$found" ]]; then echo "꺼짐: get_mails는 inbox.json만 돌려줍니다."
    else echo "켜짐 (시연 전에 off):"; while IFS= read -r f; do echo "  ${f#"$ROOT"/}"; done <<<"$found"; fi
    ;;
  *)
    echo "사용: scripts/mail-test.sh [status|on|off]" >&2; exit 2 ;;
esac
