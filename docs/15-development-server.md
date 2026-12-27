# 개발 서버

기능은 개발 PC의 개발 서버에서 만들고 시험한다. 운영 배포는 사용자가 따로 지시할 때만 한다.

| 단계 | 하는 곳 | 명령 |
| --- | --- | --- |
| 1. 개발과 시험 | 개발 PC, `http://127.0.0.1:15293` | `npm run dev` |
| 2. 운영 배포 | Helios | `pdfit-helios-deploy` 스킬의 배포 스크립트 |

개발 서버는 운영 PostgreSQL과 NAS 서재를 그대로 쓴다. 클로즈베타 사용자가 같은 데이터베이스를 쓰고 있으므로 아래 규칙을 지킨다.

## 명령

```sh
npm run dev                 # 빌드한 뒤 시작한다
npm run dev -- --no-build   # 지금 있는 dist를 그대로 띄운다
npm run dev -- --check      # 설정만 검사하고 띄우지 않는다
npm run dev -- --stop       # 떠 있는 개발 서버를 끝낸다
```

`npm run dev`는 운영과 같은 `apps/pdfit/dist/server/index.js`를 실행한다. 시작할 때 리비전, 커밋하지 않은 경로 수, dist를 빌드한 시각을 출력한다. `--no-build`로 띄웠다면 이 시각으로 소스보다 오래된 빌드인지 확인한다.

여러 세션이 한 체크아웃을 쓰면 빌드가 겹친다. `packages/pdfit` 빌드는 `dist`를 지우고 시작하므로, 다른 세션이 빌드하는 동안에는 `--no-build`도 실패할 수 있다.

## 설정 파일

`.dev/`는 Git에서 제외한 폴더다.

| 경로 | 내용 |
| --- | --- |
| `.dev/dev.env` | 개발 서버 환경 변수. 없으면 `npm run dev`가 빈 틀을 만든다 |
| `.dev/account-data/config/runtime.json` | 운영 데이터베이스의 실행 비밀. Helios에서 손으로 옮긴다. 커밋하거나 출력하지 않는다 |
| `.dev/account-data/`, `.dev/generated/` | 이 PC에만 있는 계정 폴더와 생성 파일 |

`dev.env`에는 `BOOKS_ROOT`, `BOOKS_ROOT_NAME`, `PGHOST`, `PGPORT`, `PDFIT_ACCOUNT_DATA`, `PDFIT_GENERATED_ROOT`, `PDFIT_REQUIRE_OWNER_BOOTSTRAP=1`, `PDFIT_BACKGROUND_TASKS=off`를 둔다. 주소는 `AGENTS.local.md`에 있다.

다음 설정에서는 시작하지 않는다.

- `PGHOST`가 이 PC가 아닌데 `PDFIT_BACKGROUND_TASKS=off`가 없다. 서버 프로세스도 같은 검사를 한다.
- `PDFIT_MAINTENANCE_PORT`, `PDFIT_POSTGRES_ADMIN_PASSWORD_FILE` 같은 유지보수 설정이 있다.
- `PDFIT_COMICAI_API_TOKEN`이 있다.
- `PDFIT_ACCOUNT_DATA`나 `PDFIT_GENERATED_ROOT`가 `.dev/` 밖이다.
- 포트나 인증 주소가 `15293`이 아니다.

셸에 남아 있는 `PDFIT_*`, `PG*` 변수는 서버에 넘기지 않는다. `dev.env`에 적은 값만 쓴다.

## VPN을 켠 PC에서 apibond 쓰기

apibond는 같은 LAN(`192.168.0.0/16`)에서 온 요청이면 토큰 없이 받는다. 이 PC에서 VPN을 전체 경로로 켜면 `apibond.neurondev.net` 요청이 VPN을 거쳐 나가므로, apibond는 LAN 요청으로 보지 않고 `401`을 돌려준다. 봇 화면에는 모델 호출 실패로 나온다.

계정 설정의 모델 주소는 운영과 같이 쓰므로 바꾸지 않는다. 개발 서버 프로세스에서만 이름 풀이를 바꾸려면 `.dev/lan-dns.cjs`를 미리 읽힌다. 이 파일은 `apibond.neurondev.net`을 `192.168.0.6`으로 풀며, `PDFIT_DEV_APIBOND_LAN`으로 다른 주소를 줄 수 있다. 경로는 절대 경로로 적는다.

```powershell
$env:NODE_OPTIONS='--require F:/dev/pdfit/.dev/lan-dns.cjs'; npm run dev
```

## 운영과 같이 쓰는 것, 따로 쓰는 것

| 대상 | 개발 서버 |
| --- | --- |
| 계정, 서재 목록, 진행 위치, 클립, 코멘트, 봇 대화, OCR 본문, 설정 | 운영 데이터베이스를 읽고 쓴다. 개발 서버에서 바꾸면 운영 화면에 바로 보인다 |
| PDF 파일 | NAS의 같은 파일이다 |
| 표지 썸네일, 클립 이미지, 낭독 음성, PDF 캐시, 직접 올린 표지 | `.dev/generated/`에 따로 생긴다. Helios의 파일은 개발 서버에서 보이지 않는다 |
| 주기 작업 | 돌지 않는다 |
| 가입, 계정 삭제 | 되지 않는다. 계정 데이터베이스는 Helios의 유지보수 프로세스만 만들고 지운다 |
| 페이지 편집 저장 | 거절한다. 편집본의 리비전에는 운영 프로세스가 본 파일 식별 번호가 들어가는데, 이 PC에서는 다른 번호가 나와 운영에서 그 책을 못 열게 된다. 이미 편집한 책은 크기와 수정 시각으로 확인하고 연다 |
| 책 공유 | 꺼져 있다. 공유 PDF 사본이 Helios 디스크에 있다 |

직접 고른 실물 표지는 목록이 운영 데이터베이스에, 이미지 파일이 Helios 디스크에 있다. 개발 서버에서는 이런 책의 표지 자리에 PDF 첫 쪽이 대신 보인다. 처음 볼 때는 NAS의 PDF를 읽어 첫 쪽을 만들므로 잠시 「표지 준비 중」으로 남는다. 고른 표지 자체는 운영 화면에서 확인한다.

## PDFIT_BACKGROUND_TASKS=off

이 값이면 프로세스가 스스로 시작하는 일을 하지 않는다. 독자가 화면에서 요청한 일은 한다. 기본값은 `on`이고 운영은 바뀌지 않는다.

| 일 | off일 때 | 운영과 겹치면 생기는 문제 |
| --- | --- | --- |
| 스케줄러의 주기 계획 전체 | 계획을 세우지 않는다. `submit`으로 들어온 일만 실행한다 | 아래 항목 |
| 페이지 편집 복구(`sweep`) | 안 한다 | 운영이 저장 중인 편집의 임시 파일과 저널을 지운다 |
| 삭제 대기 목록 처리(`reader_audio_gc`, `pdf_page_edit_clip_gc`) | 주기 처리는 안 한다 | 이 PC에 없는 파일이라 목록만 비우고 Helios의 파일은 남는다 |
| 등록 OCR 스캔 | 대기 목록을 읽지 않는다 | 운영 스캔의 쪽을 가로채고, 중간에 끄면 그 쪽은 스캔에서 빠진다 |
| 대기 중인 클립 OCR 재개 | 안 한다 | 이 PC에 없는 클립 이미지가 필요해지면 그 클립의 OCR을 `failed`로 기록한다 |
| 학습 배치 복구, `pdfit_owner_batch` LISTEN | 안 한다. 배치 명령은 저장만 하고 운영이 다음 계획에서 실행한다 | 운영이 실행 중인 배치를 이 PC에서도 진행시킨다 |
| 파일 이동·삭제 대기분 재실행 | 안 한다. 서재 새로고침을 눌러도 목록만 다시 읽는다 | 같은 파일 작업을 두 프로세스가 실행한다 |
| 썸네일 계획, 임베딩 주기 색인, 서점 링크 보충, 폴더 목록 동기화, 받은 공유 갱신 | 안 한다 | 같은 일을 두 번 한다 |

요청해서 하는 일은 그대로다. 표지를 열면 썸네일을 만들고, 쪽을 열면 OCR을 하고, 봇과 번역, 낭독이 동작한다.

## 안전 규칙

스위치로 막지 못하는 동작이다. 시험 계정과 시험용 책으로만 한다.

1. 책이나 폴더의 이동, 이름 변경, 삭제는 시험용으로 올린 파일에만 한다. 직접 올린 표지 파일은 Helios 디스크에 남고 새 경로로 옮겨지지 않는다. 운영의 주기 계획이 같은 파일 작업을 다시 집을 수도 있다.
2. 개발 서버에서 만든 클립은 이미지가 이 PC에만 있다. 운영 화면에서는 깨져 보이므로 시험이 끝나면 지운다.
3. 같은 계정으로 운영과 개발 서버에서 봇을 동시에 돌리지 않는다. 봇은 요청을 받을 때마다 다른 프로세스가 처리 중인 그 계정의 턴을 끊긴 것으로 기록한다. 대화 목록을 읽는 요청도 그렇다.
4. 낭독 음성은 만든 쪽 디스크에만 있다. 다른 쪽에서 재생하면 파일이 없어 `reader_audio` 행을 지우고 다시 합성한다.
5. 임베딩 모델 설정을 바꾸지 않는다. 바꾸면 개발 서버가 색인을 다시 만든다.
6. 새 스키마를 적용하지 않은 계정으로 로그인하지 않는다. 새 테이블을 읽는 기능이 오류를 낸다.
7. 페이지를 편집한 책에서 학습 만화를 만들지 않는다. 다른 리비전으로 저장되어 운영에서는 지난 만화로 보일 수 있다.
8. 운영 비밀을 저장소, 로그, 채팅에 옮기지 않는다.

## 스키마 변경

운영에서는 배포 때 유지보수 단계가 테이블을 만든다. 개발 코드가 새 테이블이나 열을 쓴다면 다음을 지킨다.

- 추가만 한다. `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS`처럼 여러 번 실행해도 결과가 같은 DDL만 쓴다. 열을 지우거나 이름이나 형을 바꾸지 않는다.
- 지금 배포된 운영 코드가 바뀐 스키마에서 그대로 동작해야 한다. 새 열에는 기본값을 두거나 NULL을 허용한다.
- 개발 시험 전에 소유자 계정의 데이터베이스에만 아래 명령으로 적용한다. 다른 계정은 배포 때 유지보수 단계가 적용한다.
- 계정을 마운트할 때 스스로 테이블을 만드는 저장소(봇, 설정 등)는 개발 서버가 로그인한 계정에 그 DDL을 실행한다. 같은 규칙을 따른다.

### `npm run dev:schema`

빌드한 모듈이 내보내는 스키마 상수나 `.sql` 파일을 받는다. `--apply`가 없으면 검사만 하고 SQL을 출력한다.

```sh
npm run dev:schema -- packages/pdfit/dist/server/postgres/bookBot.js bookBotSchema
npm run dev:schema -- packages/pdfit/dist/server/postgres/bookBot.js bookBotSchema --apply
```

- 받는 문장은 `CREATE TABLE IF NOT EXISTS`, `CREATE INDEX IF NOT EXISTS`, `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`뿐이다. 유니크 색인, 기본값 없는 `NOT NULL` 열, `DO` 블록은 거절한다.
- `packages/pdfit/src/server/postgres/index.ts`의 본 스키마에는 예전 이전 구문이 섞여 있어 통째로 넘길 수 없다. 새로 추가한 문장만 `.sql` 파일에 적어 넘긴다.
- 적용은 SSH로 Helios에서 한다. SQL을 담은 스크립트를 복사해 실행하고 지운다. 한 트랜잭션이고 잠금을 5초 넘게 기다리지 않는다. 새 테이블에는 계정 실행 역할의 권한을 준다.
- `.dev/dev.env`에 `PDFIT_DEV_SCHEMA_SSH`(SSH 호스트)와 `PDFIT_DEV_SCHEMA_ROOT`(설치 폴더)가 있어야 한다.

## 배포

개발 완료 기준은 Helios에서 `-CheckCandidate`가 통과한 상태다. 운영 전환은 사용자가 요청할 때만 한다. 버전도 명시적인 요청이 있을 때만 올린다. 배포 도구와 호스트 설정은 이 PC의 Git 제외 경로에 있다.

| 시점 | `Deploy-PDFit.ps1` 옵션 | 확인할 결과 |
| --- | --- | --- |
| 개발 완료 | `-Prepare` | 게시한 main 빌드와 시험 통과, Helios에 후보 설치 |
| 패치 버전을 올릴 때 | `-Prepare -BumpPatch` | 새 버전을 커밋하고 같은 준비 절차 수행 |
| 전송 실패 또는 설치 환경 변경 | `-StageOnly` | 시험을 통과한 압축 파일로 후보만 다시 준비 |
| 후보 확인 | `-CheckCandidate` | 버전, 리비전과 배포 ID가 붙은 Ready 출력 |
| 운영 전환 요청 | 옵션 없음 | 새 버전의 공개 HTTPS 응답과 배포 결과 |
| 대기 중 연결 끊김 | `-ResumeRun <ID>` | 같은 작업의 최종 결과 |
| 설치 확인 | `-CheckOnly` | 설치 리비전, 예약 작업 3개, 공개 HTTPS 상태 |

### 개발할 때

1. 개발 서버에서 Chrome으로 동작을 확인한다. 시험 보고서를 소스 변경과 함께 또는 그 뒤에 커밋한다. `scripts/verify-release-ready.mjs`는 커밋 순서를 확인한다. 보고서 내용은 직접 검토한다.
2. 깨끗한 main에서 준비 명령을 실행한다. 개발 PC에 Docker가 필요하다. 스크립트는 푸시와 저장소 검사, 네이티브 빌드, `npm run test:release`를 마치고 압축 파일과 SHA-256을 남긴다. Vite가 버전을 화면에 넣으므로 버전을 바꾸면 준비부터 다시 한다. 이미 버전을 올린 뒤 실패했다면 재시도할 때 `-BumpPatch`를 빼야 한다.
3. Helios에서 압축을 풀고 의존성을 준비한다. 기존 서비스는 계속 실행된다. 준비한 후보는 `helios.json`의 ID로 찾는다. 개발을 마치기 전에 `-CheckCandidate`를 실행하고 결과를 기록한다. 후보가 없으면 준비가 끝나지 않은 상태다.

### 운영으로 전환할 때

일반 배포는 원격 main과 일치하는 후보만 사용한다. 로컬 미커밋 변경은 포함하지 않는다. 준비 뒤 변경이 `docs/`, `apps/pdfit/docs/`, `apps/pdfit/tests/plans/`, `apps/pdfit/tests/reports/`, 최상위 `*.md`에 한정되면 같은 산출물을 쓴다. 코드가 달라지면 다시 빌드한다. 배포 도구나 운영 환경이 바뀌어 후보가 만료됐다면 `-StageOnly`로 다시 전송한다.

Helios는 외부 접속을 막고 HTTP와 유지보수 프로세스를 멈춘다. PostgreSQL은 계속 실행된다. 파일 작업이나 PDF 편집이 남았으면 교체를 중단하고 이전 앱을 시작한다. 교체 후 유지보수 프로세스가 계정별 초기화를 마쳐야 HTTP 서버가 열린다. 새 앱을 시작한 뒤 장애가 나면 운영 데이터와 새 앱을 유지한 채 복구를 재시도한다.

배포 명령 시작부터 공개 HTTPS 확인까지 60초 이내가 목표다. 준비 시간, 공개 응답 확인 시각, 정리까지 포함한 명령 전체 시간을 구분한다. `timing.log`의 Stopping부터 Committed까지는 내부 상태 확인 구간이다. 외부 접속 중단 시간은 따로 측정해야 한다. 배포 후 실제 Google Chrome에서 서재와 변경 기능을 확인하고 결과를 기록한다.
