# 학습달력 구간 병합 시험 결과

[시험 계획](../plans/calendar-merge-20261227.md)에 따라 2분 경계와 수동 병합을 확인했다. 개발 서버는 운영 DB와 서재를 공유한다. 소유자 DB에는 `npm run dev:schema`로 `reading_sessions.span_ms`와 `merged_with` 두 열을 추가했다. 기존 기록은 일괄 수정하지 않았다.

## 자동 시험

`aa1857fc`에서 분리한 작업본에서 실행했다. 이후 `20643ac9`에 합칠 때 달력 소스와 시험 파일의 내용이 같은지 대조했다.

| 항목 | 결과 |
| --- | --- |
| `npm run build:pdfit`, `verify:repo`, `verify:import-boundaries` | 통과 |
| `node --test packages/pdfit/tests/calendar.test.mjs` | 16건 통과 |
| `npm run test:release` | PostgreSQL 통합 132건 통과. 단위 693건 통과, 61건 건너뜀, 실패 0건 |
| 달력 문구 | 26개 키마다 12개 언어의 값 확인 |

정확히 120초 쉬면 합치고 120.001초 쉬면 나눈다. 연속해서 자리를 비울 때마다 직전 구간의 끝을 기준으로 삼았다. 시작 시각이 없는 기록은 별도로 남았다.

PostgreSQL에서 수동으로 두 구간을 합친 뒤 65초와 60초짜리 누적 기록을 차례로 다시 보냈다. 다시 조회한 첫 구간은 185초, 하루 합계는 245초였다. 병합을 풀자 120초, 65초, 60초 세 구간으로 돌아왔다. 날짜나 책이 다르거나 사이에 다른 구간이 있으면 서버가 병합을 거절했다.

저장소 공통 번역 검사기는 기존 `DriveLibrary.tsx:66`의 `Google Drive` 표기를 지적했다. 달력에서 쓰는 문구는 `calendarMessages.ts`와 `resource.ts`를 별도로 대조했다.
