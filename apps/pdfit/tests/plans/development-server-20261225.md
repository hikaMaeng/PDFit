# 개발 서버

## 목표

운영 PostgreSQL과 NAS 서재를 쓰는 개발 서버가 운영 프로세스 옆에서 주기 작업, 복구, 계정 유지보수를 시작하지 않는지 확인한다. 기준은 [개발 서버 문서](../../../../docs/15-development-server.md)의 "PDFIT_BACKGROUND_TASKS=off" 표와 "설정 파일" 절이다.

## 환경과 준비

- 공유 패키지와 앱을 빌드한다(`npm run build:pdfit`).
- 단위 시험은 데이터베이스에 접속하지 않는다.
- 기동 시험은 `pgvector/pgvector:pg17` 임시 컨테이너 하나로 한다. 운영 데이터베이스에는 접속하지 않는다. 컨테이너와 임시 폴더는 시험 뒤 지운다.

## 절차

1. `node --test apps/pdfit/tests/dev-server.test.mjs`를 실행한다. `PGHOST` 기본값과 원격 판정, 유지보수 설정 거부, 스위치 값 해석, 스위치가 꺼진 스케줄러, 등록 스캔과 학습 배치의 정지, `dev.env` 해석과 실행기의 거부 조건을 본다.
2. `npm run test:integrity`와 스케줄러·학습 배치 기존 시험을 실행해 기본 동작이 그대로인지 본다.
3. 임시 컨테이너에 유지보수 명령 `bootstrap`으로 소유자 계정을 만든다.
4. `PGHOST`를 이 PC의 LAN 주소로 두고 스위치 없이 서버를 띄운다. 시작을 거부해야 한다. 유지보수 포트를 함께 주었을 때도 거부해야 한다.
5. `PDFIT_BACKGROUND_TASKS=off`로 띄우고 `/health`, 가입, 로그인, `/api/tasks/status`, `/api/book-sharing`, 계정 삭제 응답을 기록한다.
6. `PGHOST` 없이 기본값으로 띄우고 같은 응답을 기록해 5번과 비교한다.
7. `npm run dev -- --check`, `--stop`, 잘못된 옵션의 출력을 기록한다.

## 범위 밖

운영 데이터베이스에 붙인 실제 개발 서버 기동과 Chrome 화면 확인은 `runtime.json`을 옮긴 뒤 따로 한다.
