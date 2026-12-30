# PDFit workspace rules

Read `AGENTS.local.md` when present for this checkout's paths and deployment settings.

## LLM 요청

LLM 관련 기능을 구현하거나 수정할 때 PDFit의 모델 요청에 출력 토큰 수를 제한하는 파라미터를 보내지 않는다. `max_tokens`, `max_completion_tokens`, `max_output_tokens`와 공급자별 동등 옵션을 생략한다.

`npm run verify:llm-requests`는 공유 패키지와 PDFit 앱의 소스를 검사한다. 이 검사는 저장소 검증과 공식 빌드에서 실행한다. 공용 LLM 요청 함수도 출력 토큰 상한이 든 요청을 전송 전에 거절한다.

모델 응답을 받는 쪽에서도 본문 또는 추론의 누적 글자 수로 생성을 중단하지 않는다. 공식 빌드는 `npm run test:llm-requests`에서 긴 스트림의 종료까지 확인한다.

## 실증 테스트

PDFit의 실행 화면, 성능 실측, 통합 동작, 인수 및 회귀 검증은 Chrome용 Browser Use로 실제 Google Chrome 탭에서만 수행한다. Chrome 확장에 연결된 브라우저 도구에서 대상이 `chrome`인지 먼저 확인한다. Codex 내장 브라우저(`iab`)는 사용하지 않는다. 내장 브라우저 전용 스킬만 보이더라도 Chrome 연결을 별도로 확인한다.

Playwright, Puppeteer, Selenium, 브라우저 직접 제어 스크립트, 헤드리스 브라우저와 직접 API 호출을 실증 검증의 대체 수단으로 사용하지 않는다.

Chrome 또는 Browser Use에 연결할 수 없으면 실증 테스트를 미실행으로 기록한다. 빌드, 정적 검사, 격리 단위 테스트 결과는 따로 기록한다. [검증 절차](docs/08-verification-and-evidence.md#chrome-실증-테스트)

## 리팩터링 단계 완료

[리팩터링 계획](docs/11-refactoring-plan.md)의 각 단계는 `main`에 반영한 리비전을 개발 서버(`npm run dev`)에서 띄우고, 실제 Google Chrome에서 Browser Use로 해당 단계의 인수테스트를 통과해야 완료다. 테스트 코드만 바꾼 단계에도 적용한다. 인수테스트 결과를 기록한 뒤 완료로 표시한다. 운영 배포는 사용자가 지시할 때만 한다.

## Finishing a feature

Development and deployment are separate stages. A feature is complete after its tests on the development server, documentation, Git delivery, and temporary resource cleanup. Stop after development and Git delivery. A feature request, build, test, commit or push does not authorize deployment preparation, upload, candidate installation, candidate checks or production activation. Run deployment commands only on explicit user instruction and only for the requested stage.

A deployment request covers the specified changes once. After that deployment, later fixes require a new instruction. Discussing deployment, editing these rules or asking why a deployment started grants no permission to run it. When the user does request deployment, proceed immediately without asking for the same permission again.

1. Run the feature tests (`npm run test:release` for all of them; apply new tables or columns with `npm run dev:schema`), update the documentation and test report, and use Google Chrome with Browser Use against the [development server](docs/15-development-server.md) (`npm run dev`) for runtime acceptance as specified above.
2. Commit the feature to its owning repository. Integrate it into the intended delivery branch and push that branch to its upstream. Verify that the remote branch contains the commit before removing any working copy. Run `node scripts/dev-finish.mjs` for the final local checks and build cache. Require `DEV_VERIFIED` from `node scripts/dev-finish.mjs --check` on the delivered source before reporting development complete. Both commands are local and never contact a deployment host. Keep the verified cache. Bump the version only on explicit request. See [deployment steps](docs/15-development-server.md#배포).
3. Clean up resources created for the feature. Identify temporary test and build containers by name, project and mounts. Remove the feature's temporary files and completed Codex support sessions if their ownership is established and nobody is using them. Preserve live services, persistent data, and the current conversation.
4. Remove the feature's temporary worktrees and its merged local and remote feature branches. Before removal, verify the repository, absolute worktree path, branch, commit, and clean status. Check that the upstream delivery branch contains the changes and that no other session is using the worktree or branch. Preserve the main checkout and any unmerged or uncommitted work.
5. Only when the user explicitly requests production deployment, deploy the pushed revision promptly. Run the GF entrypoint once with `-Deploy`. Add `-BumpPatch` only for an explicit version increase. It selects the verified artifact, stages when necessary and checks readiness. Do not prepend a separate preparation, install, build or test run. A preparation-only request ends before activation. Use the production deployment skill and command defined in `AGENTS.local.md` for this checkout. The GF script requires `-Deploy` for activation and rejects commands without a mode. Use `npm run deploy:standalone` when a standalone Docker deployment is explicitly required. Wait for deployment completion, verify the service health and published endpoint, and run the required Chrome acceptance tests. Measure the 60-second goal from the user request through Chrome verification and cleanup. An HTTPS timing alone cannot establish success.

Run independent checks in parallel. Report the pushed commit and branch, the temporary resources removed, the development-server results, and whether the revision was deployed. Record zero when none qualify. If a required step fails, resolve it or report the specific blocker and leave the feature open.

## 뒷정리 중 직접 삭제가 실패하면 휴지통으로 이동

정리 대상인 임시 파일이나 폴더를 직접 삭제할 수 없으면 반드시 운영체제의 휴지통으로 옮긴다. 직접 삭제만 차단된 경우에도 추가 승인 없이 휴지통으로 옮긴다. 강제 삭제는 시도하지 않는다.

1. 삭제 시도 후 남은 항목의 절대 경로와 사용 여부를 다시 확인한다. 이번 작업에서 만들었고 아무도 사용하지 않는 항목만 옮긴다. 임시 작업 트리는 위 4단계의 조건을 확인하고, Git 등록이 해제된 뒤 남은 파일과 폴더에 이 규칙을 적용한다.
2. 원래 경로에서 항목이 사라졌는지, 휴지통에서 원래 위치로 복원할 수 있는지 확인한다. 휴지통은 비우지 않는다.
3. 휴지통을 쓸 수 없거나 이동에 실패하거나 복원 가능 여부가 불분명하면 남은 항목을 보존한다. 이 경우 정리를 미완료로 기록하고 대상 경로와 사유를 보고한다.
