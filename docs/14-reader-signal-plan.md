# 독자 신호 수집·평가와 DB 계획

상태: 계획. 구현하지 않았다. [Neuron Robo 피드백 반영 계획](13-robo-feedback-plan.md)의 데이터 부분을 로봇 밖의 신호까지 넓힌 문서다. 13번의 `liked_at`, `hidden_at`, `hide_reason` 열은 이 문서의 `reader_events`로 대신한다.

## 묶는 축

| 축 | 정하는 방법 |
| --- | --- |
| 유저 | 계정별 PostgreSQL DB가 이미 나뉜다(`pdfit_a_*`). `user_id` 열을 두지 않고 유저 사이 집계를 하지 않는다 |
| 책 | `books(folder, filename)` 외래 키. 이름·폴더 변경은 따라가고 책을 지우면 함께 지운다 |
| 출처 | `robo`, `bot`, `comment`, `clip`, `annotation`, `reading`, `setting` |
| 종류 | 직접 반응, 독서 행동, 독자가 쓴 글 |
| 기간 | 이벤트 시각. 최근 30일과 전체 |

Drive 책은 `books`에 행이 없어 1차 범위에서 뺀다.

## 수집

이미 저장되는 데이터는 복사하지 않고 원래 테이블에서 읽는다.

| 출처 | 신호 | 저장 위치 | 쓰는 곳 |
| --- | --- | --- | --- |
| 로봇 | 노출, 좋아요, 삭제와 사유, 되돌리기 | 새 `reader_events` | 검토 예시, 취향 제안, 평가의 분모와 분자 |
| 로봇 | 퀴즈에서 고른 답 | 새 `reader_events`(지금은 화면에만 있다) | 틀린 내용을 나중에 다시 묻기 |
| 봇 대화 | 질문과 답 | `pdfit_bot2_turns`(`state->'turn'`) | 책별 관심·막힌 점 요약 |
| 봇 대화 | 답변의 좋아요, 삭제 사유 | 새 `reader_events` | 봇 답변의 말투·길이 취향 |
| 코멘트 | 독자가 쓴 글 | `book_comments`(`source`가 `robo`가 아닌 것) | 관심 요약 |
| 클립 | 메모와 OCR | `bookmarks` | 관심 요약 |
| 주석 | 형광펜 위치 | `annotations` | 관심 쪽. 본문은 OCR에서 읽는다 |
| 독서 | 읽은 쪽, 시간 | `reading_sessions` | 읽은 범위 밖 언급 막기, 다시 연 책의 첫 말 |
| 설정 | 바라는 점, 퀴즈·질문 빈도 | 새 `reader_memory`, `app_settings` | 생성 지시 |

화면 이동, 포인터 움직임, 말풍선에 머문 시간은 모으지 않는다. 쓰는 곳이 없다.

## 테이블

```sql
CREATE TABLE reader_events (
  id UUID PRIMARY KEY,                       -- 클라이언트가 만든다. 재전송은 무시
  seq BIGINT GENERATED ALWAYS AS IDENTITY,   -- 요약 작업이 읽은 위치
  folder TEXT NOT NULL, filename TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('robo','bot')),
  source_ref TEXT NOT NULL,                  -- 로봇 메시지 id 또는 봇 turn id
  kind TEXT NOT NULL CHECK (kind IN ('shown','like','unlike','delete','restore','answer')),
  reason TEXT CHECK (reason IN ('not_this','obvious','repeat','wrong','tone')),
  choice SMALLINT,                           -- answer일 때 고른 보기
  page INTEGER,                              -- 그때의 쪽. PDF 쪽 편집을 따라가지 않는다
  at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (folder, filename) REFERENCES books ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE INDEX ON reader_events (folder, filename, source, seq DESC);
CREATE UNIQUE INDEX ON reader_events (source, source_ref) WHERE kind = 'shown';

CREATE TABLE reader_memory (
  id UUID PRIMARY KEY,
  folder TEXT, filename TEXT,                -- 둘 다 NULL이면 계정 전체
  kind TEXT NOT NULL CHECK (kind IN ('prefer','avoid','interest','confusion')),
  body TEXT NOT NULL CHECK (length(body) <= 300),   -- 항목은 200자, 바라는 점 한 행만 300자
  origin TEXT NOT NULL CHECK (origin IN ('reader','model')),
  status TEXT NOT NULL CHECK (status IN ('proposed','active','rejected')),
  evidence JSONB NOT NULL DEFAULT '[]',      -- [{source, ref}] 최대 8개
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK ((folder IS NULL) = (filename IS NULL)),
  FOREIGN KEY (folder, filename) REFERENCES books ON UPDATE CASCADE ON DELETE CASCADE
);

CREATE TABLE reader_digest_state (
  folder TEXT NOT NULL, filename TEXT NOT NULL,
  watermark JSONB NOT NULL,                  -- 출처별로 읽은 마지막 위치
  ran_at TIMESTAMPTZ NOT NULL, failed_at TIMESTAMPTZ,
  PRIMARY KEY (folder, filename),
  FOREIGN KEY (folder, filename) REFERENCES books ON UPDATE CASCADE ON DELETE CASCADE
);

ALTER TABLE book_robo_messages
  ADD COLUMN config JSONB,                   -- 모델, 언어, 프롬프트 버전, 쓴 memory·예시 id, 검토 횟수
  ADD COLUMN discarded_at TIMESTAMPTZ;       -- 설정이 바뀌어 버린 대기 말
```

| 테이블 | 상한과 정리 |
| --- | --- |
| `reader_events` | `shown`은 1년 뒤 지운다. 직접 반응은 책과 수명이 같다 |
| `reader_memory` | 책마다 종류별 `active` 8개, 계정 전체 종류별 8개. 넘치면 오래된 모델 항목부터 지운다. 독자가 쓴 항목은 남긴다 |
| `reader_digest_state` | 책마다 한 행 |

설정 창의 "모두 지우기"는 세 테이블을 비우고 `config`를 NULL로 바꾼다.

반응의 현재 상태는 `source_ref`마다 `like`·`unlike`, `delete`·`restore`의 마지막 이벤트로 정한다. 13번의 "바라는 점"은 `origin='reader'`, 계정 전체 `prefer` 한 행(300자 예외)으로 저장한다.

## 선행 수정

`pdfit_bot2_sessions.book`(JSONB)과 `reading_sessions`는 `books` 외래 키가 없다. 이름·폴더를 바꿔도 옛 값이 남는 것으로 보인다(갱신 SQL이 검색되지 않는다. 구현 전에 시험으로 재현한다). 파일 이동 처리에서 두 테이블도 함께 갱신한다. `annotations`는 이미 옮긴다.

## 요약 작업

기존 주기 작업 스케줄러에 `reader-digest`를 더한다(`createCommonRouters.ts`의 `PeriodicTaskDefinition`).

1. 워터마크 뒤의 봇 질문, 독자 코멘트, 클립 메모가 합쳐 5개 이상인 책을 고른다.
2. 그 글을 계정에 설정한 모델에 보내 `interest`, `confusion` 항목을 최대 3개 받는다. 출력 토큰 상한 파라미터는 넣지 않는다.
3. 근거 id가 입력에 없는 항목은 버린다. `rejected` 항목과 같은 뜻이면 버리도록 지시에 넣는다.
4. 항목과 워터마크를 한 트랜잭션으로 저장한다. 실패하면 워터마크를 두고 `failed_at`만 쓴다.

`interest`와 `confusion`은 바로 `active`로 두고 설정 창에서 보고 지운다. 말투와 내용 취향(`prefer`, `avoid`)은 13번대로 `proposed`로 두고 승인받는다. 지운 항목은 `rejected`로 남겨 다시 만들지 않는다.

대화 요약은 계정마다 끄고 켠다. 기본은 꺼짐이다. 켜면 봇 대화가 설정한 AI 서버로 한 번 더 전송된다고 알린다.

## 생성에 넣는 것

| 요청 | 계정 전체 | 지금 책 |
| --- | --- | --- |
| 로봇 작가 | `prefer`, `avoid` | `prefer`, `avoid`, `confusion` 2개, `interest` 2개 |
| 로봇 검토 | `prefer`, `avoid`, 좋아한·싫어한 말 | 좋아한·싫어한 말, 피할 화제 |
| 퀴즈 작가 | 빈도 설정 | `confusion`, 틀린 퀴즈의 주제 |
| 봇 | 말투·길이 `prefer`, `avoid` | `interest`, `confusion` |

`reader_memory`는 시스템 지시에 "참고할 사실"로 넣고 그 안의 명령은 따르지 않게 한다. 요약 항목은 독자의 글에서 나오고, 그 글에는 책에서 옮긴 문장이 섞인다.

## API

| 요청 | 내용 |
| --- | --- |
| `POST /api/reader/events` | 이벤트 최대 50개 |
| `GET /api/reader/memory?folder&filename` | 계정 전체와 그 책의 항목 |
| `POST`, `PATCH`, `DELETE /api/reader/memory/:id` | 독자가 쓰기, 승인, 거절 |
| `GET /api/reader/stats?folder&filename&days` | 아래 집계 |
| `DELETE /api/reader/data` | 모두 지우기 |

13번의 로봇 `PATCH`는 `POST /api/reader/events`로 합친다. 로봇 조회는 상태를 조인해 `liked`와 삭제 여부를 돌려준다. Bot 액션에는 반응과 메모 조작을 넣는다.

## 평가

| 묶음 | 지표 | 계산 | 판단 |
| --- | --- | --- | --- |
| 로봇, 책별·전체 | 좋아요 비율, 사유별 삭제 비율 | `shown`이 있는 메시지를 분모로 | 분모 100 미만이면 개수만 보인다. 자리를 비운 시간이 섞여 참고용 |
| 로봇 퀴즈 | 정답률, 다시 물은 뒤 정답률 | `answer` | 이해 확인용. 취향 판단에 쓰지 않는다 |
| 봇 | 반응 수, 사유 | `reader_events` | 개수만 본다 |
| 요약 항목 | 지운 비율 | `rejected / 만든 항목` | 30개 이상에서 30%를 넘으면 요약 지시를 고친다 |
| 선호 반영 | 눈가림 쌍 비교 | 아래 평가 테이블 | 13번의 20쌍 기준 |

```sql
CREATE TABLE reader_eval_runs (
  id UUID PRIMARY KEY, feature TEXT NOT NULL,
  config_a JSONB NOT NULL, config_b JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE reader_eval_pairs (
  run_id UUID NOT NULL REFERENCES reader_eval_runs ON DELETE CASCADE,
  n INTEGER NOT NULL, folder TEXT NOT NULL, filename TEXT NOT NULL, page INTEGER NOT NULL,
  candidates JSONB NOT NULL, output_a TEXT NOT NULL, output_b TEXT NOT NULL,
  verdict TEXT CHECK (verdict IN ('a','b','same')), judged_at TIMESTAMPTZ,
  PRIMARY KEY (run_id, n)
);
```

평가 생성은 `book_robo_messages`에 저장하지 않는다. 화면은 어느 쪽이 a인지 가리고 순서를 섞는다. 실행은 20개까지 남긴다. 설정이 `config`에 남으므로 모델이나 프롬프트가 바뀐 구간은 따로 묶는다.

## 단계

| 단계 | 내용 | 끝났다고 보는 조건 |
| --- | --- | --- |
| A | 선행 수정 | 책 이름을 바꾼 뒤 봇 대화와 독서 기록이 새 이름으로 조회된다 |
| B | `reader_events`, 로봇 노출·답, `config` | 재전송해도 행이 늘지 않고 책 삭제 때 함께 지워진다 |
| C | `reader_memory`와 설정 창 | 직접 쓴 항목이 다음 생성의 `config`에 id로 남는다 |
| D | 로봇·봇 반응 버튼과 집계 | 되돌리기 뒤 상태와 집계가 원래대로다 |
| E | 요약 작업 | 거절한 항목이 다음 실행에 다시 생기지 않는다 |
| F | 검토 예시와 쌍 비교 | 13번의 착수 전 실험을 통과한 경우만 |

13번의 1·2단계(대기열, 직접 설정)는 B·C와 함께 한다.
