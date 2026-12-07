import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { displayArtifacts, generateComicStage, validateComicStage } from '../dist/server/study-comic/pipeline.js';
import { generateComicStoryboard, requestComicJson } from '../dist/server/study-comic/generate.js';

const section = { key: 'flow', title: 'Flow', first: 8, last: 9 };
const settings = { background: 'A workshop', characters: [
  { name: 'Mina', persona: 'Repairs faulty machines', appearance: 'Smock', photos: [], id: 'actor', importance: 1 },
] };
const previous = {
  summary: { pages: [{ page: 8, text: 'The path is\ncontinuous in time.' }, { page: 9, text: 'A separate example.' }], value: {} },
  objectives: { items: [{ page: 8, goal: 'Find the missing position', misconception: 'Instant jumps', check: 'Trace a route' }] },
};
const draft = { scenes: [{ page: 8, action: 'Point to the board', dialogue: [{ speaker: 'c1', text: 'It is continuous.' }] },
  { page: 8, action: 'Repeat the rule', dialogue: [] }] };
const scenes = [{ page: 8, action: 'Connect the torn ends of the route', dialogue: [{ speaker: 'c1', text: 'Who took out this bit?' }] },
  { page: 8, action: 'The cart rolls through the gap on the repaired track.', dialogue: [] }];
const evidence = { objective: 1, scene: 2, source: 1, line: 0 };
function runEditorialReview(rows, saved = previous, repairedRows = rows) {
  let calls = 0;
  return generateComicStage(async (_url, { body }) => {
    const input = JSON.parse(JSON.parse(body).messages[1].content);
    if (input.assignment === 'citations') {
      assert.deepEqual(input.scenes, scenes);
      assert.equal(input.objectiveSources[0].page, 8);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ evidence: repairedRows }) }, finish_reason: 'stop' }] });
    }
    assert.equal(input.background, settings.background);
    calls++;
    if (calls === 1) assert.deepEqual(input.pages, [saved.summary.pages[0]]);
    else {
      assert.deepEqual(input.draft, draft);
      if (input.assignment === 'critique') assert.deepEqual(input.sources[0], { id: 1, page: 8, quote: saved.summary.pages[0].text });
      else assert.deepEqual(input.objectiveSources[0], { objective: 1, page: 8, sources: [{ id: 1, quote: saved.summary.pages[0].text }] });
    }
    const reply = calls === 1 ? draft : input.assignment === 'critique'
      ? { notes: [{ scene: 2, problem: 'The choice is hidden', fix: 'Show the trace' }] } : { scenes, evidence: rows };
    if (calls > 2) assert.equal(input.notes[0].fix, 'Show the trace');
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] });
  }, { baseUrl: 'http://example.test/v1', model: 'text' }, 'scenario', section, 'en', settings, saved);
}

describe('study comic episode editing', () => {
  it('uses the revised story and resolves objective evidence against OCR and revised actions', async () => {
    const story = await runEditorialReview([evidence]);
    assert.deepEqual(story, { scenes, evidence: [{ objective: 1, scene: 2, page: 8,
      sourceQuote: previous.summary.pages[0].text, sceneQuote: scenes[1].action }] });
    assert.deepEqual(displayArtifacts({ scenario: story }), { scenario: { scenes } });
    const edited = validateComicStage('scenario', section, settings, previous, { scenes: draft.scenes, evidence: story.evidence });
    assert.deepEqual(edited, draft);
  });
  it('rejects a different source page, an absent scene, or a nonexistent line in a silent scene', async () => {
    for (const change of [{ source: 2 }, { scene: 3 }, { line: 1 }]) {
      await assert.rejects(() => runEditorialReview([{ ...evidence, ...change }]), { code: 'script' });
    }
  });
  it('requires evidence for every distinct objective', async () => {
    const two = { ...previous, objectives: { items: [...previous.objectives.items, { ...previous.objectives.items[0], goal: 'Check the trace' }] } };
    for (const rows of [[], [evidence], [evidence, evidence]]) {
      await assert.rejects(() => runEditorialReview(rows, two), { code: 'script' });
    }
  });
  it('repairs a stray chapter-wide passage number without rewriting the approved scenes', async () => {
    const result = await runEditorialReview([{ ...evidence, source: 160 }], previous, [evidence]);
    assert.deepEqual(result.scenes, scenes);
    assert.equal(result.evidence[0].sourceQuote, previous.summary.pages[0].text);
  });

  it('keeps the approved dialogue in reader order when the artist writes a later reveal into the opening', async () => {
    const original = { scenes: [
      { page: 8, action: 'Lose the parcel', dialogue: [{ speaker: 'c1', text: 'My parcel!' }] },
      { page: 8, action: 'Follow its trace', dialogue: [] },
      { page: 9, action: 'Recover it', dialogue: [{ speaker: 'c1', text: 'Under the bridge!' }] },
    ] };
    const response = async (_url, { body }) => {
      const { panelBeats } = JSON.parse(JSON.parse(body).messages[1].content);
      assert.deepEqual(panelBeats.map(({ actions }) => actions[0]), original.scenes.map(({ action }) => action));
      const story = { title: 'Parcel', panels: panelBeats.map((beat) => ({ scene: beat.actions[0],
        page: beat.pages[0], lesson: 'Flow', cast: [], dialogue: [{ speaker: 'c1', text: 'Under the bridge!' }] })) };
      return Response.json({ choices: [{ message: { content: JSON.stringify(story) }, finish_reason: 'stop' }] });
    };
    const result = await generateComicStoryboard(response, { baseUrl: 'http://example.test/v1', model: 'text' },
      section, previous.summary.pages, 'en', settings, { scenario: original });
    assert.deepEqual(result.panels.map(({ dialogue }) => dialogue), original.scenes.map(({ dialogue }) => dialogue));
    assert.deepEqual(result.panels.map(({ cast }) => cast), [['c1'], [], ['c1']]);
  });

  it('reads a fenced JSON episode before the editor notes and requests JSON grammar after invalid syntax', async () => {
    const payloads = [];
    const result = await requestComicJson(async (_url, { body }) => {
      payloads.push(JSON.parse(body));
      const content = payloads.length === 1 ? '{"bad":unquoted}' : '\x60\x60\x60json\n{"good":true}\n\x60\x60\x60\nEditorial notes.';
      return Response.json({ choices: [{ message: { content }, finish_reason: 'stop' }] });
    }, { baseUrl: 'http://example.test/v1', model: 'qwen4-35b' }, 'Write JSON', {}, json => json);
    assert.deepEqual(result, { good: true });
    assert.equal(payloads[0].response_format, undefined);
    assert.equal(payloads[1].response_format.type, 'json_schema');
  });
});
