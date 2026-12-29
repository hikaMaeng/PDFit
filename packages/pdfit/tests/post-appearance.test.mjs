import assert from 'node:assert/strict';
import test from 'node:test';
import { createPostAppearance } from '../dist/front/model/postAppearance.js';

function fixture(dark = false) {
  const saved = new Map([['pdfit.color-mode', 'light'], ['pdfit.color-mode.account.reader', 'dark']]);
  const media = Object.assign(new EventTarget(), { matches: dark });
  const browser = Object.assign(new EventTarget(), {
    matchMedia(query) {
      assert.equal(query, '(prefers-color-scheme: dark)');
      return media;
    },
    localStorage: {
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: key => saved.delete(key),
    },
  });
  const change = value => {
    media.matches = value;
    media.dispatchEvent(new Event('change'));
  };
  return { browser, saved, change };
}

test('post follows live OS changes until pinned, including a pin matching the current mode', () => {
  const { browser, saved, change } = fixture(true);
  const original = new Map(saved);
  const post = createPostAppearance(browser);
  const updates = [];
  const unsubscribe = post.subscribe(() => updates.push(post.snapshot()));
  assert.equal(post.choice, 'system');
  assert.equal(post.mode(), 'dark');
  change(false);
  assert.equal(updates.at(-1), 'system:light');
  post.select('light');
  change(true);
  assert.equal(post.mode(), 'light');
  assert.equal(createPostAppearance(browser).choice, 'light');
  post.select('dark');
  change(false);
  assert.equal(createPostAppearance(browser).mode(), 'dark');
  post.select('system');
  assert.equal(post.mode(), 'light');
  assert.deepEqual(saved, original);
  unsubscribe();
  const count = updates.length;
  change(true);
  assert.equal(updates.length, count);
});

test('post syncs with other tabs and ignores unrelated settings and invalid choices', () => {
  const { browser, saved } = fixture();
  const key = 'pdfit.post.theme';
  saved.set(key, 'invalid');
  const post = createPostAppearance(browser);
  let updates = 0;
  const unsubscribe = post.subscribe(() => updates++);
  const send = key => browser.dispatchEvent(Object.assign(new Event('storage'), { key }));
  assert.equal(post.choice, 'system');
  saved.set(key, 'dark');
  send('pdfit.color-mode');
  assert.equal(updates, 0);
  send(key);
  assert.equal(post.mode(), 'dark');
  saved.clear();
  send(null);
  assert.equal(post.choice, 'system');
  assert.equal(updates, 2);
  unsubscribe();
});

test('when storage is blocked, a guest can still switch and reset the theme', () => {
  const { browser } = fixture();
  Object.defineProperty(browser, 'localStorage', { get() { throw Error('blocked'); } });
  const post = createPostAppearance(browser);
  const unsubscribe = post.subscribe(() => {});
  assert.equal(post.mode(), 'light');
  post.select('dark');
  assert.equal(post.mode(), 'dark');
  post.select('system');
  assert.equal(post.mode(), 'light');
  unsubscribe();
});
