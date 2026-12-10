# PDFit Free 계정과 책루트

## 설치와 가입

Free의 첫 화면에는 소개와 로그인 폼이 나온다. 유효한 세션이 있으면 서재가 바로 열린다. 가입에는 이메일 주소와 비밀번호를 사용한다. 비밀번호 변경, 로그아웃과 탈퇴는 설정의 첫 탭인 **계정**에서 관리한다.

Docker의 기본 접속 주소는 루프백이다. HTTPS 프록시를 사용한다면 `PDFIT_AUTH_ORIGIN`을 브라우저에서 열 주소로 지정한다. 일반 계정의 AI 서버는 `PDFIT_AI_ALLOWED_ORIGINS`에서 쉼표로 구분해 허용할 수 있다.

## 책루트와 계정루트

책루트는 설치자가 고른 실제 저장 위치다. Compose에서 `PDFIT_BOOKS_VOLUME`에 외부 Docker 볼륨 이름을 주거나 `PDFIT_BOOKS_SOURCE`에 호스트 디렉터리의 절대 경로를 준다. 볼륨 안에서 특정 하위 폴더를 책루트로 쓰려면 `PDFIT_BOOKS_SUBPATH`를 지정한다. 값을 비우면 마운트한 볼륨 또는 호스트 디렉터리 전체가 책루트다. PDFit 컨테이너는 책루트에 파일을 쓸 수 있어야 한다.

계정루트는 책루트의 `pdfit_a_<계정 식별자>/`다. PDF 원본, 하위 폴더, 업로드 임시 파일은 계정루트를 사용한다. 화면의 폴더 이름은 `PDFIT_BOOKS_ROOT_NAME`에서 정한다. 이 이름은 컨테이너 경로와 별개다. 표지, 북마크 이미지, OCR, 음성 파일과 디스크 캐시는 같은 책 볼륨의 `.pdfit-data/<계정 식별자>/`에 있다. PostgreSQL과 이관 기록은 설치의 데이터 볼륨에 있다.

## 이전 버전에서 이동

1. 계정 DB와 설치 제어 DB를 백업한다. 기존 PDF 편집과 파일 이동이 끝났는지 확인한다. 외부에서 책루트 파일을 수정하는 작업도 멈춘다.
2. 이전 버전의 데이터 볼륨과 책 볼륨을 연결하고 `PDFIT_MIGRATE_BOOK_ROOT=1`로 `npm run deploy:standalone`을 한 번 실행한다. 새 앱은 이관과 검증이 끝난 뒤 요청을 받는다.
3. 이전에 설치자가 책루트 전체를 사용했다면 그 책과 하위 폴더가 설치자 계정루트로 이동한다. 각 계정이 이전 데이터 볼륨에 저장한 원본과 자산은 새 위치에 복사한 뒤 검증한다. 동일 경로에 서로 다른 데이터가 있으면 중단한다. 이관 기록을 남겨 중단 후 같은 구성으로 재실행할 수 있다.
4. 계정별 PDF와 메타데이터를 확인한 뒤 이전 데이터 볼륨의 복사본을 백업으로 정리한다. 이전 바이너리로 돌아가려면 기존 책루트 구조와 제어 DB를 먼저 복원한다.

계정 DB가 없던 버전에서 이전하려면 설치자 계정을 먼저 초기화한다. 운영 터미널에서 아래 명령에 JSON을 표준 입력으로 넘긴다. `email`은 설치자 이메일, `password`는 최초 비밀번호, `migrate`는 기존 서재를 이전할 때 `true`다. 비밀번호는 터미널의 보안 입력을 써서 명령 인수나 파일에 남기지 않는다.

~~~bash
docker compose --profile standalone exec -T --user root pdfit \
  setpriv --reuid=postgres --regid=pdfit --clear-groups --no-new-privs \
    --bounding-set=-all,+fowner --inh-caps=-all,+fowner --ambient-caps=-all,+fowner \
    node /app/dist/server/maintenance-main.js bootstrap
~~~

이 명령은 원본 `books` DB를 지정 계정의 전용 DB에 복원한다. 설치자가 소유하게 될 책과 생성 자산도 계정루트에 맞춰 옮긴다. 원본 `books` DB는 그대로 보관한다.

## 데이터 경계

- 계정 DB에는 태그, 읽기 위치, 즐겨찾기, 북마크 등이 들어 있다. 이관 때 계정루트 아래의 상대 경로가 유지되므로 책과 메타데이터가 계속 연결된다.
- 서버는 활성 계정마다 메모리 캐시 하나를 쓴다. 계정 작업공간을 닫으면 캐시를 비운다.
- 계정 삭제는 세션과 계정 DB, 생성 자산을 정리한다. 책 볼륨에 있는 PDF 원본은 보존한다.
- 이관은 [책루트 초기화](../src/server/runtime/bookRootLayout.ts)와 [파일 검증과 이동](../src/server/runtime/bookRootMigration.ts)에서 처리한다. [계정 경로 조회](../src/server/accounts/registry.ts)가 계정루트와 자산 경로를 정한다.
