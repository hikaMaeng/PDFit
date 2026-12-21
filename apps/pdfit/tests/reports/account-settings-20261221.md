# Free 계정별 설정 검증

[시험 계획](../plans/account-settings-20261221.md)에 따라 2026년 12월 21일에 검사했다.

## 격리 시험

`apps/pdfit/tests/account-isolation/settings.test.mjs`에서 PostgreSQL 계정 DB 두 개에 같은 ID로 AI 서버와 모델을 저장했다. 저장소를 다시 열자 계정마다 지정한 LLM과 OCR 모델, 인증 헤더, 동시 요청 수와 제한 시간이 복원됐다. 한쪽의 인증 헤더와 요청 제한을 바꾸고 MCP 연결을 삭제한 뒤에도 다른 쪽의 값은 그대로였다. 시험용 PostgreSQL 컨테이너 한 개는 종료 후 삭제했다.

`packages/pdfit/tests/account-preferences.test.mjs`와 제스처, 두 쪽 보기, 팝업 관련 시험 33건이 통과했다. 공용 값과 다른 계정의 값을 함께 둔 상태에서 로그인 직후의 설정과 저장 위치를 비교했다. 다른 계정의 변경 알림은 무시했고 같은 계정의 언어 변경은 화면 방향에도 반영됐다.

Free 빌드, LLM 요청 검사와 시험 7건, 프런트엔드 타입 검사, 패키지 의존성 경계, 릴리스 계약과 Free 산출물 검사를 통과했다. `verify:repo`는 Free 0.6.0과 호스팅 패키지 0.4.32의 버전 차이로 중단됐다. 두 비공개 저장소의 원격 main도 0.4.32다.
