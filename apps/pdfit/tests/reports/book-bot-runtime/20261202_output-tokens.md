# PDFit Bot의 출력 토큰 제한 제거

이전 Bot은 모델에 답변을 요청할 때마다 `max_tokens: 4096`을 보냈다. 질문에 쓸 자료를 고르는 요청과 대화 요약 요청에도 각각 2,048, 3,072를 지정했다.

수정 후에는 세 종류의 요청에서 출력 토큰 필드를 생략한다. 입력을 구성할 때는 여전히 답변을 쓸 공간을 남긴다. [요청 생성 코드](../../../../../packages/pdfit/src/server/book-bot/answer.ts)

운영 Free 컨테이너에서 Bot 함수를 실행하고 모델 대역이 받은 JSON을 살폈다. 첫 요청과 검색 도구가 결과를 돌려준 뒤의 두 번째 요청 모두 `max_tokens`와 `max_completion_tokens`를 생략했다. [회귀 테스트](../../ai-model-timeout.test.mjs) 25개와 `verify:repo`가 통과했다.

Free 배포에는 108초가 걸렸다. Docker 상태는 `healthy`였고, 루프백과 LAN의 15203 포트에서 `/health`는 모두 HTTP 200을 반환했다.

호스트에서 빌드한 Bot과 Free의 HTTP 클라이언트를 사용해 등록된 Qwen 백엔드 `qwen36-35b:x2`에 직접 요청했다. 합성 데이터 800줄을 옮겨 쓰는 시험에서 첫 줄과 마지막 줄을 모두 받았다. 모델 호출은 1회였고, 최종 답변은 16,691자였다. PDFit의 Qwen 토크나이저로 센 답변 길이는 7,091토큰이었다.

운영 게이트웨이 경유 시험에서는 응답 헤더를 받지 못했다. 당시 게이트웨이의 `/healthz`는 `event_servers_observed: 0`을 반환했다. 장문 실측값은 백엔드 직접 호출에서 얻었다.
