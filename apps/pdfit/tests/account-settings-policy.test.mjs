import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readSettingsGrants } from '../dist/server/accounts/settings.js';

test('settings import accepts AI grants alone and discards obsolete relay fields', async t => {
  const state = await mkdtemp(path.join(tmpdir(), 'pdfit-grants-'));
  t.after(() => rm(state, { recursive: true }));
  await mkdir(path.join(state, 'config'));
  const save = entries => writeFile(path.join(state, 'config', 'account-settings.json'), JSON.stringify(entries));
  const grant = { accountId: 'owner', ai: ['https://models.example/v1/'] };
  await save([grant]);
  assert.deepEqual(await readSettingsGrants(state), [grant]);
  await save([{ ...grant, comicAi: 'obsolete', image: { override: 'unused' } }]);
  assert.deepEqual(await readSettingsGrants(state), [grant]);
  await save([grant, grant]);
  await assert.rejects(readSettingsGrants(state), /Invalid account settings grant/);
  await save([{ ...grant, ai: ['file:///invalid'] }]);
  await assert.rejects(readSettingsGrants(state), /Invalid account settings grant/);
});
