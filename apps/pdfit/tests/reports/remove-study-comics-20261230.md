# 학습 만화 제거 시험 결과

2026년 12월 30일, [시험 계획](../plans/remove-study-comics-20261230.md)에 따라 `main`의 `499fbc9e`를 검사했다. 별도 작업 트리에서 `npm run dev -- --no-build`로 [개발 서버](http://127.0.0.1:15293)를 실행했다. 운영 배포와 운영 DB 삭제는 하지 않았다. 화면 관찰 기록과 검사 결과는 로컬 `test/20261230/remove-comics-499fbc9e/`에 보관했다.

## Chrome에서 확인한 동작

Google Chrome 확장 Browser Use로 본체와 뷰어를 열었다. 처음에는 AI 서버 탭에서 번역을 읽지 못해 화면이 멈췄다. 만화 번역에 섞여 있던 공용 설정 문구 17개를 AI 서버 번역으로 옮기고 다시 빌드했다.

| 화면 | 수정 후 결과 |
| --- | --- |
| `settings?tab=education` | 계정 탭이 열렸다. AI 서버, 추론 정책, MCP, 마이크 탭까지 다섯 개가 보였다. |
| AI 서버 | 새로고침 후 기본 OCR, TTS, 이미지 생성 모델 항목이 보였다. 나머지 설정 탭도 열렸다. |
| 메인과 LLM 태그 | 학습달력과 사서, 22권이 등록된 태그의 책 목록과 새로고침 버튼을 확인했다. 만화 생성 버튼과 대기열 표시는 없었다. |
| 《생성형 AI의 구조》 71쪽 | 목차에 현재 페이지 설정과 편집 버튼이 남았다. 편집 화면에서 항목 삭제와 추가, 취소와 저장을 확인했다. 저장하지 않고 취소한 뒤 닫았다가 다시 열었다. 목차 행과 하단에 만화 버튼이 없었고 제작 창이나 대기열도 뜨지 않았다. |

수정 후 두 탭의 새 콘솔 오류는 0건이었다. 원격 DB를 쓰는 개발 서버에서 공유함은 불러오지 못했다. 서버에는 `GET /book-sharing/library` 404가 남았다. [서버 설정](../../src/server/index.ts)은 원격 DB를 쓸 때 공유 모듈을 연결하지 않는다. Chrome 네트워크 요청 목록은 수집하지 못했다. 시험 탭 두 개를 닫고 임시 개발 서버를 종료했다.

## 코드와 데이터베이스

- 뷰어 봇 액션 188개와 사서 액션 124개에서 `study.*`와 `viewer.comic_open`이 사라졌다. 본체와 세 패키지의 빌드 결과에서 전용 API와 작업 이름, ComicAI, 학습 만화 문구를 찾지 못했다.
- `node --test apps/pdfit/tests/account-isolation/settings.test.mjs`로 임시 PostgreSQL에 계정 두 개를 만들었다. 신규 계정의 전용 테이블은 0개였다. 공용 DB와 외부 뷰가 참조하는 계정 DB에서는 [삭제 SQL](../../../../scripts/migrations/remove-study-comics.sql)을 거절했다. 뷰를 제거한 뒤 두 번 실행하자 전용 테이블은 13개에서 0개로 줄었다. 책 테이블과 두 계정의 AI·MCP 설정은 유지됐다.
- `npm run test:release` 단위 시험은 680건 통과, 76건 건너뜀, 실패 0건이다. 별도 Docker PostgreSQL 17.12 시험은 35개 파일에서 147건을 모두 통과했다. 임시 DB 컨테이너는 시험 종료 후 사라졌다.
- `node scripts/dev-finish.mjs`와 `node scripts/dev-finish.mjs --check`에서 `DEV_VERIFIED`를 확인했다. 다른 세션이 동시에 수정하던 표지 코드는 이 리비전에 들어 있지 않다.
