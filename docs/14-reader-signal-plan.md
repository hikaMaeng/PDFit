# Neuron Robo 성찰 시스템 설계

상태: 계획. 구현하지 않았다. [13번 계획](13-robo-feedback-plan.md)을 대신한다.

## 성찰이란

로봇이 자기 결과를 두고 세 가지를 묻는 일이다.

1. **목표 안에 있었나.** 기능마다 목표 지표를 정해 둔다. 퀴즈는 "첫 답 정답률 40~80%".
2. **아니면 무엇 하나를 바꿀까.** 난이도, 빈도, 다룰 개념 같은 설정 하나를 고른다.
3. **바꾼 뒤 나아졌나.** 바꾼 설정으로 만든 결과만 다시 잰다.

```
 ① 로봇이 설정을 정해 만든다         → robo_acts (설정, 이유, 본문)
 ② 독자가 보고, 풀고, 저장한다       → reader_signals
 ③ 기능의 decide()가 ①②를 읽는다    → 다음 설정 + 이유
 ④ 다음 ①이 그 설정으로 지시문을 바꾼다 → ③에서 다시 잰다
```

③은 저장해 둔 사실만 읽는 함수다. 해석 규칙을 고치면 지난 반응으로 다시 계산할 수 있다. 결과마다 "왜 이 설정이었는지"가 `robo_acts`에 남아 거슬러 올라갈 수 있다.

## 퀴즈로 끝까지 따라가기

| 순서 | 일어나는 일 | 남는 것 |
| --- | --- | --- |
| 1 | 난이도 2로 "해지 통보 기한" 퀴즈를 낸다 | act: `난이도 2`, 출제한 단락 |
| 2 | 화면에 뜬다 | `shown` |
| 3 | 2번 보기를 고른다. 오답이다 | `answered {choice:1, correct:false, first:true}` |
| 4 | 정답을 보고 "다시 풀기"로 맞힌다 | `answered {first:false}`. 난이도 판정에서 뺀다 |
| 5 | 난이도 2의 첫 답이 6개 모였고 1개만 맞았다 | `decide()`: 목표보다 낮음 → 난이도 1, 틀린 단락 복습 |
| 6 | 다음 퀴즈 지시문에 "본문에 적힌 조건 하나를 확인하는 문제"가 들어간다 | act: `난이도 1`, `이유: 2단계 정답 1/6` |
| 7 | 복습 차례에는 1번의 단락을 입력으로 주고 "지난 화제를 피하라" 지시를 끈다 | act: `복습 대상: 1번 act` |
| 8 | 난이도 1의 첫 답을 다시 6개 모아 잰다 | 40% 미만이면 난이도 문제가 아니라고 보고 형식을 바꾸는 시험을 연다 |

7번이 없으면 복습은 일어나지 않는다. 지금 `quizPrompt`는 지난 화제를 피하라 하고 `QUIZ_REVIEW`는 지난 것과 닮은 문제를 탈락시킨다.

### 퀴즈 판정표

| 관찰 | 뜻 | 바꾸는 것 |
| --- | --- | --- |
| 첫 답 정답률 40% 미만 | 어렵다 | 난이도 한 단계 내림, 틀린 단락 복습 |
| 80% 초과 | 쉽다 | 한 단계 올림 |
| 화면에 떴는데 안 푼 것 3개 연속 | 지금은 원하지 않는다 | 빈도 내림 |
| 빈도를 내려도 계속 안 품 | 형식이 안 맞을 수 있다 | 다른 형식(빈칸, ○×) 시험. 형식을 만들 때 추가 |
| 코멘트로 저장 | 그 개념에 관심 | 복습 후보. 난이도에는 안 쓴다 |
| 코멘트 창에서 다시 풂 | 다시 볼 가치를 느낀다 | 관심 |

- 난이도는 1(본문 조건 확인), 2(새 상황에 적용, 지금 수준), 3(조건 두 개 구분)이다.
- 지금 설정으로 만든 문제의 첫 답만 센다. 설정을 바꾸면 처음부터 다시 센다. 그래야 옛 답 때문에 연달아 바뀌지 않는다.
- 6개가 안 되면 바꾸지 않는다. 책 하나에서 모자라면 계정 전체 값을 쓴다. 퀴즈는 말 다섯 개에 많아야 하나라 책 하나로는 모자란 때가 많을 것이다.
- 수치는 시작값이고 근거가 있는 값이 아니다.

난이도를 내리면 정답률이 오르는 것은 당연하다. 그래서 확인할 것은 "모델이 난이도 지시를 따르는가"다. 같은 단락으로 1단계와 3단계를 만들어 사람이 구별되는지 먼저 본다.

## 한 줄 대사

대사에는 정답이 없어 목표를 "지우지 않고 남기거나 다시 찾는가"로 둔다.

| 반응 | 뜻 | 다음 생성에서 바뀌는 것 |
| --- | --- | --- |
| 코멘트 저장, 화살표로 되돌아와 봄 | 그 개념에 관심. 말투가 좋았는지는 알 수 없다 | 지금 쪽에 그 개념의 단락이 있으면 `readingFocus` 가산. 없으면 복습 차례에 저장한 단락 사용 |
| 삭제 "뻔해", "또 그 얘기" | 새 정보가 없었다 | 작가 지시에 해당 문장 추가, 그 말을 피할 화제로 |
| 삭제 "말투가 별로" | 표현 | "바라는 점" 입력을 권한다. 자동으로 말투를 고르지 않는다 |
| 접기 | 방해됐을 수 있다 | 연속되면 생성 간격을 늘린다 |

말투를 자동으로 배우는 경로는 두지 않았다. 지금 구조에서는 후보 순서를 바꿔도 검토 요청의 선택이 바뀌지 않고, 말투만 가리키는 반응도 없다.

## 반응

| 지금 있는 행동(기록만 하면 됨) | 새로 만드는 것 |
| --- | --- |
| 화면에 뜸, 답, 다시 풀기, 화살표 이동, 코멘트 저장, 코멘트 창에서 풀기, 접기 | 좋아요, 삭제와 사유, 바라는 점, 대사에서 대화 열기 |

반응에는 누가 했는지(`actor`)를 적는다. Bot이 `viewer.robo`로 대신 누른 것은 취향 계산에서 뺀다. 코멘트에는 지금 `source='robo'`만 남으므로 act id도 저장해야 코멘트 창의 풀이가 연결된다. "보였는데 반응 없음"을 알려면 `shown`이 필요하고, 안 본 말을 1개까지만 만드는 제한이 함께 있어야 교훈이 바로 보인다.

## 기능 규약

```ts
type Capability = {
  id: string; version: number;                 // 'quiz', 'line', 'diagram'
  settings: Record<string, { values: string[]; default: string; instruction(value: string): string }>;
  signals: string[];
  decide(history: ActWithSignals[]): { settings: Record<string, string>; review?: ActRef[]; why: string };
};
```

엔진은 이 선언을 돌릴 뿐이고 퀴즈의 규칙은 퀴즈의 `decide`에만 있다. 기능 사이에 함께 쓰는 것은 "관심 개념"과 "바라는 점"이다. 관심 개념은 단락 원문과 함께 두어 다른 기능이 입력으로 쓸 수 있게 한다.

### 기능이 늘 때

| 기능 | 담는 방법 | 함께 필요한 작업 |
| --- | --- | --- |
| 페이지 다이어그램 이미지 | act `status`가 `pending`에서 `ready`로. 크게 보기, 바로 닫기가 반응 | 이미지 파일의 저장 위치와 삭제 |
| 대사에서 봇 대화 열기 | 대화 세션에 act id를 저장. 턴 수와 닫기가 반응 | `Bot2Start`에 `actId`, 팝업 대화는 새 세션 |
| 로봇이 묻고 독자가 글로 답함 | 답 원문은 반응. 모델이 채점한 결과는 `actor='model'` 반응으로 모델 이름과 함께 저장 | 채점 지시문 |
| 여러 책을 잇는 추천 | act에 책 여러 권 연결 | |
| 며칠 이어지는 도전 | 도전 act 아래 하위 act(`parent_id`) | 종료 조건 |

새 기능은 선언, 반응 기록, `decide` 시험으로 붙인다. 기존 열을 바꾸지 않는 것이 목표이고 실제로 그런지는 첫 새 기능에서 확인한다.

## 테이블

조회와 연결에 쓰는 값만 열로 두고 기능마다 다른 것은 JSONB에 넣는다. 계정마다 DB가 나뉘어 `user_id`는 없다.

```sql
CREATE TABLE robo_acts (
  id UUID PRIMARY KEY,
  capability TEXT NOT NULL, version INTEGER NOT NULL,
  scope TEXT NOT NULL,               -- book, books, account
  status TEXT NOT NULL,              -- pending, ready, failed
  parent_id UUID REFERENCES robo_acts ON DELETE CASCADE,
  settings JSONB NOT NULL,           -- 설정값, 이유, 모델, 지시문 버전
  content JSONB,                     -- 본문과 근거 단락. 한 번만 채운다
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE robo_act_books (
  act_id UUID NOT NULL REFERENCES robo_acts ON DELETE CASCADE,
  folder TEXT NOT NULL, filename TEXT NOT NULL,
  pages INTEGER[] NOT NULL,
  PRIMARY KEY (act_id, folder, filename),
  FOREIGN KEY (folder, filename) REFERENCES books ON UPDATE CASCADE ON DELETE CASCADE
);
CREATE TABLE reader_signals (
  id UUID PRIMARY KEY,               -- 클라이언트가 만든다. 재전송 무시
  act_id UUID REFERENCES robo_acts ON DELETE CASCADE,
  type TEXT NOT NULL, version INTEGER NOT NULL,
  actor TEXT NOT NULL,               -- reader, bot, model
  value JSONB NOT NULL DEFAULT '{}',
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE book_robo_messages ADD COLUMN act_id UUID REFERENCES robo_acts ON DELETE SET NULL;
```

- act 본문과 반응은 고치지 않는다. `status`와 빈 `content` 채우기만 예외다.
- 모르는 종류나 버전의 반응은 저장하되 계산에서 건너뛴다.
- 책을 지우면 `scope='book'`인 act도 지운다. 파일 삭제 처리(`libraryRemoval`)에 넣는다.
- PDF 쪽 편집은 `pages`를 함께 옮긴다(`pdfPageEdit`).
- 옛 `book_robo_messages` 행은 `act_id` 없이 두고 계산에서 뺀다.

### 가설을 시험해야 할 때

판정표처럼 규칙으로 정해지는 것은 `decide()`가 매번 계산하므로 저장할 교훈이 없다. 규칙으로 안 되는 가설(형식 바꾸기, 모델이 반응을 읽고 낸 "틀린 것이 모두 예외 조항 문제다")은 시험 중인지 버렸는지를 기억해야 한다. 그때 `reader_lessons`(범위, 기능, 내용, 근거 수치, 상태 `trial·kept·dropped`)를 더한다. 같은 (범위, 기능)에는 시험 중인 가설을 하나만 둔다. 모델 성찰은 작은 로컬 모델이 잘할지 확인하지 않아 마지막 단계다.

## 지금 코드에서 바꿀 곳

| 지점 (`packages/pdfit/src/`) | 변경 |
| --- | --- |
| `server/book-bot/robo/idea.ts` | 생성 전 `decide()`, act 저장, `actId` 반환 |
| `quiz.ts`, `voice.ts` | 난이도 문장, 복습 입력, 복습 차례의 반복 회피 해제 |
| `front/components/book-bot/robo/model.ts` | `shown`, 답, 다시 풀기, 이동, 접기 전송. 지금 답은 화면에만 있다 |
| 코멘트 저장 경로 | act id 저장 |
| `server/postgres/index.ts`의 파일 이동 | `pdfit_bot2_sessions.book`도 갱신 |

## 단계

| 단계 | 내용 | 확인 |
| --- | --- | --- |
| 0 | 난이도 1과 3을 같은 단락으로 만들어 비교 | 구별되지 않으면 난이도 지시를 다시 정한다 |
| 1 | 테이블 셋, 퀴즈의 act와 반응, 대기 1개 | 푼 결과가 DB에 남고 재전송해도 늘지 않는다 |
| 2 | 퀴즈 `decide()`(난이도, 빈도, 복습) | 가짜 반응 시험에서 다음 지시문이 바뀐다. 설정 직후에는 연달아 바뀌지 않는다 |
| 3 | 대사의 관심 개념, 삭제 버튼, 바라는 점 | 저장한 개념의 단락이 다음 입력에 들어간다 |
| 4 | 새 기능 하나(대화 열기) | 테이블의 기존 열을 바꾸지 않았다 |
| 5 | 가설 시험과 모델 성찰 | 근거가 맞는지 손으로 검토한 뒤 켠다 |
