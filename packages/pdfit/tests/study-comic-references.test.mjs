import assert from 'node:assert/strict';
import { it } from 'node:test';
import sharp from 'sharp';
import { comicCast, generateComicImage } from '../dist/server/study-comic/generate.js';
import { createReferenceDescriptions, panelReferences } from '../dist/server/study-comic/references.js';

const characters = ['Miner', 'Scout', 'Pilot'].map((name, index) => ({
  id: `c${index + 1}`, name, persona: 'Observant', appearance: `coat ${index + 1}`,
}));
const settings = { background: '', characters: characters.map((actor, index) => ({
  ...actor, id: `profile-${index}`, photos: [`photo-${index}`],
})) };
const panel = { frame: 'wide', cast: ['c1', 'c3'], scene: 'Miner pulls the lever; Pilot steadies the table.', dialogue: [] };
const png = await sharp({ create: { width: 8, height: 4, channels: 3, background: '#123456' } }).png().toBuffer();
const endpoint = { baseUrl: 'http://fixture.test/v1', model: 'draw', apibond: true };
const signal = new AbortController().signal;

it('selects references from the frozen cast and sends identified PNGs to an explicit edit model', async () => {
  const lookups = [];
  const refs = await panelReferences(settings, panel, { characters }, {
    photo: async (owner, id) => { lookups.push([owner, id]); return png; },
  });
  assert.deepEqual(lookups, [['profile-0','photo-0'], ['profile-2','photo-2']]);
  const request = async (url, init) => {
    assert.equal(url, 'http://fixture.test/v1/images/edits');
    const form = await new Response(init.body, { headers: init.headers }).formData();
    assert.equal(form.get('model'), 'reference-capable');
    assert.equal(form.get('size'), '1536x1024');
    assert.match(form.get('prompt'), /basalt observatory/);
    assert.match(form.get('prompt'), /Replace the reference backdrop/);
    assert.match(form.get('prompt'), /Reference image 1 depicts Miner\. Reference image 2 depicts Pilot\./);
    const files = form.getAll('image[]');
    assert.equal(files.length, 2);
    for (const file of files) {
      assert.equal(file.type, 'image/png');
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), png);
    }
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  };
  await generateComicImage(request, { ...endpoint, editModel: 'reference-capable' }, panel,
    { characters, background: 'A basalt observatory with one brass telescope.' }, 'seed', signal, refs);
  const changed = [{ ...characters[0], name: 'Different character' }];
  assert.deepEqual(await panelReferences(settings, panel, { characters: changed }, { photo: () => assert.fail() }), []);
});

it('keeps the correct profile after renaming or reordering, even when a previous photo was removed', async () => {
  const frozen = comicCast(settings);
  const renamed = { ...settings.characters[0], name: 'Captain', appearance: 'new coat', photos: ['removed', 'replacement'] };
  const changed = { ...settings, characters: [settings.characters[2], settings.characters[1], renamed] };
  const available = { photo: async (_owner, id) => id === 'replacement' || id === 'photo-2' ? png : null };
  const refs = await panelReferences(changed, panel, { characters: frozen }, available);
  assert.deepEqual(refs.map(({ name, id }) => [name, id]), [['Miner', 'replacement'], ['Pilot', 'photo-2']]);
  const reordered = { ...settings, characters: [...settings.characters].reverse() };
  const legacy = await panelReferences(reordered, panel, { characters }, { photo: async () => png });
  assert.deepEqual(legacy.map(({ id }) => id), ['photo-0', 'photo-2']);
  assert.deepEqual(await panelReferences(changed, panel, { characters: frozen }, { photo: async () => null }), []);
});

it('honors local illustrator Retry-After and does not retry an ambiguous 503', async () => {
  const local = { baseUrl: 'http://fixture.test/v1', model: 'flux' };
  let calls = 0;
  const start = Date.now();
  await generateComicImage(async () => {
    if (++calls === 1) return Response.json({ error: { code: 'model_busy' } }, { status: 503, headers: { 'Retry-After': '2' } });
    assert.ok(Date.now() - start >= 1900);
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  }, local, panel, { characters }, 'local', signal);
  assert.equal(calls, 2);
  let failures = 0;
  await assert.rejects(generateComicImage(async () => {
    failures++;
    return Response.json({ error: { code: 'upstream_failed' } }, { status: 503 });
  }, local, panel, { characters }, 'local', signal), { code: 'image' });
  assert.equal(failures, 1);
});

it('describes a real photo once for a text-only image model and passes the visible traits into subsequent art', async () => {
  const describe = createReferenceDescriptions();
  const ref = { name: 'Miner', id: 'photo', png };
  const vision = { ...endpoint, model: 'vision' };
  let count = 0;
  const identify = async (_url, init) => {
    count++;
    const payload = JSON.parse(init.body);
    assert.equal(payload.messages[1].content[0].image_url.url, `data:image/png;base64,${png.toString('base64')}`);
    return Response.json({ choices: [{ message: { content: 'copper braid' }, finish_reason: 'stop' }] });
  };
  const descriptions = await describe(identify, vision, [ref], signal);
  assert.deepEqual(await describe(identify, vision, [ref], signal), descriptions);
  assert.equal(count, 1);
  await generateComicImage(async (url, init) => {
    assert.match(url, /images\/generations$/);
    assert.match(JSON.parse(init.body).prompt, /Miner: copper braid/);
    return Response.json({ data: [{ b64_json: png.toString('base64') }] });
  }, endpoint, panel, { characters }, 'seed', signal, [ref], descriptions);
});

it('draws with a local dependency without sending the prompt or reference over HTTP', async () => {
  const references = [{ name: 'Miner', id: 'photo-0', png }];
  const inputs = [];
  const model = {
    model: 'flux',
    editModel: 'flux',
    async draw(input, abort) {
      assert.equal(abort.aborted, false);
      inputs.push(input);
      return png;
    },
  };
  const source = { characters, background: 'The observatory' };
  const image = await generateComicImage(assert.fail, model, panel, source, 'local-seed', signal, references);
  await generateComicImage(assert.fail, model, panel, source, 'local-seed', signal, references);
  assert.deepEqual(inputs[0], inputs[1]);
  assert.deepEqual([inputs[0].width, inputs[0].height], [1536, 1024]);
  assert.deepEqual(inputs[0].references, [png]);
  assert.match(inputs[0].prompt, /The observatory/);
  assert.deepEqual((await sharp(image).metadata()).format, 'png');
});
