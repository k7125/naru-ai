# demo-repos-common.sh — 시연용 레포 스크립트 공통 설정 (직접 실행하지 않고 source로 읽는다)
#
# 폴더 구조 (기본 ~/naru-demo-repos, NARU_DEMO_DIR로 변경 가능. 저장소 밖에 둔다)
#   $NARU_DEMO_DIR/sync/<레포>   naru-exec가 동기화하는 clone (config/repos.demo.json의 root)
#   $NARU_DEMO_DIR/push/<레포>   "다른 사람" 역할로 가짜 커밋을 push하는 clone
#
# 원격 주소: ${DEMO_REMOTE_PREFIX}<소유자>/<레포>.git
#   기본 https://github.com/ (인증은 macOS 키체인 그대로)
#   SSH를 쓰려면 DEMO_REMOTE_PREFIX=git@github.com:

DEMO_REPOS=(payment-api order-service common-lib)
DEMO_BRANCHES=(main stg dev)
NARU_DEMO_DIR="${NARU_DEMO_DIR:-$HOME/naru-demo-repos}"
DEMO_REMOTE_PREFIX="${DEMO_REMOTE_PREFIX:-https://github.com/}"

die() {
  echo "오류: $*" >&2
  exit 1
}

# 커밋 작성자는 항상 가짜 이름 (실제 이름·메일이 들어가지 않게), 훅·서명 끔
demo_git() {
  git -c core.hooksPath=/dev/null -c commit.gpgsign=false \
    -c user.name="Naru Demo" -c user.email="demo@example.com" "$@"
}

check_owner() {
  [[ "${1:-}" =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,37}[A-Za-z0-9])?$ ]] ||
    die "GitHub 소유자 이름이 올바르지 않습니다: '${1:-}'"
}

check_repo() {
  local r
  for r in "${DEMO_REPOS[@]}"; do [[ "$r" == "${1:-}" ]] && return 0; done
  die "레포는 ${DEMO_REPOS[*]} 중 하나여야 합니다: '${1:-}'"
}

check_branch() {
  local b
  for b in "${DEMO_BRANCHES[@]}"; do [[ "$b" == "${1:-}" ]] && return 0; done
  die "브랜치는 ${DEMO_BRANCHES[*]} 중 하나여야 합니다: '${1:-}'"
}

remote_url() { # <소유자> <레포>
  printf '%s%s/%s.git' "$DEMO_REMOTE_PREFIX" "$1" "$2"
}
