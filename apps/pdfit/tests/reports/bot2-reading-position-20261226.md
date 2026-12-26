# 뷰어 Bot 읽기 위치 액션 시험 보고 (2026-12-26)

[계획](../plans/bot2-reading-position-20261226.md)의 P1~P3을 개발 서버와 실제 Google Chrome에서 통과했다. 모델은 apibond의 `qwen4-35b`다. 운영에는 배포하지 않았다.

## 실증 결과

| 번호 | 시킨 일 | Bot이 호출한 액션 | 확인한 값 | 판정 |
| --- | --- | --- | --- | --- |
| P2 | 열린 책 `AI NOW`의 읽기 위치를 20쪽으로 변경 | `discover_actions`, `library.set_reading_progress` | 화면이 20쪽으로 이동, `viewer_state` page 20, 새로고침 뒤 20쪽 | 통과 |
| P1 | 열린 책의 저장 위치 조회 | `library.reading_progress` | 20쪽 답변, 화면과 같음 | 통과 |
| P3 | 열지 않은 `파이썬과 비교하며 배우는 러스트 프로그래밍`을 조회하고 45쪽으로 변경 | `library.reading_progress`, `library.set_reading_progress`, `library.reading_progress` | 41쪽에서 45쪽, 확대율 1·보기 방식 `single` 유지, 뷰어로 열면 45쪽 | 통과 |

## 자동 시험

`npm run test:bot2` 32개 통과, 실패 0.

## 데이터

개발 서버는 운영 DB를 쓴다. 시험이 끝난 뒤 `AI NOW`는 1쪽(scrollTop 0), 러스트 책은 41쪽(scrollTop 35797.22265625)으로 되돌렸고 `GET /api/viewer-state`로 확인했다.

`AI NOW`의 저장 위치는 작업을 멈추기 전에 17쪽(scrollTop 12686.111328125)이었고 재개했을 때는 1쪽이었다. 그사이 바꾼 주체는 확인하지 못했다. 재개 뒤의 값인 1쪽으로 되돌렸다.

시험하면서 만든 Bot 대화 2개는 계정에 남아 있다.
