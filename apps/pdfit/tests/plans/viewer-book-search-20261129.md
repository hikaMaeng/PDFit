# 뷰어에서 이 책 검색 검증

작성일 2026-11-29

## 환경과 준비

Free Docker와 PostgreSQL 17을 운영 서재와 분리한다. 테스트 서재의 `SearchFixture`와 `SearchDecoy` 폴더에 이름이 같은 5페이지 PDF `Same.pdf`를 한 권씩 둔다. 테스트는 여기에 검색용 목차, OCR, 클립, 코멘트, 봇 대화를 저장한다.

별도 Compose 프로젝트 이름과 포트, 책·데이터·북마크 경로를 지정해 `npm run deploy:standalone`을 실행한다. `/health`가 200을 반환한 뒤 실행한다. `PDFIT_TEST_ORIGIN`은 테스트 주소, `PDFIT_TEST_CONTAINER`는 테스트 컨테이너 이름이다. 설치된 Chrome은 `PDFIT_TEST_CHROMIUM_PATH`로 넘길 수 있다.

```powershell
node apps/pdfit/tests/viewer-book-search-browser.mjs
```

## 절차와 통과 조건

1. 대상 책에서만 각 키워드 결과를 1건 반환한다. 다른 폴더에서 이름이 같은 책의 목차, OCR, 코멘트, 봇 대화는 제외한다. 라이브러리 목차 검색에서는 두 책이 모두 나타난다.
2. **이 책에서 검색** 버튼이 **목차** 바로 앞에 있다. 팝업을 열기만 했을 때는 조회하지 않는다. 검색어 입력과 Enter로 현재 탭을 조회한다. 목차와 페이지 OCR 결과를 클릭하면 같은 뷰어의 페이지 번호가 바뀐다.
3. 클립 OCR과 클립 메모 결과는 해당 클립 미리보기를 연다. 코멘트 결과는 해당 UUID의 코멘트를 팝업에 표시한다.
4. 봇 탭은 세션 제목, 질문, 답변에 일치하며 같은 세션을 한 건으로 표시한다. 제어 문구가 들어간 답변은 검색 결과와 열린 대화에서 제외한다. 결과를 누르면 저장된 세션이 Bot 패널에 열린다.
5. 의미 검색 요청에 현재 책을 보내며 모델을 설정하지 않았을 때 안내를 표시한다. 390px 화면에서 탭을 이동할 수 있고 빈 결과가 보인다. Escape로 검색을 닫으면 검색 버튼에 포커스가 돌아온다.

## 브라우저 증거

검색 팝업은 역할 `dialog`와 이름 **이 책에서 검색**, 입력은 **검색어**, 결과 탭은 역할 `tab`과 표시 이름으로 찾는다. 페이지 이동은 `viewer-page-indicator`, 클립은 `bookmark-preview-dialog`로 확인한다. 화면, API 요청 목록, 페이지 오류와 Playwright 트레이스는 `PDFIT_TEST_OUTPUT`에 저장한다. 기본 경로는 `test/20261129/viewer-book-search`다.
