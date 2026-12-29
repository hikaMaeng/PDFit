# 책 삭제와 이름 변경 뒤 서재 정리

책을 삭제하면 파일 작업이 끝날 때까지 목록에서만 숨긴다. 삭제를 확정하면 관련 행을 지우고 청크와 낭독 음성을 정리 대기열에 넣는다. 원본이 바뀌어 삭제를 취소하면 기존 공유 연결을 유지한다.

책 이름이나 폴더를 바꾸면 진도, 태그, 즐겨찾기, 주석, 클립, 독서 기록과 계획도 새 경로를 따른다. 청크가 온전하고 목적지가 비어 있으면 옮겨서 다시 검사한다. 청크를 읽는 중이면 정리를 미룬다. 개발 PC와 운영 서버는 각자 자기 캐시만 처리한다.

`library_retired_paths`에는 이전 경로별로 마지막 작업을 한 건씩 남긴다. 뒤늦게 도착한 저장 요청을 거절할 때 사용하므로 직접 비우지 않는다. 삭제한 책의 독서 기록과 계획은 달력에 남고, 같은 이름으로 새 책을 등록해도 이어지지 않는다.

## 기존 데이터 점검

빌드된 저장소 루트에서 설치 서버와 같은 환경 변수로 실행한다. PostgreSQL이 있는 호스트에서 `BOOKS_ROOT`, `BOOKS_ROOT_NAME`, `PDFIT_ACCOUNT_DATA`, `PDFIT_GENERATED_ROOT`와 PostgreSQL 연결 설정을 확인한다. 최신 계정 스키마와 해당 계정의 원본·생성 파일 경로가 필요하다.

1. 아래 명령으로 준비된 모든 계정을 점검한다. 이 단계에서는 파일과 DB를 바꾸지 않는다. 특정 계정만 점검하려면 `--all`을 결과의 `database` 값으로 바꾼다.

   ```sh
   node apps/pdfit/dist/server/cleanup-main.js --all
   ```

2. 계정마다 한 줄씩 출력되는 JSON을 확인한다.

   | 항목 | 의미 |
   | --- | --- |
   | `chunks.files`, `chunks.bytes` | 책이 없는 경로에 남은 청크 PDF, 설명 파일과 목록 파일 수 및 용량 |
   | `chunks.protectedBooks`, `chunks.skipped` | 서재 또는 진행 중인 작업이 참조하는 경로 수와 소유권을 확인하지 못한 항목 수 |
   | `staleStatus` | 책 이름이 달라 재검사가 필요한 청크 상태 행 수 |
   | `embeddings`, `bookstore`, `audio` | 원문이 없는 임베딩 원본·작업·벡터, 쓰지 않는 서점 링크와 음성 |
   | `metadata.candidates`, `metadata.removed` | 실제 PDF와 유효한 책 등록이 모두 없는 경로 수와 그중 정리한 경로 수 |

3. 개인 기록을 정리할 때는 먼저 `node apps/pdfit/dist/server/cleanup-main.js --all --include-metadata`로 `metadata.paths`에 표시되는 폴더와 파일명을 확인한다. 적용 전 DB와 서재를 백업한다. NAS가 정상 연결돼 있고 올바른 계정 폴더에서 PDF를 읽을 수 있는지 확인한다. PDFit 서버와 같은 DB를 사용하는 개발 서버를 중지하고 PostgreSQL은 유지한다. 다른 접속이나 미완료 파일 작업, 페이지 편집이 있으면 적용을 거절한다.

4. 재생성 가능한 데이터만 정리하려면 다음 명령을 쓴다.

   ```sh
   node apps/pdfit/dist/server/cleanup-main.js --all --apply
   ```

5. 과거에 남은 진도, 태그, 즐겨찾기, 클립, 주석, 뷰어 상태, 목차와 빈 책 등록도 지우려면 다음 명령을 쓴다. 대상 계정을 한 번 더 확인한다. 달력 기록은 원래 경로에서 분리한다. 등록 정보가 없는 자료를 복구하거나 가져올 예정이라면 이 옵션은 보류한다.

   ```sh
   node apps/pdfit/dist/server/cleanup-main.js --all --apply --include-metadata
   ```

6. 1번 명령으로 다시 점검한다. 빈 등록을 제거하면서 추가 청크가 정리될 수 있어 적용 전후의 수치가 달라질 수 있다. 오류로 중단되면 이미 처리한 파일과 계정은 그대로 남는다. 원인을 바로잡은 뒤 다시 실행한다. 클립 이미지 등 대기열에 들어간 파일은 서버를 다시 시작하면 처리한다.

`__chunk`에 PDFit의 소유권 표시가 없으면 정리를 중단한다. 링크를 따라가지 않으며, 형식을 알 수 없거나 저장 후 바뀐 파일은 남긴다. 원본 PDF를 삭제하지 않는다. 같은 경로를 이미 새 책이 쓰는 경우 이전 기록의 소유자를 추측해 지우지 않는다.

## 개발 PC의 청크만 정리

개발 서버를 중지하고 [개발 설정](15-development-server.md)을 확인한다. `PDFIT_BACKGROUND_TASKS=off`와 별도의 `PDFIT_GENERATED_ROOT`가 필요하다. 셸에 같은 이름의 환경 변수가 남아 있으면 먼저 확인한다.

```sh
node --env-file=.dev/dev.env apps/pdfit/dist/server/cleanup-main.js --all --dev-cache
node --env-file=.dev/dev.env apps/pdfit/dist/server/cleanup-main.js --all --dev-cache --apply
```

첫 명령으로 점검하고 두 번째 명령으로 개발 캐시만 정리한다. 개발 모드에서는 DB를 조회만 하며 `--include-metadata`를 함께 쓸 수 없다.
