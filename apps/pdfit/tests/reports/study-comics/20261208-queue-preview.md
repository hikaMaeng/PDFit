# 학습 만화 작업큐 결과 미리보기

[시험 계획](https://github.com/hikaMaeng/PDFit/blob/725b9ed31b09885f85dd706e035bd05c66a6605b/apps/pdfit/tests/plans/study-comics-20261207.md) · [사용 방법](https://github.com/hikaMaeng/PDFit/blob/725b9ed31b09885f85dd706e035bd05c66a6605b/apps/pdfit/docs/study-comics.md)

## 빌드와 회귀 시험

Free 공식 빌드와 산출물 검사를 통과했다. 학습 만화 단위 시험은 15건, 모델 요청 정책 시험은 4건, 격리 PostgreSQL 17.10 시험은 56건이 통과했다.

PostgreSQL 시험에서 다음 결과를 확인했다.

- 생성 중인 요약은 조회할 수 없었다. 다섯 글 단계가 완료된 뒤 각 작업 ID로 읽은 본문은 단계 편집기의 저장본과 일치했다.
- 전체 만화가 미완성인 상태에서 완료한 두 번째 컷의 PNG와 말풍선 좌표, 대사를 읽었다. 취소한 컷은 그림 조회가 404였다.
- 같은 절을 다시 완성해 이전 그림이 정리되자 예전 원화와 말풍선 그림은 404였다. 이전 요약 본문은 다시 읽혔다.
- 재작업한 만화의 작업 목록을 다시 열 때 복사해 둔 요약도 조회됐다.

패키지 경계 검사와 새 문구 세 개의 12개 언어 리소스 검사를 통과했다. 공용 i18n 스킬 검사기는 이 저장소가 쓰지 않는 `apps/<service>/assets/i18n` 경로를 요구해 실패했다. 문구 검사는 Free 빌드에서 쓰는 `studyMessages`로 실행했다.

## Free 배포와 Chrome 확인

`origin/main`의 `7a618f28`을 `npm run deploy:standalone`으로 배포했다. 기존 만화 작업이 대기·실행 0건이 된 뒤 시작했다. `pdfit-pdfit-1`은 healthy였고 `127.0.0.1:15203/health`는 HTTP 200이었다. 서재에서 PDF 791권과 폴더 5개를 읽었다.

실제 Google Chrome의 《생성형 AI의 구조》에서 3장 완성본을 열었다. **단계별 재작업 → 학습 만화 작업**에 글 5개, 원화 6개, 말풍선 6개가 나왔다. 다섯 글 단계의 결과를 각각 열어 읽었다. 요약에는 근거 쪽이, 콘티에는 컷 여섯 개의 장면과 대사가 보였다.

두 번째 그림 행에서 Enter를 눌러 1024×1024 원화를 열었다. 같은 컷의 말풍선 행에서는 아스나의 대사 두 줄이 그림과 함께 나왔다. 모달 크기는 442×558 CSS 픽셀이었다. Esc와 닫기 버튼 모두 처음 누른 행으로 초점을 돌려줬다. 화면 관찰 기록은 `test/20261208/comic-queue-preview/chrome-trace.txt`에 있다.
