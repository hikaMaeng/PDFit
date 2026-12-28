# Docker에서 MeCab의 ARM64 판별 시험

2026-12-28 · [PR #28](https://github.com/hikaMaeng/PDFit/pull/28)

Docker Desktop에서 Linux용 이미지를 빌드한다. Windows 네이티브 서버와 동시에 실행할 때는 빈 시험용 볼륨과 별도 포트를 쓴다. 운영 서재와 DB를 컨테이너에 연결하지 않는다.

1. 기존 MeCab의 `config.guess`와 `config.sub`가 `aarch64`를 거부하는지 확인한다. Debian 파일로 교체한 뒤 두 스크립트가 같은 CPU를 인식해야 한다. CPU 이름을 모의한 결과와 실제 ARM64 빌드 결과를 구분한다.
2. `npm run test:release`를 실행한다. `apps/pdfit`에서 `docker build --platform linux/amd64 -f docker/Dockerfile -t pdfit-pr28:test .`로 빌드한다. ARM64 실행 환경에서는 `linux/arm64`로 반복한다. 빌드에 필요한 파일은 Dockerfile, docker/package.json, docker/entrypoint.sh와 dist뿐이다.
3. 아래 명령으로 빈 서재를 연결한다. Docker 상태가 `healthy`인지 확인한다. 빌드와 기동 오류를 기록한다.

   ```sh
   docker run --rm --init -p 127.0.0.1:15328:15201 \
     --tmpfs /app/data/books:uid=10000,gid=10000,mode=0770 \
     --tmpfs /app/data/bookmarks:uid=10000,gid=10000,mode=0770 \
     -e PDFIT_STANDALONE_PORT=15328 -e PDFIT_AUTH_ORIGIN=http://localhost:15328 pdfit-pr28:test
   ```

4. `npm run dev`를 실행한다. Google Chrome 확장 Browser Use로 `http://127.0.0.1:15293/`과 `http://localhost:15328/`을 열고 새로고침한다. 로그인한 개발 서버에서는 ‘신규등록’ 제목과 서재 목록을, 빈 Docker에서는 계정 화면을 확인한다. 계정이나 책을 변경하지 않는다.
5. 시험용 컨테이너의 이름과 마운트를 확인한 뒤 종료한다. 시험 이미지와 이 시험에서 시작한 개발 서버를 정리한다.
