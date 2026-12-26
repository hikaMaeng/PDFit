# 실물 표지 파일이 없을 때의 표지 시험 결과

2026년 12월 26일에 [시험 계획](../plans/cover-stand-in-20261226.md)대로 확인했다. 브라우저는 Claude in Chrome 확장에 연결한 Google Chrome이다. 화면에서 읽은 값과 캡처는 `test/20261226/cover-stand-in/`에 있다.

## 원인

개발 서버의 `/folder/AI`에서 109권 중 97권이 `404 {"state":"missing"}`이었다. `/api/covers`의 표지 목록과 대조하니 고른 실물 표지가 있는 97권이 모두 404였고, 없는 12권은 모두 200이었다.

표지 기록은 데이터베이스(`reader_covers`)에 저장해 운영과 같이 쓰지만 이미지 파일은 저장한 설치의 `<thumbnailRoot>/covers`에만 있다. 개발 PC의 `.dev/generated`에는 `covers` 폴더가 없었다. 썸네일 라우트는 기록만 보고 파일을 보내다 실패하면 첫 쪽으로 넘어가지 않고 `missing`을 돌려줬다. 404 응답의 `Content-Type`이 `image/jpeg`와 `image/png`였던 것도 표지 파일 전송 경로를 탔다는 흔적이다.

처음에 살펴본 `resolve`의 `missing` 분기와 `PDFIT_BACKGROUND_TASKS=off`는 원인이 아니었다. 표지를 고르지 않은 책은 개발 서버에서 첫 쪽 썸네일이 정상으로 만들어졌다.

## 결과

| 확인 항목 | 결과 |
| --- | --- |
| 새 시험, 수정 전 빌드 | 실패(`404 !== 200`) |
| `real-covers`, `library-file-operations`, `background-tasks` 시험 | 통과 27, 건너뜀 1, 실패 0 |
| 운영 `/folder/AI`(수정 배포 전 상태) | 109권 모두 200. 고른 표지 97권 포함 |
| 개발 서버 `/folder/AI`, 수정 뒤 첫 확인 | 200 21건, 202 88건 |
| 개발 서버 `/folder/AI`, 렌더링 뒤 | 109권 모두 200, 화면에 첫 쪽 표시 |
| 학습달력 12월 26일 상세보기 | 11권 중 10권 표시 |

상세보기의 남은 1권은 `_사서시험3/librarian-test-c2.pdf`다. 그 폴더의 파일 목록이 비어 있어 `missing`이 맞는 응답이다.

## 확인하지 않은 것

수정한 코드는 운영에 배포하지 않았다. 운영에는 표지 파일이 있어 지금도 증상이 없다. 개발 서버에서 고른 실물 표지 자체를 보려면 Helios의 파일이 필요하며 이번에는 옮기지 않았다.

## 자동 시험

`npm run test:release`가 통과했다. 통합 시험은 131건 통과, 실패 0이고 단위 시험은 750건 중 통과 690, 건너뜀 60, 실패 0이다. `npm run verify:pdfit`도 통과했다.

