#!/usr/bin/env bash
# diag-gemini-stream.sh — 회사 유선망 진단 (12/2 동료 맥: 유선에서 "OpenCode event stream silent for 60000ms")
#
# 나루 컨테이너 안에서, 나루와 같은 길(OneCLI 게이트웨이 → 회사망 → 구글)로 Gemini 스트림을 한 번 받아
# 줄마다 도착한 시각(초)을 찍는다. 스트림이 조금씩 오면 정상, 끝에 한꺼번에 오거나 60초를 넘기면
# 회사망 검사 장비가 스트림을 붙잡고 있는 것.
# API 키는 게이트웨이가 넣으므로 이 스크립트·출력에 키가 없다. 모델 대답(숫자 세기)만 찍힌다.
#
# 사용법: bash scripts/diag-gemini-stream.sh [모델 id, 기본 gemini-3.8-flash]
set -u
C=$(docker ps -q --filter name=ncl- | head -1)
if [ -z "$C" ]; then
  echo "나루 컨테이너가 없어요 — Slack 에서 나루에게 아무 말이나 보내 컨테이너를 띄운 뒤 다시 실행하세요"
  exit 1
fi
MODEL=${1:-gemini-3.8-flash}
URL="https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse"
BODY='{"contents":[{"parts":[{"text":"1부터 40까지 숫자만 한 줄에 하나씩 천천히 써줘"}]}]}'

echo "== models.opencode.ai (OpenCode 모델 목록, 실패해도 나루는 동작)"
docker exec "$C" curl -s -o /dev/null -m 20 -w '   HTTP %{http_code}, %{time_total}s\n' https://models.opencode.ai/api.json

echo "== Gemini 스트림 (${MODEL}) — 왼쪽 숫자 = 보낸 뒤 몇 초에 도착했는지"
start=$(date +%s)
docker exec "$C" curl -sN -m 150 -X POST "$URL" -H 'content-type: application/json' -d "$BODY" \
  -w '\n[curl] HTTP %{http_code}, 첫 바이트 %{time_starttransfer}s, 전체 %{time_total}s\n' 2>&1 |
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    printf '%4ss  %s\n' "$(( $(date +%s) - start ))" "${line:0:90}"
  done

# 나루의 실제 요청은 지시문·도구 설명으로 수십 KB — 작은 요청은 되는데 큰 요청만 멈추는지 본다 (12/2 동료 맥)
KB=${NARU_DIAG_KB:-120}
echo "== 큰 요청 (약 ${KB}KB, 나루 실제 요청 크기 흉내) — 왼쪽 숫자 = 보낸 뒤 몇 초"
PAD=$(head -c $((KB * 1024)) /dev/zero | tr '\0' 'a')
start=$(date +%s)
printf '{"contents":[{"parts":[{"text":"아래 글자는 무시하고 OK 한 단어만 답해.\\n%s"}]}]}' "$PAD" |
  docker exec -i "$C" curl -sN -m 150 -X POST "$URL" -H 'content-type: application/json' --data-binary @- \
    -w '\n[curl] HTTP %{http_code}, 보낸 크기 %{size_upload}B, 첫 바이트 %{time_starttransfer}s, 전체 %{time_total}s\n' 2>&1 |
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    printf '%4ss  %s\n' "$(( $(date +%s) - start ))" "${line:0:90}"
  done

cat <<'EOF'
== 읽는 법
 - data: 줄이 여러 초에 걸쳐 나뉘어 도착 → 스트림 정상 (원인은 다른 곳)
 - data: 줄이 끝에 한꺼번에 도착, 또는 60초 넘게 아무것도 안 옴 → 회사망이 스트림을 붙잡음 (원인 확정)
 - 작은 요청은 되는데 큰 요청만 오래 걸리거나 000·시간 초과 → 큰 요청을 보내는 길(회사망·MTU)이 문제
 - HTTP 401·403 → 게이트웨이 키 주입 문제 / 000 → 연결 자체가 안 됨
EOF
