# 나루 AI

개인 업무 루틴(일정 확인, 메일·점심 메뉴 요약, 소스 동기화)을 자동으로 실행하고 Slack으로 브리핑하는 AI 비서.

- **두뇌**: 나노클로 + Claude — 이해, 판단, 기억
- **손발**: n8n — 정해진 실행, 외부 연동
- **호스트 작업**: naru-exec — git 동기화, IDE 실행

자세한 내용은 [CLAUDE.md](CLAUDE.md)와 [docs/](docs/) 참고.

## 클론 후 처음 할 일

비밀값 커밋을 막는 gitleaks pre-commit 훅을 켠다. 클론할 때마다 **반드시** 실행한다.

```bash
brew install gitleaks              # 설치되어 있지 않다면
git config core.hooksPath .githooks
```

- 훅은 staged 변경만 검사하고, 찾은 값은 가려서(redact) 보여준다.
- gitleaks가 없으면 커밋이 막힌다.
- `git commit --no-verify`로 훅을 우회하지 않는다.

## n8n 실행

n8n은 docker compose로 실행하며 `127.0.0.1:5678`에서만 접속할 수 있다.

> **주의: 암호화 키는 첫 실행 전에 `.env`에 넣어야 한다.**
> n8n은 첫 실행 때 이 키로 자격 증명(구글·Slack 토큰 등)을 암호화해 `n8n_data` 볼륨에 저장한다.
> 키 없이 실행하면 compose가 실행을 거부하고, 실행 후 키를 바꾸거나 잃어버리면 저장된 자격 증명을 복호화할 수 없다.
> 키는 `.env`에만 두고 따로 안전한 곳(비밀번호 관리자 등)에 백업한다.

```bash
# 1. .env에 N8N_ENCRYPTION_KEY 값을 넣는다 (최초 1회, 변수 이름은 .env.example 참고)
#    예: openssl rand -hex 32 로 만든 값을 직접 붙여넣기

# 2. 실행
docker compose up -d

# 3. 접속: http://localhost:5678 (처음 접속 시 소유자 계정 생성)

# 상태·로그 확인
docker compose ps
docker compose logs -f n8n

# 중지 (데이터는 n8n_data 볼륨에 남는다)
docker compose down
```

- `docker compose down -v`는 볼륨까지 지워 워크플로와 자격 증명이 모두 사라지므로 쓰지 않는다.
- 버전 업데이트: `docker-compose.yml`의 이미지 태그를 바꾼 뒤 `docker compose pull && docker compose up -d`.
- 워크플로를 바꾸면 JSON으로 내보내 `n8n/workflows/`에 커밋한다.
