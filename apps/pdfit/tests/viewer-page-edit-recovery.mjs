import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PDFDocument } from 'pdf-lib';

function docker(args, input) {
  const result = spawnSync('docker', args, { input, encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

const container = process.env.PDFIT_TEST_CONTAINER;
const output = process.env.PDFIT_TEST_OUTPUT;
assert.match(container ?? '', /^pdfit-page-edit-repair-[\w-]+$/);
assert.ok(output);
const [id, tmpfs, binds, autoRemove] = docker(['inspect', '-f',
  '{{.Id}}|{{json .HostConfig.Tmpfs}}|{{json .HostConfig.Binds}}|{{.HostConfig.AutoRemove}}', container]).split('|');
assert.ok(JSON.parse(tmpfs)?.['/app/data']);
assert.ok(!JSON.parse(binds)?.length);
assert.equal(autoRemove, 'true');
const address = docker(['port', id, '15201/tcp']);
assert.match(address, /^127\.0\.0\.1:\d+$/);
const origin = `http://${address}`;
const sql = (statement) => docker(['exec', '-i', id, 'psql', '-X', '-At', '-h', '/var/run/postgresql',
  '-U', 'postgres', '-d', 'books', '-v', 'ON_ERROR_STOP=1'], statement);
const book = { folder: 'RecoveryFixture', filename: 'recovery.pdf' };
const file = `/api/folders/${book.folder}/files/${book.filename}`;
const outline = `/api/outlines/${book.folder}/${book.filename}`;
const json = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
async function request(route, options, status = 200) {
  const response = await fetch(origin + route, options);
  assert.equal(response.status, status, `${route} ${response.status === status ? '' : await response.text()}`);
  return response;
}

await request('/api/folders', json('POST', { name: book.folder }));
try {
  const pdf = await PDFDocument.create();
  for (const text of ['First fixture page', 'Second fixture page']) pdf.addPage().drawText(text);
  const upload = new FormData();
  upload.set('files', new Blob([await pdf.save()], { type: 'application/pdf' }), book.filename);
  await request(`/api/folders/${book.folder}/files`, { method: 'POST', body: upload });
  await request(outline, json('PUT', { entries: [{ key: '0', title: 'Chapter', page: 2, depth: 0 }] }));
  sql(`INSERT INTO book_bot_sessions(folder, filename, turns) VALUES ('RecoveryFixture', 'recovery.pdf',
    '[{"id":"bf3971e7-c0cb-4df6-8466-39cf362cb5bb","question":"Where?","answer":"[PDF p. 2]", "addedPages":[{"page":2,"tokens":12}]}]');`);
  const page = { ...book, pageIndex: 1 };
  const source = await (await request('/api/ocr/page', json('POST', page))).json();
  await request('/api/ocr/page', json('PUT', { ...page, revision: source.revision, text: 'Manual correction fixture' }));
  const { revision } = await (await request(`${file}/page-edit`)).json();
  const cache = () => docker(['exec', id, 'ls', '-l', '/app/data/ocr']);
  const beforeCache = cache();
  const diskBefore = docker(['exec', id, 'stat', '-c', '%y %s', `/app/data/books/${book.folder}/${book.filename}`]);
  sql(`CREATE FUNCTION page_edit_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test deferred failure'; END $$;
       CREATE CONSTRAINT TRIGGER page_edit_test_fail AFTER UPDATE ON books DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
       WHEN (NEW.folder = 'RecoveryFixture') EXECUTE FUNCTION page_edit_test_fail();`);
  const form = new FormData();
  Object.entries({ revision, operation: 'insert-before', page: '2' }).forEach(([key, value]) => form.set(key, value));
  await request(`${file}/page-edit`, { method: 'PATCH', body: form }, 500);
  const failedCache = cache();
  const diskAfter = docker(['exec', id, 'stat', '-c', '%y %s', `/app/data/books/${book.folder}/${book.filename}`]);
  const pending = "FROM pdf_page_edit_pending WHERE folder = 'RecoveryFixture'";
  assert.equal(sql(`SELECT count(*) ${pending}`), '1');
  const previous = JSON.parse(sql(`SELECT entry->'previous' ${pending}`));
  assert.equal(previous.modifiedAt, sql("SELECT source_modified_at FROM book_outlines WHERE folder = 'RecoveryFixture'"));
  assert.equal(sql("SELECT entries->0->>'page' FROM book_outlines WHERE folder = 'RecoveryFixture'"), '2');
  assert.ok(beforeCache.includes(`v2-${previous.cacheStamp}.p1.json`));
  await request(file, undefined, 503);
  sql('DROP TRIGGER page_edit_test_fail ON books; DROP FUNCTION page_edit_test_fail();');
  const after = await (await request(`${file}/page-edit`)).json();
  assert.notEqual(after.revision, revision);
  assert.equal(sql(`SELECT count(*) ${pending}`), '0');
  assert.equal((await (await request(outline)).json()).entries[0].page, 3);
  assert.equal(sql("SELECT turns->0->'addedPages'->0->>'page' FROM book_bot_sessions WHERE folder = 'RecoveryFixture'"), '3');
  assert.deepEqual(JSON.parse(sql("SELECT turns->0->'pageMap' FROM book_bot_sessions WHERE folder = 'RecoveryFixture'")), [[1, 0], [2, 1]]);
  const recoveredPdf = await PDFDocument.load(await (await request(file)).arrayBuffer());
  assert.equal(recoveredPdf.getPageCount(), 3);
  const afterCache = cache();
  const ocrResponse = await fetch(`${origin}/api/ocr/page?${new URLSearchParams({ ...book, pageIndex: '2' })}`);
  const result = { origin, editStatus: 500, blockedReadStatus: 503, recoveredPages: recoveredPdf.getPageCount(),
    outlinePage: 3, botCitationPage: 3, ocrStatus: ocrResponse.status, beforeCache, failedCache, afterCache, diskBefore, diskAfter };
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'recovery-result.json'), JSON.stringify(result, null, 2));
  assert.equal(ocrResponse.status, 200, JSON.stringify(result));
  assert.equal((await ocrResponse.json()).text, 'Manual correction fixture');
  assert.equal((await (await request(outline)).json()).entries[0].page, 3);
  console.log('PASS Deferred commit failure is visible, then PDF and metadata recover exactly once with the corrected OCR text');
} finally {
  sql('DROP TRIGGER IF EXISTS page_edit_test_fail ON books; DROP FUNCTION IF EXISTS page_edit_test_fail();');
  await request(`/api/folders/${book.folder}`, { method: 'DELETE' });
}
