#!/usr/bin/env bash
# check-mcp-tools.sh
#
# 용도: n8n MCP 서버(http://localhost:5678/mcp/naru)가 나루에게 알려주는
#       도구 정의(tools/list)를 확인한다.
#       도구를 추가·수정한 뒤 입력 이름(inputSchema.properties)을 확인할 때 사용
#
# 순서: initialize → 응답 헤더의 mcp-session-id 추출 → notifications/initialized → tools/list 출력
#
# 토큰: 스크립트에 쓰지 않는다. 실행할 때 저장소 루트 .env에서 N8N_MCP_TOKEN 줄만 읽고,
#       화면에 출력하지 않는다. 토큰은 curl 명령줄 인자가 아니라 설정 입력(--config)으로 넘겨
#       프로세스 목록(ps)에도 보이지 않게 한다. 끝나면 변수를 unset한다.
#
# 사용: scripts/check-mcp-tools.sh
#       (다른 주소를 볼 때) MCP_URL=http://localhost:5678/mcp/<경로> scripts/check-mcp-tools.sh

set -euo pipefail

MCP_URL="${MCP_URL:-http://localhost:5678/mcp/naru}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$ROOT/.env"

TMP_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "$TMP_DIR"
  unset N8N_MCP_TOKEN
}
trap cleanup EXIT

if [[ ! -f "$ENV_FILE" ]]; then
  echo "오류: $ENV_FILE 파일이 없습니다." >&2
  exit 1
fi

# .env에서 N8N_MCP_TOKEN 줄만 읽는다 (다른 줄은 읽지 않는다)
N8N_MCP_TOKEN="$(grep -E '^N8N_MCP_TOKEN=' "$ENV_FILE" | head -n 1 | cut -d= -f2- || true)"
N8N_MCP_TOKEN="${N8N_MCP_TOKEN%$'\r'}"
N8N_MCP_TOKEN="${N8N_MCP_TOKEN#\"}"; N8N_MCP_TOKEN="${N8N_MCP_TOKEN%\"}"
N8N_MCP_TOKEN="${N8N_MCP_TOKEN#\'}"; N8N_MCP_TOKEN="${N8N_MCP_TOKEN%\'}"

if [[ -z "$N8N_MCP_TOKEN" ]]; then
  echo "오류: .env에 N8N_MCP_TOKEN 값이 없습니다." >&2
  exit 1
fi

# MCP 요청 한 번 보내기
#   $1: 요청 본문(JSON)  $2: 응답 본문 파일  $3: 응답 헤더 파일  $4: 세션 ID(없으면 빈 값)
# 출력: HTTP 상태 코드
mcp_post() {
  local body="$1" out="$2" headers="$3" session="${4:-}"
  local session_header=()
  if [[ -n "$session" ]]; then
    session_header=(-H "mcp-session-id: $session")
  fi
  curl -sS -o "$out" -D "$headers" -w '%{http_code}' \
    -X POST "$MCP_URL" \
    -H 'Content-Type: application/json' \
    -H 'Accept: application/json, text/event-stream' \
    ${session_header[@]+"${session_header[@]}"} \
    --config <(printf 'header = "Authorization: Bearer %s"\n' "$N8N_MCP_TOKEN") \
    --data-binary "$body"
}

# 응답 본문에서 JSON만 꺼낸다 (SSE 형식이면 data: 줄만)
extract_json() {
  if grep -q '^data:' "$1"; then
    grep '^data:' "$1" | sed 's/^data:[[:space:]]*//'
  else
    cat "$1"
  fi
}

print_json() {
  if command -v jq >/dev/null 2>&1; then
    jq .
  else
    cat
  fi
}

# 1) initialize
INIT_BODY='{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"check-mcp-tools","version":"1.0.0"}}}'
status="$(mcp_post "$INIT_BODY" "$TMP_DIR/init.body" "$TMP_DIR/init.headers")"
if [[ "$status" != "200" ]]; then
  echo "오류: initialize 실패 (HTTP $status). 401/403이면 토큰, 404면 주소나 워크플로 Publish 상태를 확인하세요." >&2
  exit 1
fi

# 2) 응답 헤더에서 mcp-session-id 추출
SESSION_ID="$(grep -i '^mcp-session-id:' "$TMP_DIR/init.headers" | head -n 1 | cut -d: -f2- | tr -d ' \r' || true)"
if [[ -z "$SESSION_ID" ]]; then
  echo "참고: 응답에 mcp-session-id가 없습니다. 세션 없이 계속합니다." >&2
fi

# 3) notifications/initialized
NOTIFY_BODY='{"jsonrpc":"2.0","method":"notifications/initialized"}'
status="$(mcp_post "$NOTIFY_BODY" "$TMP_DIR/notify.body" "$TMP_DIR/notify.headers" "$SESSION_ID")"
if [[ "$status" != "200" && "$status" != "202" ]]; then
  echo "오류: notifications/initialized 실패 (HTTP $status)." >&2
  exit 1
fi

# 4) tools/list
LIST_BODY='{"jsonrpc":"2.0","id":2,"method":"tools/list"}'
status="$(mcp_post "$LIST_BODY" "$TMP_DIR/list.body" "$TMP_DIR/list.headers" "$SESSION_ID")"
if [[ "$status" != "200" ]]; then
  echo "오류: tools/list 실패 (HTTP $status)." >&2
  exit 1
fi

extract_json "$TMP_DIR/list.body" | print_json

# 요약: 도구 이름과 입력 이름 (jq가 있을 때만)
if command -v jq >/dev/null 2>&1; then
  echo
  echo "== 도구별 입력 이름 (inputSchema.properties) =="
  extract_json "$TMP_DIR/list.body" \
    | jq -r '.result.tools[]? | "\(.name): \((.inputSchema.properties // {}) | keys | join(", "))"'
fi

unset N8N_MCP_TOKEN
