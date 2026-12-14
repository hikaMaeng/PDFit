# Free 뷰어 봇 MCP 시험

[사용 방법](../../docs/viewer-mcp.md)과 [Chrome 시험 절차](../../../../docs/08-verification-and-evidence.md)를 따른다.

별도 Compose 프로젝트에 빈 서재를 배포한다. 시험 계정에 PDF 한 권을 준비하고 컨테이너에서 `node /tmp/mcp-fixture.mjs`로 [시험 서버](../mcp-fixture.mjs)를 실행한다. 시험 모델 주소는 `http://127.0.0.1:18713/v1`, 모델 이름은 `test`다.

1. 실제 Chrome에서 AI 서버 옆 MCP 탭을 연다. 서버 주소 `http://127.0.0.1:18713/mcp`로 연결하면 두 도구 모두 꺼져 있어야 한다.
2. `lookup_code`만 켜고 페이지와 도구 목록을 새로고침한다. 선택 수가 1이어야 한다.
3. PDF 뷰어의 Bot에서 A7을 조회한다. 호출 기록의 인자와 응답, 답변의 `violet-731`을 확인한다. 시험 모델은 선택한 MCP 도구가 정확히 하나일 때만 호출을 요청한다.
4. 서버를 끄고 다시 질문한다. 이전 선택을 유지하되 새 호출이 없어야 한다.
5. 잘못된 경로로 수정하면 오류가 나타나야 한다. 원래 주소로 이름을 바꾼 뒤 삭제하고 빈 목록을 확인한다.

빌드 후 `node --test apps/pdfit/tests/viewer-mcp.test.mjs`로 프로토콜, 토큰 보존 조건, 권한 변경과 모델 입력 한도를 검사한다.
