import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { copyeditAutomaticStoryboard } from '../dist/server/study-comic/copyedit.js';
import { generateComicStage, validateComicStage } from '../dist/server/study-comic/pipeline.js';

const source = [{ page: 12, text: '복잡한 분포에서는 샘플링에 매우 오랜 시간이 걸린다.' },
  { page: 13, text: '같은 분자를 회전시켜도 그 생성 확률은 같아야 한다.' }];
const speech = text => ({ speaker: 'c1', text });
const good = { page: 12, scene: 'Mina places her wager on a red chip.', lesson: '복잡한 분포의 샘플링은 어렵다.',
  cast: ['c1'], frame: 'wide', dialogue: [speech('내 칩은 여기 걸지.')] };
const story = { title: '칩 내기', background: '공방', characters: [{ id: 'c1', name: '미나', persona: '고집이 세다.', appearance: '' }],
  panels: [good, { ...good, lesson: '차원 두 배면 시간이 세 배가 된다.', dialogue: [speech('차원 두 배에 사흘!'), speech('이번엔 내가 뽑을게.')] },
    { ...good, page: 13, dialogue: [speech('그건 네가担心할 일이지.')] }] };
const edit = { panel: 2, field: 'dialogue', line: 1, text: '아직도 안 끝났어?' };
const correctLesson = { panel: 2, field: 'lesson', text: '분포가 복잡해지면 샘플링에 오랜 시간이 걸린다.' };
const model = { baseUrl: 'http://example.test/v1', model: 'text' };
const settings = { background: story.background, characters: [{ id: 'profile', name: '미나', persona: '고집이 세다.', appearance: '', photos: [], importance: 1 }] };
const section = { title: '시간', key: 'x', first: 12, last: 13 };

describe('final comic copyediting', () => {
  it('applies only approved fields, retains speakers and untouched panels, and checks the corrected text', async () => {
    const calls = [];
    const revised = await copyeditAutomaticStoryboard(story, source, 'ko', async (prompt, input, parse) => {
      calls.push(input.assignment);
      assert.match(prompt, /identical input/);
      assert.deepEqual(input.source, source);
      if (input.assignment === 'copyedit') {
        assert.ok(input.reviewClues.some(r => r.panel === 2 && r.line === 1 && r.check.includes('사흘')));
        assert.ok(input.reviewClues.some(r => r.panel === 3 && r.check.includes('Chinese')));
        return parse({ edits: [correctLesson, edit, { panel: 3, field: 'dialogue', text: '그건 네가 걱정할 일이지.' }] });
      }
      assert.deepEqual(input.changedPanels, [2, 3]);
      assert.equal(input.panels.find(row => row.panel === 2).dialogue[0].text, edit.text);
      return parse({ edits: [] });
    });
    assert.deepEqual(calls, ['copyedit','verify-copyedit']);
    assert.equal(revised.panels[0], good);
    assert.equal(revised.panels[1].dialogue[1], story.panels[1].dialogue[1]);
    assert.equal(revised.panels[1].dialogue[0].speaker, 'c1');
    assert.equal(story.panels[1].dialogue[0].text, '차원 두 배에 사흘!');
    assert.equal(revised.panels[2].page, 13);
  });

  it('rejects changes to chronology, silent beats and speakers, and ignores out-of-scope recheck suggestions', async () => {
    const silent = { ...story, panels: [{ ...good, dialogue: [] }, ...story.panels.slice(1)] };
    for (const invalid of [{ ...edit, panel: 1 }, { ...edit, line: 9 }, { ...edit, speaker: 'c2' },
      { ...edit, field: 'page' }, { ...edit, panel: '2' }, { ...edit, field: 'figureLabels' }]) {
      await assert.rejects(copyeditAutomaticStoryboard(silent, source, 'ko', (_, __, parse) => parse({ edits: [invalid] })), { code: 'script' });
    }
    const revised = await copyeditAutomaticStoryboard(story, source, 'ko', (_, input, parse) =>
      parse({ edits: [input.assignment === 'copyedit' ? edit : { ...edit, panel: 3 }] }));
    assert.equal(revised.panels[2], story.panels[2]);
  });

  it('addresses adjacent duplicate lines and preserves the original object when the editor finds purposeful repetition', async () => {
    const line = speech('이 분포에서는 샘플을 뽑으려면 더 오래 걸려.');
    const repeated = { ...story, panels: [{ ...good, dialogue: [line] }, { ...good, dialogue: [line] }, good] };
    const reviewed = await copyeditAutomaticStoryboard(repeated, source, 'ko', (_, input, parse) => {
      assert.ok(input.reviewClues.some(r => r.panel === 2 && r.line === 1 && r.check.includes('recurs')));
      return parse({ edits: [] });
    });
    assert.equal(reviewed, repeated);
  });

  it('flags an asserted converse in spoken dialogue and supplies the cited page for a nonidentity demonstration', async () => {
    const rotation = { ...story, panels: [good, { ...good, page: 13, dialogue: [speech('회전시킬 때 이 조건이 없으면 반드시 다른 확률이 나와.')] }, good] };
    await copyeditAutomaticStoryboard(rotation, source, 'ko', (instruction, input, parse) => {
      assert.match(instruction, /nonidentity transformation/);
      assert.match(instruction, /invertibility of a well-defined ODE flow/);
      assert.ok(input.reviewClues.some(r => r.panel === 2 && r.line === 1 && r.check.includes('converse')));
      assert.deepEqual(input.source[1], source[1]);
      return parse({ edits: [] });
    });
  });

  it('corrects an existing time-plot caption and dialogue without touching axes, evidence or segment data', async () => {
    const plot = { basis: 'example', title: '두 위치', xLabel: '경과 시간 (s)', yLabel: '위치 (m)',
      caption: 't→0이면 위치가 다르다.', quote: '같은 시각을 사이에 둔 두 관찰을 비교한다.',
      series: [{ name: '연속', segments: [[[0, 0], [1, 1], [2, 2]]] },
        { name: '점프', segments: [[[0, 0], [1, 1]], [[1, 4], [2, 5]]] }] };
    const plotted = { ...story, panels: [{ ...good, plot, dialogue: [speech('시간이 0이면 알 수 있겠지?')] }, ...story.panels.slice(1)] };
    const edits = [{ panel: 1, field: 'plot.caption', text: '1초 직전과 직후의 관찰 간격을 줄여도 두 번째 경로의 위치 차이는 남는다.' },
      { panel: 1, field: 'dialogue', line: 1, text: '딱 뛰는 순간 앞뒤로 재 봐. 간격을 좁혀도 여기선 차이가 나!' }];
    const revised = await copyeditAutomaticStoryboard(plotted, source, 'ko', (_, input, parse) => {
      assert.ok(input.reviewClues.some(clue => clue.field === 'plot.caption' && clue.check.includes('jump time(s) 1')));
      if (input.assignment === 'copyedit') assert.ok(input.reviewClues.some(clue => clue.field === 'dialogue' && clue.line === 1 && clue.check.includes('Δt')));
      return parse({ edits: input.assignment === 'copyedit' ? edits : [] });
    });
    assert.deepEqual(revised.panels[0].plot, { ...plot, caption: edits[0].text });
    assert.equal(revised.panels[0].plot.series, plot.series);
    assert.equal(revised.panels[0].dialogue[0].text, edits[1].text);
    assert.equal(plotted.panels[0].plot.caption, 't→0이면 위치가 다르다.');
    for (const bad of [{ ...edits[0], panel: 2 }, { ...edits[0], text: 'x'.repeat(241) },
      { ...edits[0], field: 'plot.quote' }, { ...edits[0], line: 1 }, { ...edits[0], text: '' }]) {
      await assert.rejects(copyeditAutomaticStoryboard(plotted, source, 'ko', (_, __, parse) => parse({ edits: [bad] })), { code: 'script' });
    }
  });

  it('rechecks an untouched full-turn wager and preserves a valid negative control', async () => {
    for (const mistaken of [true, false]) {
      const line = mistaken ? '이걸 360도 돌려도 확률이 그대로라고 걸지!' : '한 바퀴 돌면 원래 모습이잖아. 그걸로 대칭을 어떻게 알아?';
      const inputStory = { ...story, panels: [good, { ...good, page: 13, lesson: source[1].text, dialogue: [speech(line)] }, good] };
      const correction = { panel: 2, field: 'dialogue', line: 1, text: '그 분자를 옆으로 돌려 봐. 그래도 확률이 같은지 보자고!' };
      const calls = [];
      const output = await copyeditAutomaticStoryboard(inputStory, source, 'ko', (_, input, parse) => {
        calls.push(input.assignment);
        if (input.assignment === 'copyedit') return parse({ edits: [] });
        assert.deepEqual(input.changedPanels, []);
        assert.deepEqual(input.reviewPanels, [2]);
        assert.ok(input.reviewClues.some(clue => clue.line === 1 && clue.recheck));
        return parse({ edits: mistaken ? [correction] : [] });
      });
      assert.deepEqual(calls, ['copyedit', 'verify-copyedit']);
      assert.equal(output.panels[1].dialogue[0].text, mistaken ? correction.text : line);
      if (!mistaken) assert.equal(output, inputStory);
    }
  });

  it('reviews newly generated storyboard text after the scenario dialogue was restored and leaves manual saves alone', async () => {
    const previous = { summary: { value: {}, pages: source }, objectives: { items: [] }, visuals: {},
      scenario: { scenes: story.panels.map(p => ({ page: p.page, action: p.scene, dialogue: p.dialogue })) } };
    const calls = [];
    const output = await generateComicStage(async (_, { body }) => {
      const input = JSON.parse(JSON.parse(body).messages[1].content);
      calls.push(input.assignment ?? 'draw');
      const value = input.assignment === 'copyedit' ? { edits: [edit] } : input.assignment === 'verify-copyedit' ? { edits: [] } : story;
      return Response.json({ choices: [{ message: { content: JSON.stringify(value) }, finish_reason: 'stop' }] });
    }, model, 'storyboard', section, 'ko', settings, previous);
    assert.deepEqual(calls, ['draw', 'copyedit', 'verify-copyedit']);
    assert.equal(output.panels[1].dialogue[0].text, edit.text);
    assert.equal(validateComicStage('storyboard', section, settings, previous, story).panels[1].dialogue[0].text, '차원 두 배에 사흘!');
  });
});
