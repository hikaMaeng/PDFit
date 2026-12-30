# Display 창에서 쪽 배치와 배율을 바꾼 결과

[개발 뷰어](http://127.0.0.1:15293/viewer/AI/핸즈온%20LLM.pdf)에서 서재의 460쪽 PDF를 열었다. Google Chrome 확장에 연결한 Browser Use로 [시험 계획](../plans/viewer-display-20261230.md)을 실행했다. PDFit 0.7.11의 `54d3dd4a`에 화면 설정 변경을 더한 빌드를 `npm run dev -- --no-build`로 실행했다.

| 조작 | Chrome에서 확인한 결과 |
| --- | --- |
| Display 열기 | Image 왼쪽에 버튼이 하나 보였다. 화면 설정 창에는 쪽 배치와 스크롤, 화면 맞춤, 배율이 세 줄로 나뉘었다. |
| Cover와 Scroll을 켰다가 끄기 | 창이 열린 채로 두 항목의 선택 표시가 각각 바뀌었다. 한 쪽 보기에서 Cover가 사라지고 두 쪽 보기에서 다시 나타났다. |
| 한 쪽 보기에서 Fit Width, Fit Height 선택 | 배율이 각각 263%, 125%로 바뀌었다. |
| 110 입력 후 Enter, Zoom +, Zoom − | 110%에서 121%로 확대됐다가 110%로 돌아왔다. |
| 제목 줄 끌기, Esc, 다시 열기 | 창이 이동했다. 다시 열었을 때 한 쪽 보기와 110%가 유지됐다. 닫기 버튼과 바깥 클릭으로도 닫혔다. |
| Image 열기 | 초기화, 색상 반전, 기울임 보정, 밝기와 배경색이 보였다. |

처음 열었던 1쪽에서 두 쪽 보기, 표지 따로 보기 끔, 연속 스크롤 끔, 100%로 복원했다. 탭의 콘솔에는 오류와 경고가 없었다. 이동 후 화면 캡처가 한 번 시간 초과로 끝나 같은 탭에서 다시 찍었다. 화면 기록은 `test/20261230/viewer-display/display-final.jpg`와 `moved.jpg`에 있다.

## 자동 시험

`npm run verify:repo`와 `npm run test:release`가 통과했다. 단위 시험은 897개 통과, 83개 건너뜀, 실패 0개였다. Docker의 PostgreSQL 17.12에서 통합 시험 179개가 모두 통과했다. 시험 뒤 임시 컨테이너와 볼륨이 사라졌다. 실행 기록은 `test/20261230/viewer-display/release-final.log`에 있다.

별도 번역 검사에서는 변경 전과 같은 `DriveLibrary.tsx` 72행의 Google Drive 고정 문구 한 건이 남았다. 빌드에서 화면 설정 제목을 12개 언어로 확인했다.
