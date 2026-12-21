# 공유함 PDF 열기 시험

2026년 12월 21일, Free 0.6.0 운영 도메인 `https://pdfit.neurondev.net`에 로그인한 수신자 계정으로 시험했다.

## 배포 전

Google Chrome 확장에서 Browser Use로 **공유함 → 보낸 사람 → 책 제목**을 눌렀다. 표지는 보였지만 뷰어에는 PDF 연결 오류와 전체 문서 열기 오류가 함께 나타났다. 뷰어의 쪽수는 0/0이었다. 프록시 기록에서 버전 조회는 200, 미리보기와 PDF 본문 요청은 모두 409였다.

SMB 사본은 5,680,316바이트였다. SHA-256은 공유 당시 값과 일치했다. 실제 수정 시각은 서재 DB보다 1초 늦었다. 서버는 DB 시각으로 계산한 버전을 파일과 대조하다가 읽기를 거부했다.

## 격리 시험

`apps/pdfit/tests/account-isolation/book-sharing.test.mjs`에서 쓰기 핸들을 닫을 때 수정 시각이 바뀌도록 설정했다. 새 사본은 최종 시각으로 등록됐다. 기존 사본의 DB 시각을 1초 앞당긴 뒤 동시에 두 번 열자 실제 파일과 같은 버전이 나왔다. 공유 권한 ID와 읽던 쪽은 유지됐다. 같은 크기의 다른 내용으로 바꾸거나 페이지 편집 기록을 추가한 경우에는 DB 시각이 그대로였다.

공유 시험 1건과 브라우저 캐시 시험 5건이 통과했다. Free 빌드와 산출물 검사, 릴리스 계약 검사, LLM 요청 시험 7건도 통과했다.

## 운영 결과

수정 커밋 `b60a81c8`을 원격 main에 푸시했다. 다른 작업과 분리한 작업 트리에서 `npm ci`와 `npm run deploy:standalone`을 실행했다. 컨테이너 `pdfit-pdfit-1`의 이미지 ID는 `c5962e0cb752`이고 Docker 상태는 `healthy`였다. 컨테이너의 `book-sharing/copies.js`와 `runtime/workspace.js`는 각각 배포용 빌드와 SHA-256이 같았다.

Google Chrome에서 오류가 뜬 탭을 새로고침하자 23쪽 중 첫 쪽이 열렸다. 공유함 목록을 새로고침하고 같은 책 제목을 다시 눌렀다. 두 번 모두 WebGPU 뷰어에 `Quality: detail · Pages: 1 / 23 · 100%`가 표시됐다. 배포 직후 미리보기와 본문 요청은 모두 200이었다. 운영 도메인과 `http://127.0.0.1:15203`의 `/health`는 모두 `ok: true`였다.

배포 전후 수신 사본 7건의 공유 ID, 책 ID, 경로, 크기, 등록 시각, 해시를 대조했다. 모두 같았다. 신고된 책 한 권의 DB 수정 시각만 1초 늦춰졌고 SMB 파일의 SHA-256은 그대로였다. 운영 시험에서는 새로 공유하거나 책을 편집하지 않았다. 화면 기록은 로컬 `test/20261221/shared-inbox-pdf/`에 보관했다.

공유 시험을 두 번 실행했고 각 실행이 끝나면 시험 코드가 임시 PostgreSQL 컨테이너와 익명 볼륨을 제거했다. 배포용 작업 트리 1개를 정리했다. 이번 수정에서 만든 로컬·원격 기능 브랜치는 없다.

## 별도 검사

`npm run verify:repo`는 Free와 Pro의 기존 버전 차이로 중단됐다. 두 Pro 저장소는 각각 원격 main과 분기돼 있어 병합하지 않았다. 배포용 작업 트리의 구조 검사에서는 기존 패키지 구성과 프로토콜 폴더 형식을 지적했다.

```text
check name=pair:pdfit status=violation detail=missing-packages/pdfit_domain
check name=protocol-structure status=violation detail=protocol-folder-shape
```
