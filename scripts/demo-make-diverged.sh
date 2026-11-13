#!/usr/bin/env bash
# demo-make-diverged.sh
#
# 용도: 동기화 대상 clone($NARU_DEMO_DIR/sync/<레포>)의 브랜치에 push하지 않는 로컬 커밋을 하나 만든다.
#       이어서 같은 브랜치에 demo-push-commits.sh를 실행하면 로컬과 원격이 갈라진 상태(diverged)가 된다.
#
# 사용: scripts/demo-make-diverged.sh <레포> <브랜치>
#       예: scripts/demo-make-diverged.sh payment-api dev
#           scripts/demo-push-commits.sh payment-api dev 2
#
# 동작:
#   - 그 브랜치가 체크아웃되어 있으면: 작업 중인 변경이 없을 때만 그 자리에서 커밋한다.
#   - 아니면: 임시 worktree에서 커밋하고 worktree를 지운다 (sync clone의 체크아웃은 그대로).
#   - push하지 않는다.
#
# 되돌리기: 동기화 대상 clone을 지우고 demo-repos-setup.sh를 다시 실행한다.
#   rm -rf ~/naru-demo-repos/sync/<레포> && scripts/demo-repos-setup.sh <소유자>

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-repos-common.sh"

[[ $# -eq 2 ]] || die "사용법: scripts/demo-make-diverged.sh <레포> <브랜치>"
REPO="$1"
BRANCH="$2"
check_repo "$REPO"
check_branch "$BRANCH"

DIR="$NARU_DEMO_DIR/sync/$REPO"
[[ -d "$DIR/.git" ]] || die "$DIR 가 없습니다. 먼저 scripts/demo-repos-setup.sh 를 실행하세요."
git -C "$DIR" show-ref --verify --quiet "refs/heads/$BRANCH" ||
  die "$REPO 에 로컬 브랜치 $BRANCH 가 없습니다."

MSG="wip: 로컬 실험 (push 안 함)"

commit_here() { # <작업 폴더>
  printf -- '- %s %s\n' "$(date '+%Y-%m-%d %H:%M')" "$MSG" >> "$1/LOCAL_WIP.md"
  demo_git -C "$1" add LOCAL_WIP.md
  demo_git -C "$1" commit -q -m "$MSG"
}

current="$(git -C "$DIR" symbolic-ref --quiet --short HEAD || true)"
if [[ "$current" == "$BRANCH" ]]; then
  [[ -z "$(git -C "$DIR" status --porcelain)" ]] ||
    die "$REPO 의 $BRANCH 에 작업 중인 변경이 있습니다. 정리한 뒤 다시 실행하세요."
  commit_here "$DIR"
else
  TMP="$(mktemp -d)"
  WT="$TMP/wt"
  cleanup() {
    git -C "$DIR" worktree remove --force "$WT" >/dev/null 2>&1 || true
    git -C "$DIR" worktree prune
    rm -rf "$TMP"
  }
  trap cleanup EXIT
  demo_git -C "$DIR" worktree add -q "$WT" "$BRANCH"
  commit_here "$WT"
fi

echo "로컬 커밋 추가: $REPO $BRANCH (\"$MSG\", push 안 함)"
echo "갈라짐 재현: scripts/demo-push-commits.sh $REPO $BRANCH 2"
