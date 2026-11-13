#!/usr/bin/env bash
# demo-repos-setup.sh
#
# 용도: 시연용 레포를 clone한다. push는 하지 않는다.
#   $NARU_DEMO_DIR/sync/<레포>  naru-exec 동기화 대상. 로컬 main/stg/dev 추적 브랜치를 만든다.
#   $NARU_DEMO_DIR/push/<레포>  demo-push-commits.sh가 "다른 사람" 역할로 push할 때 쓰는 clone.
#
# 사용: scripts/demo-repos-setup.sh <GitHub 소유자>
#       (기본 폴더 ~/naru-demo-repos. 바꾸려면 NARU_DEMO_DIR=... — 그때는 config/repos.demo.json의 root도 같이 바꾼다)
#
# 이미 있는 clone은 건드리지 않고 건너뛴다 (없는 추적 브랜치만 만든다).

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-repos-common.sh"

[[ $# -eq 1 ]] || die "사용법: scripts/demo-repos-setup.sh <GitHub 소유자>"
OWNER="$1"
check_owner "$OWNER"

mkdir -p "$NARU_DEMO_DIR/sync" "$NARU_DEMO_DIR/push"

for repo in "${DEMO_REPOS[@]}"; do
  url="$(remote_url "$OWNER" "$repo")"
  for kind in sync push; do
    dir="$NARU_DEMO_DIR/$kind/$repo"
    if [[ -e "$dir" ]]; then
      git -C "$dir" rev-parse --is-inside-work-tree >/dev/null 2>&1 ||
        die "$dir 가 이미 있지만 git 작업 사본이 아닙니다. 확인 후 다시 실행하세요."
      echo "있음, 건너뜀: $kind/$repo"
    else
      demo_git clone -q "$url" "$dir"
      echo "clone: $kind/$repo"
    fi
  done

  # 동기화 대상: main(clone 기본) 외에 stg, dev 추적 브랜치
  sync_dir="$NARU_DEMO_DIR/sync/$repo"
  for b in "${DEMO_BRANCHES[@]}"; do
    if ! git -C "$sync_dir" show-ref --verify --quiet "refs/heads/$b"; then
      demo_git -C "$sync_dir" branch -q --track "$b" "origin/$b"
      echo "  추적 브랜치 생성: $b"
    fi
  done
done

echo
echo "준비 완료. naru-exec 설정 root: $NARU_DEMO_DIR/sync"
echo "확인: cd naru-exec && npm run check-config"
