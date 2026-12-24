import type { viewerBookCommentsModel } from './model.js';

/** The bot presses the same controls as the reader in the open comment panel. */
export async function runAssistantCommentsAction(model: typeof viewerBookCommentsModel, args: Record<string, unknown>) {
  if (!model.page || model.mode !== 'read') throw new Error('Open the comment panel and wait for its list first.');
  if (args.operation === 'filter') {
    if (args.filter !== 'latest' && args.filter !== 'current') throw new Error('Choose latest or current.');
    await model.setFilter(args.filter);
    if (model.error) throw new Error('The comment list could not be loaded.');
  } else if (args.operation === 'list_page') {
    if (typeof args.listPage !== 'number') throw new Error('A list page is required.');
    await model.load(args.listPage);
    if (model.error) throw new Error('The comment list could not be loaded.');
  } else if (args.operation === 'answer' || args.operation === 'retry') {
    const comment = model.page.comments.find(entry => entry.id === args.commentId);
    if (!comment?.quiz) throw new Error('No quiz comment with that id is shown.');
    const choice = args.operation === 'answer' ? args.choice : undefined;
    if (args.operation === 'answer' && (typeof choice !== 'number' || !comment.quiz.choices[choice])) throw new Error('Give a 0-based choice of that quiz.');
    model.answerQuiz(`${comment.id}:${comment.updatedAt}`, choice as number | undefined);
    return { commentId: comment.id, choice: choice ?? null, correct: choice === undefined ? null : choice === comment.quiz.correct };
  }
  return { filter: model.filter, loading: model.loading, total: model.page?.total ?? 0,
    comments: (model.page?.comments ?? []).map(entry => ({ id: entry.id, body: entry.body.slice(0, 500), quiz: !!entry.quiz,
      choice: model.quizAnswers.get(`${entry.id}:${entry.updatedAt}`) ?? null })) };
}
