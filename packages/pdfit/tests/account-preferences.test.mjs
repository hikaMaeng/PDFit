import assert from 'node:assert/strict';
import test from 'node:test';

test('account preferences replace pre-login state and ignore storage events for other accounts', async () => {
  const saved = new Map([
    ['pdfit.language', 'es'], ['pdfit.color-mode', 'light'], ['pdfit.viewer.background', '#ffffff'],
    ['pdfit.media.camera.device', 'old-camera'], ['pdfit.media.microphone.device', 'old-mic'],
    ['pdfit.media.gestureRules.v2', '[]'], ['pdfit.library.view', 'covers'],
    ['pdfit.language.account.alice', 'ko'], ['pdfit.media.camera.device.account.alice', 'camera-a'],
    ['pdfit.language.account.bob', 'fr'], ['pdfit.media.gestureRules.v2.account.bob', '[]'],
  ]);
  const original = new Map(saved);
  const storage = {
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => saved.set(key, value),
    removeItem: key => saved.delete(key),
  };
  const events = new EventTarget();
  globalThis.localStorage = storage;
  globalThis.window = Object.assign(events, { localStorage: storage });
  globalThis.document = { documentElement: {} };
  const notify = key => events.dispatchEvent(Object.assign(new Event('storage'), { key, newValue: saved.get(key) }));
  const { pdfitLanguagePreferenceModel: language } = await import('../dist/front/model/languagePreference.js');
  const { pdfitAppearancePreferenceModel: theme } = await import('../dist/front/model/appearancePreference.js');
  const { viewerBackgroundPreference: background } = await import('../dist/front/model/viewerBackgroundPreference.js');
  const { libraryViewPreference: library } = await import('../dist/front/model/libraryViewPreference.js');
  const { gestureBindings: gestures } = await import('../dist/front/model/media-inputs/gestureBindings.js');
  const { mediaInputSettings: inputs } = await import('../dist/front/model/media-inputs/settings.js');
  const { saveDevice } = await import('../dist/front/model/media-inputs/devices.js');
  const { getPopupFontSizePreference } = await import('../dist/front/model/viewerPopupFontSize.js');
  const { getPopupPreference } = await import('../dist/front/model/viewerPopupGeometry.js');
  const { readSpreadCoverPreference, writeSpreadCoverPreference } = await import('../dist/front/viewer/spreadPairing.js');
  const { configurePdfitBrowserAccount } = await import('../dist/front/model/browserAccount.js');
  assert.equal(language.language, 'es');
  assert.equal(theme.mode, 'light');
  assert.equal(inputs.camera.deviceId, 'old-camera');
  assert.equal(gestures.rules.length, 0);
  assert.equal(library.view, 'covers');

  configurePdfitBrowserAccount('alice');
  assert.equal(language.language, 'ko');
  assert.equal(document.documentElement.lang, 'ko');
  assert.equal(theme.mode, 'dark');
  assert.equal(background.getColor(), '#3a3a3a');
  assert.equal(library.view, 'list');
  assert.equal(inputs.camera.deviceId, 'camera-a');
  assert.equal(inputs.microphone.deviceId, '');
  assert.equal(gestures.rules.length, 2);
  assert.deepEqual(saved, original);
  const unsubscribe = language.subscribe(() => {});
  notify('pdfit.language.account.bob');
  notify('pdfit.color-mode');
  notify('pdfit.viewer.background');
  notify('pdfit.media.gestureRules.v2.account.bob');
  notify('pdfit.library.view');
  assert.equal(language.language, 'ko');
  assert.equal(theme.mode, 'dark');
  assert.equal(background.getColor(), '#3a3a3a');
  assert.equal(gestures.rules.length, 2);
  assert.equal(library.view, 'list');

  language.setLanguage('ja');
  theme.setMode('light');
  background.select('#18181b');
  gestures.remove(gestures.rules[0].id);
  saveDevice('microphone', 'mic-a');
  library.select('covers');
  writeSpreadCoverPreference('alone');
  assert.equal(readSpreadCoverPreference(), 'alone');
  getPopupFontSizePreference('book', 'bot').adjust(1);
  const rect = { x: 4, y: 6, width: 220, height: 320 };
  getPopupPreference('bot', 'book').save(rect);
  for (const [key, value] of original) {
    if (!key.endsWith('.account.alice')) assert.equal(saved.get(key), value, key);
  }
  const own = key => saved.get(key + '.account.alice');
  assert.equal(own('pdfit.language'), 'ja');
  assert.equal(own('pdfit.color-mode'), 'light');
  assert.equal(own('pdfit.viewer.background'), '#18181b');
  assert.equal(own('pdfit.media.microphone.device'), 'mic-a');
  assert.equal(JSON.parse(own('pdfit.media.gestureRules.v2')).length, 1);
  assert.equal(own('pdfit.library.view'), 'covers');
  assert.equal(own('pdfit.viewer.spreadCover'), 'alone');
  assert.equal(own('pdfit.viewerPopupFontSize.v1:bot:book'), '15');
  assert.deepEqual(JSON.parse(own('pdfit.viewerPopup.v1:bot:book')), rect);

  saved.set('pdfit.language.account.alice', 'ar');
  notify('pdfit.language.account.alice');
  assert.equal(language.language, 'ar');
  assert.equal(document.documentElement.dir, 'rtl');
  saved.delete('pdfit.color-mode.account.alice');
  notify('pdfit.color-mode.account.alice');
  assert.equal(theme.mode, 'dark');
  assert.throws(() => configurePdfitBrowserAccount('bob'), /reload/);
  unsubscribe();
});
