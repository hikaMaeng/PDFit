# PDF 청크 열람과 편집

## 사용자가 보는 화면

20쪽씩 분할한 400쪽 책을 87쪽에서 다시 열면 스크롤바는 처음부터 400쪽 전체를 가리킨다. 먼저 5번 청크(81~100쪽)에서 87쪽을 그린다. 다른 쪽으로 이동하면 이미 준비한 그림은 바로 쓰고 아직 없는 곳은 원래 쪽 크기에 맞춘 빈 화면에 로딩 상태를 표시한다. 원본 PDF·읽기용 JPEG·탐색 시트를 먼저 받지 않는다.

처음 읽는 책은 1쪽, 이어읽기는 직전 쪽, 명시적인 이동 명령이나 링크는 지정한 쪽을 연다. 저장된 쪽을 1부터 총 쪽수 사이로 제한한다. 청크는 처음에만 20쪽씩 나눈다. 서버가 보낸 시작·끝 쪽 목록을 이진 탐색하고, 쪽 번호에서 시작 쪽을 빼서 청크 안의 인덱스를 구한다. PDFGPU에 돌려주는 번호는 항상 책 전체 기준이다.

## 서버

계정루트의 `__chunk/원래책경로/책파일명/` 안에 청크 PDF와 쪽 치수, manifest를 둔다. 예를 들어 `기술/DB/설계.pdf`의 청크는 `__chunk/기술/DB/설계.pdf/`에 있다. 파일 키는 쪽 번호가 밀려도 바뀌지 않는다. 서재 목록과 검색에서 예약 폴더를 제외한다. 운영 서버와 NAS를 공유하는 개발 서버는 개발 PC의 계정별 생성물 폴더에 따로 저장한다.

업로드한 책은 공용 작업 큐에 넣는다. 청크가 없거나 일부만 완성됐으면 서버는 manifest 요청에 202를 반환하고 같은 큐에 등록한다. 이때 뷰어는 기존 미리보기와 원본 전체 로딩을 시작한다. 생성이 끝나도 열려 있는 원본 화면은 유지한다. 다음 열람이나 편집 성공 때 청크로 연다. 작업 큐는 같은 원본의 중복 요청을 합치고 계정 전체에서 분할과 원본 동기화를 합쳐 한 번에 한 건만 수행한다.

기존 PostgreSQL의 `reader_page_counts`와 편집 트랜잭션을 사용한다. 기존 책도 첫 생성 시 완전한 문서의 쪽수를 채운다. 리비전이 일치하는 총 쪽수와 각 쪽의 폭·높이·회전으로 전체 레이아웃을 만든다. 페이지 추가·삭제는 이어읽기 위치, 총 쪽수와 리비전을 함께 갱신한다. 오래된 청크를 새 리비전에 쓰지 않는다. 미지원 문서와 서버는 기존 원본 뷰어 경로로 복구한다.

## 편집과 원본 반영

전체 로딩과 청크 로딩 모두 저장 직전에 서버에서 분할 완료 여부를 확인한다. 미완료 상태에서는 `chunk-pending`을 반환한다. 편집 창은 입력을 유지하고 다시 저장할 때 완료 여부를 확인한다. 개발 서버의 원본 편집 차단은 유지한다.

| 편집 | 새 파일 | 영향받지 않은 청크 |
|---|---|---|
| 회전·교체 | 해당 청크만 저장 | 범위와 파일 유지 |
| 20쪽 앞에 한 쪽 삽입 | 1~21쪽 | 다음 범위를 22~41쪽으로 이동 |
| 단 한 쪽이던 청크에서 삭제 | 빈 청크 제거 | 뒤의 쪽과 순번을 당겨 빈 구간 제거 |
| 삽입으로 41쪽 도달 | 해당 청크만 20쪽과 21쪽으로 분할 | 뒤의 파일 유지 |

임시 파일을 검증하고 새 키로 저장한다. PostgreSQL 한 트랜잭션에서 `reader_pdf_chunks`의 범위와 키, 쪽수, 주석·북마크·이어읽기 위치, 문서 리비전, `pdf_chunk_writeback`의 명령을 갱신한다. 뷰어는 새 범위표로 편집한 쪽을 연다. 원본 반영 전에는 이전 원본의 다운로드·이동·삭제를 막는다.

원본 반영 워커는 원본에 편집 명령을 순서대로 재생해 문서 전체 목차와 내부 링크를 유지한다. 작업 중 추가 편집이 들어오면 오래된 결과를 폐기하고 누적한 명령을 적용한다. 원본 교체 전에 출력물의 해시를 기록한다. 교체 후 DB 갱신이 중단되면 다음 실행에서 같은 해시일 때만 완료 처리한다. 외부에서 원본을 바꿨다면 덮어쓰지 않는다. 원본 반영 후에도 서버는 직전 청크 리비전의 읽기 요청을 받는다.

## 리플과 사용자 이동

첫 청크에서 현재 쪽을 표시한 직후 중심에서 가까운 미수신 청크부터 양쪽으로 2개, 4개, 최대 6개씩 동시에 요청한다. 한쪽이 끝나면 남은 자리를 다른 쪽에 준다. 20개 중 5번에서 시작한 그룹은 5 → 4·6 → 2·3·7·8 → 1·9·10·11·12·13 → 14~19 → 20이다. 전체 수신까지 계속한다. 진행 중·완료 항목은 건너뛴다. 실패는 제한된 재시도 뒤 다시 열 기회를 남긴다.

화면 이동과 캐시 표시는 즉시 처리한다. 페이지가 바뀔 때마다 단발 타이머를 교체해 마지막 변경 100ms 뒤에만 목적지를 확정한다. 주기적으로 검사하지 않는다. 같은 청크 안에서는 리플을 유지한다. 두 쪽 보기와 연속 모드에서 다른 청크가 실제로 보이면 그 쪽도 요청한다. 20·21쪽처럼 두 청크가 필요할 때 첫 표시가 서로를 기다리지 않게 한다.

중심을 바꾸면 대기 중인 이전 계획을 폐기한다. 기존 다운로드는 완료시켜 재사용한다. 이미 수신 중이면 그 요청을 공유한다. 목적지 요청용 자리를 리플 6개와 별도로 하나 둔다. 자리가 찼다면 최신 목적지를 우선한다. 확정된 새 중심에서 2개부터 다시 확장한다. 이전 세대 콜백은 캐시에 결과를 넣고 새 계획만 깨운다. 책을 닫거나 버전·계정이 바뀌면 해당 작업과 자원을 폐기한다.

## 렌더링

PDFGPU의 전체 문서 컨트롤러와 캔버스를 유지한다. 청크별 바이트 수신과 PDFium 워커 배정, 텍스처 생명주기를 분리한다. 수신 완료 청크는 순차적으로 열고 가시 페이지와 경계의 작업을 먼저 배정한다. 워커와 GPU 캐시는 한도를 두며 내려받은 청크를 다시 쓸 수 있어야 한다. 대기 중인 렌더가 슬롯을 독점하거나 취소를 영구 실패로 기록하지 않도록 한다. 텍스트 선택, 목차, 확대, 캡처, 북마크와 주석은 전체 페이지 좌표를 보존한다. Drive·샘플·공유 문서는 현행 경로를 유지한다.

## 구현 전 검토 반영

공개된 PDFGPU 공급자 인터페이스를 사용한다. 바깥 뷰어는 전체 문서로 한 번 열고 내부에 워커 한 개짜리 엔진을 최대 네 개 둔다. 한 엔진을 다시 열면 그 엔진의 문서만 교체된다. 렌더 요청의 인덱스를 청크 안의 번호로 바꾸고 응답에 원래 번호를 되돌린다.

원격 청크 공급자는 미수신을 실패로 반환하지 않는다. 수신을 기다리는 요청에 취소 신호를 연결하고 도착하면 같은 요청을 이어 간다. 이때 렌더 요청의 취소로 실제 수신을 중단하지 않는다. 첫 펼침은 양쪽을 함께 요청하고 빈 화면을 벗어나려면 첫 표시 이전에 이동해도 새 목적지를 요청해야 한다.

서버는 열 때 원본의 식별 정보와 자료의 세대를 확인한다. PostgreSQL 쪽수와 manifest를 대조하고 리비전이 바뀌면 이전 공급자를 종료한다. 텍스트 선택은 청크 Blob을 쓰고 원본의 문서 단위 목차를 사용자가 요청하면 Range 판독을 허용한다. 원본 내보내기는 별도 동작이다.

브라우저의 실제 연결 수와 요청 대기열은 구분한다. 리플은 최대 6건이며 HTTP/1.1에서 이벤트 연결과 사용자 요청 자리를 남긴다. 목적지 전송에는 높은 우선순위를 준다. 먼저 보낸 전송을 끊지 않으므로 실제 네트워크 선점까지 보장하지 않는다.

## 검증

순서, 상한, 중복, 재진입, 급격한 점프, 타이머 해제, 버전 충돌, 훼손 파일, 마지막 청크, 경계 펼침을 격리 시험한다. Chrome에서 첫 쪽과 이어읽기, 전체 스크롤바, 18→19, 18→21, 35→335→35, 전량 수신 뒤 재방문과 원본 요청 여부를 확인한다. 개발 서버의 운영 데이터는 보존한다. 시험 결과를 실제 측정과 구분해 기록한다.

## 비교한 구현과 초기 대안

| 근거 | 원래 해결한 문제 | PDFit에 적용한 점과 한계 |
|---|---|---|
| [Grass Valley 웹 편집기 발표와 질의응답](https://www.w3.org/2021/03/media-production-workshop/talks/james-pearce-browser-hosted-video-editing.html) | 브라우저 워커가 디코딩을 맡고 재생 방향을 따라 커서 앞에 더 많이 남기되 뒤쪽 프레임도 보관 | 가시 청크를 우선 보존한다. PDFium 워커가 그린 페이지를 기존 WebGPU가 합성한다. |
| [IMG.LY 편집 타임라인](https://img.ly/blog/designing-a-timeline-for-mobile-video-editing/)과 [Mux 스토리보드](https://www.mux.com/docs/guides/create-timeline-hover-previews) | 편집 위치를 유지하면서 다른 시점을 미리 보고 탐색용 그림 여러 장을 한 번에 전송 | 가까운 그림으로 목적지를 대체하면 다른 쪽의 내용이 보인다. 목적지 표시 전까지 해당 쪽에 로딩 상태를 표시한다. |
| [Premiere 프록시](https://helpx.adobe.com/premiere/desktop/organize-media/ingest-proxy-workflow/create-proxies.html)와 [내보내기](https://helpx.adobe.com/uk/premiere/desktop/organize-media/ingest-proxy-workflow/export-proxies.html) | 가벼운 편집본과 출력 품질 분리 | 읽기용 화면에서 넘기기는 허용하고 복사·캡처·내보내기는 정확한 원본 좌표와 지정 해상도에서 실행한다. |
| [Remotion 미리 마운트](https://www.remotion.dev/docs/player/premounting)와 [리소스 선읽기](https://www.remotion.dev/docs/player/preloading) | 다운로드와 첫 프레임 준비 사이의 공백 | 경계 직전에는 다음 PDF를 열고 첫 쪽을 그려 둔다. 모든 청크의 워커를 동시에 시작하면 초기화 비용부터 몰린다. |
| [LucidLink의 원격 편집](https://www.lucidlink.com/blog/cloud-file-streaming-architecture) | 필요한 블록을 먼저 읽고 되감기 때 로컬 사본 재사용 | 직전 청크는 압축 바이트로 남긴다. 실제 재사용률과 추가 전송량으로 보관 폭을 정한다. |
| [Guerrilla의 Horizon 스트리밍 발표 36~41쪽](https://d3d3g8mu99pzk9.cloudfront.net/AstridHuntjens/Streaming%20the%20world%20of%20Horizon%20Zero%20Dawn.pdf#page=36) | 거리별 해상도와 로드·활성화 범위 분리 | 내려받은 PDF, 워커가 연 청크, 화면의 타일을 별도로 관리한다. |
| [Unreal World Partition](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-in-unreal-engine)과 [HLOD](https://dev.epicgames.com/documentation/en-us/unreal-engine/world-partition-hierarchical-level-of-detail-in-unreal-engine) | 순간이동 목적지를 미리 준비하고 미로딩 영역에는 단순화한 모델 표시 | 목적지에 우선권을 주고 기존 프레임은 교체할 때까지 유지한다. 이동을 취소하면 원래 위치로 바로 돌아간다. |
| [Cesium 타일 선택](https://cesium.com/learn/cesiumjs/ref-doc/Cesium3DTileset.html#cullRequestsWhileMoving)과 [OpenSeadragon의 타일 처리](https://github.com/openseadragon/openseadragon/blob/master/src/tiledimage.js) | 이동 중 쓸모없어질 요청 억제, 로딩 중인 영역과 그린 영역 구분 | 확대 중에도 바탕 이미지를 두고 준비된 타일만 덮는다. 응답 완료를 표시 완료로 세지 않는다. |
| [Media3 선읽기 단계](https://developer.android.com/media/media3/exoplayer/preloading-media/preloadmanager/create)와 [Shaka 버퍼 정책](https://github.com/shaka-project/shaka-player/blob/main/docs/tutorials/network-and-buffering-config.md) | 위치별 준비 수준과 앞뒤 재생 시간 관리 | 독서에는 정지와 역주행이 잦아서 양옆을 함께 준비한다. |
| [PDF.js 렌더 큐](https://github.com/mozilla/pdf.js/blob/master/web/pdf_rendering_queue.js)와 [Chromium PDFium 엔진](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/pdf/pdfium/pdfium_engine.cc) | 가시 페이지, 확대 영역, 이동 방향의 우선순위와 점진적 그리기 | 화면의 모든 쪽에 바탕을 먼저 채운다. WASM 동기 호출 중에는 후속 작업의 순서만 조정한다. |
| [PDFium 데이터 가용성 API](https://pdfium.googlesource.com/pdfium/+/refs/heads/main/public/fpdf_dataavail.h)와 [qpdf 분할의 제약](https://qpdf.readthedocs.io/en/stable/cli.html#option-split-pages) | 바이트 범위 힌트로 요청을 반복하거나 문서를 독립 PDF로 분할 | 준비된 청크는 길이를 알고 바로 요청한다. 북마크·링크 등 문서 전체 정보는 따로 둔다. 공유 자원 중복이 심하면 원본 Range 방식도 비교한다. |
