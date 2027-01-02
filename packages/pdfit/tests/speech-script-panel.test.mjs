import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// Use the production renderer for this client-only panel and resolve MUI's Node entries.
process.env.NODE_ENV = 'production';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@mui/icons-material/')) {
      const { url } = next(specifier + '.js', context);
      return { shortCircuit: true, url: `data:text/javascript,import icon from '${url}'; export default icon.default` };
    }
    if (specifier === '@mui/material/Typography') {
      const { url } = next('@mui/material', context);
      return { shortCircuit: true, url: `data:text/javascript,export { Typography as default } from '${url}'` };
    }
    return next(specifier === '@mui/material/styles' ? '@mui/material/node/styles/index.js' : specifier, context);
  },
});
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { PageSpeechScriptPanel } = await import('../dist/front/components/PageSpeechScriptPanel.js');
const { pageSpeechScriptModel: script } = await import('../dist/front/model/pageSpeechScript.js');
hooks.deregister();

test('only the editor shows sentence actions, and cancelling keeps the cached audio', () => {
  script.value = { scriptRevision: 's', sentences: ['Hello', 'World'], lineIds: ['a', 'b'] };
  script.markAudioReady('s', 'b');
  const render = () => renderToStaticMarkup(createElement(PageSpeechScriptPanel));
  function checkReading() {
    const html = render();
    assert.equal(html.match(/<li\b/g)?.length, 2);
    assert.doesNotMatch(html.slice(html.indexOf('<ol')), /<button\b/);
    assert.match(html, /aria-label="낭독 대본 삭제"/);
  }
  checkReading();
  script.beginEdit();
  const editor = render();
  assert.equal(editor.match(/aria-label="대본 줄 삭제"/g)?.length, 2);
  assert.equal(editor.match(/aria-label="이 줄의 음성 캐시 삭제"/g)?.length, 1);
  script.clearDraftAudio(1);
  assert.equal(script.canSave, true);
  assert.deepEqual(script.draft.map(({ id, text }) => [id, text]), [['a', 'Hello'], [undefined, 'World']]);
  assert.doesNotMatch(render(), /aria-label="이 줄의 음성 캐시 삭제"/);
  script.cancel();
  assert.equal(script.audioReady('b'), true);
  checkReading();
});
