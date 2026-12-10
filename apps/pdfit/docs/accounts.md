# PDFit Free 계정 운영

## 첫 실행과 가입

루프백 주소에서 사이트를 열면 소개와 로그인 폼이 나온다. 유효한 세션이 있으면 곧장 서재로 들어간다. 비밀번호, 로그아웃과 탈퇴는 설정의 첫 탭인 **계정**에서 관리한다.

Docker의 loopback HTTP는 기본값이다. HTTPS 프록시를 쓴다면 `PDFIT_AUTH_ORIGIN`에 실제 브라우저 주소를 지정한다. 이메일 주소와 비밀번호로 가입하면 개인 DB와 빈 서재를 받는다. 서비스에서 이메일 주소의 소유권을 확인하지 않는다. 일반 계정의 AI 요청에 쓸 서버 주소는 `PDFIT_AI_ALLOWED_ORIGINS`에 쉼표로 나눠 적는다. 예를 들어 설치자가 `http://host.docker.internal:18180`을 등록하면 각 계정에서 그 서버로 자기 설정을 만들 수 있다.

## 설치자 계정과 기존 서재 이전

1. 현재 `books` DB를 `pg_dump -Fc`로 백업하고 별도 위치에 보관한다. 북마크, 표지, OCR과 음성 파일도 보존한다.
2. `PDFIT_REQUIRE_OWNER_BOOTSTRAP=1`을 지정하고 기존 데이터 볼륨과 서재 볼륨을 연결한 채 `npm run deploy:standalone`으로 새 버전을 올린다. 앱이 바뀐 뒤에도 PostgreSQL의 `books` DB는 남는다.
3. 운영 터미널에서 아래 명령에 JSON을 표준 입력으로 전달한다. `email`은 설치자 이메일, `password`는 최초 비밀번호, `migrate`는 기존 데이터를 옮길 때 `true`다. 비밀번호는 터미널의 보안 입력 기능을 써서 명령 인수나 파일에 남기지 않는다.

~~~bash
docker compose --profile standalone exec -T --user postgres pdfit node /app/dist/server/maintenance-main.js bootstrap
~~~

이전 모듈이 서버의 원본 DB를 다시 덤프하고 지정 계정의 전용 DB에 복원한다. 중단 후 같은 요청을 다시 실행하면 같은 대상 계정으로 이어서 처리한다. 설정까지 보이는지 확인한 뒤 운영 사용자에게 계정을 안내한다. Docker SMB 볼륨을 쓰기 모드로 제공하려면 컨테이너의 PDFit 실행 UID/GID `10000:10000`으로 쓰기가 가능해야 한다.

설치의 로컬 서재를 추가 계정에 연결하려면 설치자가 `pdfit_control`의 `pdfit_auth_user.id`로 계정을 지정한다. 이메일만으로 사용자 신원을 판단할 수 없으므로 권한을 주기 전에 계정 ID를 사용자와 대조한다. 마지막 인수 `write`를 생략하면 읽기 권한을 준다.

~~~bash
docker compose --profile standalone exec -T --user postgres pdfit node /app/dist/server/maintenance-main.js grant-library <account-id> write
~~~

## 데이터 경계

- 설치 제어 DB에는 인증 정보, 마운트 권한, 공유 파일 변경 이력을 기록한다. 서재 메타데이터는 계정별 PostgreSQL DB에 둔다. Docker 데이터 볼륨에서는 각 계정의 `pdfit-accounts/accounts/<계정 식별자>/` 아래에 원본을 위한 `books/`, 표지와 북마크 등을 위한 `assets/`, PDF 캐시를 위한 `cache/`가 있다. 이미 연결된 NAS 등 공유 원본은 제 위치에 두고, 그 파일을 볼 수 있는 계정을 따로 지정한다.
- 서버는 활성 계정마다 메모리 캐시 하나를 만들고 그 계정의 요청이 함께 쓴다. 서재 존재 여부, PDF, OCR 작업 결과, 태그 제안, Drive 토큰을 같은 캐시에 저장한다. 계정 작업공간을 닫으면 메모리 캐시를 비운다.
- 파일 변경은 공통 마운트에 권한이 있는 계정에 반영된다. 제목, 라벨, 표지, 주석은 계정마다 따로 저장한다. 원본이 사라지면 다른 계정의 개인 정보는 기존 경로에 보존하고, 파일은 서재에서 숨긴다. 이름을 바꾸거나 옮긴 파일은 다른 계정에서 새 경로에 나타난다.
- 계정 삭제는 쿠키와 세션을 끊고 그 계정의 DB와 개인 자산을 지운다. 원본 PDF와 이전 전 `books` DB는 보존한다.
- Docker의 PostgreSQL 초기화 및 관리자 작업은 [개별 계정의 관리 경로](../src/server/runtime/maintenance.ts)에서 실행한다. [Free HTTP 진입점](../src/server/index.ts)은 계정별 런타임 DB 역할로 동작한다. 운영 테스트와 복원은 [계정 격리 시험계획](../tests/plans/account-isolation-20261210.md)을 따른다.
