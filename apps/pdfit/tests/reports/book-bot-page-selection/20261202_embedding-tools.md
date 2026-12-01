# Bot이 검색 도구를 호출할 때만 임베딩 검색을 실행한다

2026-12-02에 운영 중인 Free 컨테이너 `pdfit-pdfit-1`에서 배포된 `answerBookQuestion`을 실행했다. 모델 응답과 검색 함수는 테스트 대역으로 지정했다. 세 경우 모두 같은 사용자 질문으로 시작했다.

| 모델이 선택한 동작 | 모델 요청 | 검색 함수 호출 |
| --- | ---: | ---: |
| 직접 답변 | 1회 | 0회 |
| `search_current_book` | 2회 | 1회 |
| `search_library_book` | 2회 | 1회 |

첫 요청의 메시지 역할은 `system`과 `user`였다. 두 검색 사례에서는 모델이 지정한 검색어 `specific passage`가 해당 책의 검색 함수에 전달됐다. 검색 결과는 다음 모델 요청에서 같은 호출 ID의 `tool` 메시지로 들어갔다.

운영 앱은 이 검색 함수를 [임베딩 서비스](../../../../../packages/pdfit/src/server/embedding/service.ts)에 연결한다. 컨테이너 상태는 `healthy`, Free의 `/health`는 HTTP 200이었다. [Bot 회귀 테스트](../../ai-model-timeout.test.mjs) 25개가 통과했다.
