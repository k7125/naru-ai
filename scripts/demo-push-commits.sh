#!/usr/bin/env bash
# demo-push-commits.sh
#
# 용도: "다른 사람"이 원격에 커밋을 올린 상황을 만든다. push 전용 clone($NARU_DEMO_DIR/push/<레포>)에서
#       가짜 커밋을 만들어 push한다. 동기화 대상 clone(sync/)은 건드리지 않는다.
#
# 사용: scripts/demo-push-commits.sh <레포> <브랜치> <개수>
#       예: scripts/demo-push-commits.sh payment-api main 4
#       레포: payment-api | order-service | common-lib, 브랜치: main | stg | dev, 개수: 1~20
#
# 안전: force push 없음. push 전용 clone의 로컬 브랜치는 매번 origin 기준으로 다시 맞춘다.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-repos-common.sh"

[[ $# -eq 3 ]] || die "사용법: scripts/demo-push-commits.sh <레포> <브랜치> <개수>"
REPO="$1"
BRANCH="$2"
COUNT="$3"
check_repo "$REPO"
check_branch "$BRANCH"
[[ "$COUNT" =~ ^[0-9]{1,2}$ ]] && ((10#$COUNT >= 1 && 10#$COUNT <= 20)) || die "개수는 1~20: '$COUNT'"
COUNT=$((10#$COUNT))

DIR="$NARU_DEMO_DIR/push/$REPO"
[[ -d "$DIR/.git" ]] || die "$DIR 가 없습니다. 먼저 scripts/demo-repos-setup.sh 를 실행하세요."

case "$REPO" in
  payment-api)
    MESSAGES=(
      "feat: 결제 재시도 간격 설정"
      "fix: 환불 금액 반올림 오류"
      "test: 재시도 시나리오 추가"
      "refactor: PG 응답 파서 분리"
      "chore: 로그 정리"
      "feat: 부분 취소 API"
    ) ;;
  order-service)
    MESSAGES=(
      "fix: 쿠폰 복원 처리"
      "feat: 주문 취소 사유 코드"
      "test: 취소 흐름 테스트 보강"
      "fix: 중복 주문 방지 키 만료 시간"
      "refactor: 주문 상태 전이 정리"
    ) ;;
  common-lib)
    MESSAGES=(
      "feat: Money 통화 변환 도우미"
      "fix: 날짜 포맷 시간대 처리"
      "chore: 의존성 버전 정리"
    ) ;;
esac

cd "$DIR"
demo_git fetch -q origin
demo_git checkout -q -B "$BRANCH" "origin/$BRANCH"

start="$(git rev-list --count HEAD)"
for ((i = 0; i < COUNT; i++)); do
  msg="${MESSAGES[$(((start + i) % ${#MESSAGES[@]}))]}"
  printf -- '- %s\n' "$msg" >> CHANGELOG.md
  demo_git add CHANGELOG.md
  demo_git commit -q -m "$msg"
  echo "커밋: $msg"
done

demo_git push -q origin "$BRANCH"
echo "push 완료: $REPO $BRANCH (+$COUNT)"
