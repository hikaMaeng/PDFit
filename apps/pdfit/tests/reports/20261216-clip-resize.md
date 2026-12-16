# 클립 목록 크기 조절

Free의 [뷰어](https://pdfit.neurondev.net/viewer/)에서 Google Chrome 확장(Browser Use)으로 빈 클립 목록을 열었다. 배포 전에는 제목 표시줄에 새로고침과 닫기 버튼만 있었다. 캡처 안내 아래에 크기 조절 핸들이 없었고 접근성 트리에도 해당 버튼이 없었다.

## 격리 검사

[클립 팝업 시험](../../../../packages/pdfit/tests/viewer-clip-popup.test.mjs)은 크기 조절 중 왼쪽 위 위치가 바뀌지 않는지, 좁은 화면에서도 핸들이 안에 남는지 검사한다. 다른 책과 목차의 설정도 확인한다. 주석 좌표, 팝업 글꼴과 갱신, PDFGPU, 펼침 쪽 시험을 합쳐 31건 모두 통과했다.

저장소 전체 검사(`verify:repo`)는 기존 `src/common/protocol/study-comic/batch.ts` 3행의 `../../outlines/preface.js` 참조에서 중단됐다.

## 배포 후 확인 항목

같은 책에서 오른쪽 아래 핸들을 드래그하고 방향키로 크기를 조절한다. 제목 표시줄로 옮긴 뒤 닫았다 다시 열어 위치와 크기를 확인한다. 캡처 모드와 PDF 배율은 그대로여야 한다.
