#!/usr/bin/env bash
# demo-repos-init.sh
#
# 용도: GitHub에 미리 만들어 둔 빈 비공개 레포 3개(payment-api, order-service, common-lib)에
#       가상 회사 "나루테크"의 가짜 코드로 초기 내용을 만들고 main, stg, dev 브랜치를 push한다.
#
# 사용: scripts/demo-repos-init.sh <GitHub 소유자>
#
# 준비: GitHub 웹에서 위 이름의 빈 비공개 레포 3개를 만든다 (README·.gitignore·라이선스 추가 안 함).
#
# 안전:
#   - 원격에 브랜치가 하나라도 있으면 아무것도 push하지 않고 멈춘다 (덮어쓰기 없음, force push 없음).
#   - 작업은 임시 폴더에서 하고 끝나면 지운다. 커밋 작성자는 "Naru Demo <demo@example.com>".
#   - 내용은 전부 가짜다. 실제 회사 코드·개인정보 없음.

set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/demo-repos-common.sh"

[[ $# -eq 1 ]] || die "사용법: scripts/demo-repos-init.sh <GitHub 소유자>"
OWNER="$1"
check_owner "$OWNER"

# 1) 먼저 세 레포 모두 접속 가능하고 비어 있는지 확인 (하나라도 아니면 아무것도 하지 않는다)
for repo in "${DEMO_REPOS[@]}"; do
  url="$(remote_url "$OWNER" "$repo")"
  if ! heads="$(git ls-remote --heads "$url")"; then
    die "$OWNER/$repo 에 접속할 수 없습니다. GitHub에 빈 비공개 레포를 먼저 만들고 로그인 상태를 확인하세요."
  fi
  [[ -z "$heads" ]] || die "$OWNER/$repo 에 이미 브랜치가 있습니다. 덮어쓰지 않고 멈춥니다."
done

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# ---- 가짜 코드 ----

write_payment_api() {
  mkdir -p src/main/java/com/example/naru/payment
  cat > README.md <<'EOF'
# payment-api

나루테크 결제 API (시연용 가짜 코드).

- 결제 승인·취소·환불
- PG 응답 재시도 정책
EOF
  cat > src/main/java/com/example/naru/payment/PaymentService.java <<'EOF'
package com.example.naru.payment;

public class PaymentService {
    private final RetryPolicy retryPolicy = new RetryPolicy(3, 500);

    public String approve(String orderId, long amount) {
        if (amount <= 0) {
            throw new IllegalArgumentException("amount must be positive");
        }
        return "APPROVED:" + orderId;
    }

    public RetryPolicy retryPolicy() {
        return retryPolicy;
    }
}
EOF
  cat > src/main/java/com/example/naru/payment/RetryPolicy.java <<'EOF'
package com.example.naru.payment;

public record RetryPolicy(int maxAttempts, long backoffMillis) {
}
EOF
}

write_order_service() {
  mkdir -p src/main/java/com/example/naru/order
  cat > README.md <<'EOF'
# order-service

나루테크 주문 서비스 (시연용 가짜 코드).

- 주문 생성·취소
- 취소 시 쿠폰 복원
EOF
  cat > src/main/java/com/example/naru/order/OrderService.java <<'EOF'
package com.example.naru.order;

public class OrderService {
    private final CouponRestorer couponRestorer = new CouponRestorer();

    public void cancel(String orderId, String couponId) {
        if (couponId != null) {
            couponRestorer.restore(couponId);
        }
    }
}
EOF
  cat > src/main/java/com/example/naru/order/CouponRestorer.java <<'EOF'
package com.example.naru.order;

public class CouponRestorer {
    public void restore(String couponId) {
        // 시연용: 실제 저장소 없음
    }
}
EOF
}

write_common_lib() {
  mkdir -p src/main/java/com/example/naru/common
  cat > README.md <<'EOF'
# common-lib

나루테크 공용 라이브러리 (시연용 가짜 코드).
EOF
  cat > src/main/java/com/example/naru/common/Money.java <<'EOF'
package com.example.naru.common;

public record Money(long amount, String currency) {
    public Money add(Money other) {
        if (!currency.equals(other.currency)) {
            throw new IllegalArgumentException("currency mismatch");
        }
        return new Money(amount + other.amount, currency);
    }
}
EOF
}

# 2) 레포마다 main 커밋 몇 개 → stg = main, dev = main + 개발 설정 커밋 → push
for repo in "${DEMO_REPOS[@]}"; do
  dir="$WORK/$repo"
  mkdir -p "$dir"
  (
    cd "$dir"
    demo_git init -q -b main
    printf 'build/\n.gradle/\n.idea/\n*.iml\n' > .gitignore
    demo_git add .gitignore
    demo_git commit -q -m "chore: 프로젝트 초기화"
    case "$repo" in
      payment-api) write_payment_api ;;
      order-service) write_order_service ;;
      common-lib) write_common_lib ;;
    esac
    demo_git add .
    demo_git commit -q -m "feat: 기본 구조 추가"
    demo_git branch stg
    demo_git checkout -q -b dev
    printf '# 개발 환경 설정 (시연용)\nlog.level=DEBUG\n' > dev.properties
    demo_git add dev.properties
    demo_git commit -q -m "chore: 개발 환경 설정"
    demo_git checkout -q main
    demo_git remote add origin "$(remote_url "$OWNER" "$repo")"
    demo_git push -q origin main stg dev
  )
  echo "push 완료: $OWNER/$repo (main, stg, dev)"
done

echo
echo "다음 단계: scripts/demo-repos-setup.sh $OWNER"
