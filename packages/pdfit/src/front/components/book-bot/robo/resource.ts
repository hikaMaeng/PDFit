export const ROBO = {
  ask: 'roboAsk', unavailable: 'roboUnavailable', auto: 'roboAuto', depth: 'roboDepth', length: 'roboLength',
  move: 'roboMove', hide: 'roboHide', restore: 'roboRestore', previous: 'roboPrevious', next: 'roboNext',
  page: 'bookBotPageNumber', quiz: 'roboQuiz', correct: 'roboCorrect', wrong: 'roboWrong', retry: 'roboRetry',
  comment: 'roboComment', commented: 'roboCommented', commentFailed: 'roboCommentFailed',
  like: 'roboLike', dislike: 'roboDislike', dismiss: 'roboDismiss', undo: 'roboUndo', dismissed: 'roboDismissed',
  note: 'roboNote', noteSend: 'roboNoteSend', thanks: 'roboThanks', feedback: 'roboFeedback', feedbackFailed: 'roboFeedbackFailed',
  card: 'roboCard', book: 'roboCardBook', reader: 'roboCardReader', add: 'roboCardAdd', instruction: 'roboCardInstruction',
  target: 'roboCardTarget', scope: 'roboCardScope', empty: 'roboCardEmpty', counts: 'roboCardCounts',
  level: 'roboCardLevel', form: 'roboCardForm', quizRetry: 'roboCardRetry', pending: 'roboCardPending',
  reflected: 'roboCardReflected', neverReflected: 'roboCardNeverReflected', reflect: 'roboCardReflect', reflecting: 'roboCardReflecting',
  save: 'save', cancel: 'cancel', edit: 'edit', remove: 'delete',
} as const;

export const ROBO_REASON = {
  fresh: 'roboReasonFresh', useful: 'roboReasonUseful', fun: 'roboReasonFun', obvious: 'roboReasonObvious',
  hard: 'roboReasonHard', wrong: 'roboReasonWrong', tone: 'roboReasonTone', offtopic: 'roboReasonOfftopic',
} as const;
export const ROBO_AUTHOR = { robo: 'roboCardByRobo', reader: 'roboCardByReader' } as const;
export const ROBO_DEPTH = ['roboBeginner', 'roboStandard', 'roboAdvanced'] as const;
export const ROBO_LENGTH = ['roboShort', 'roboStandard', 'roboDetailed'] as const;
export const ROBO_TARGET = {
  core: 'roboCore', concept: 'roboConcept', compare: 'roboCompare', condition: 'roboCondition', example: 'roboExample', steps: 'roboSteps',
  line: 'roboCardLine', quiz: 'roboCardQuiz', all: 'roboCardAll' } as const;
export const ROBO_LEVEL = { 1: 'roboCardLevel1', 2: 'roboCardLevel2', 3: 'roboCardLevel3' } as const;
export const ROBO_FORM = { case: 'roboCardFormCase', spot: 'roboCardFormSpot', predict: 'roboCardFormPredict' } as const;
export const ROBO_FAILURE = { load: 'roboCardLoadFailed', save: 'roboCardSaveFailed', full: 'roboCardFull', reflect: 'roboCardReflectFailed' } as const;
