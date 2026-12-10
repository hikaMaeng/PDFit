const byId = (id) => document.getElementById(id);

const authentication = byId('authentication');
const proof = byId('proof');
const status = byId('status');
const error = byId('error');
const buttons = document.querySelectorAll('main button');

let account = null;
let busy = false;

function renderProof({ files, cache }) {
  const rows = files.map(({ path, revision, label }) => {
    const row = document.createElement('tr');
    for (const value of [path, revision, label]) {
      const cell = document.createElement('td');
      cell.textContent = value ?? '';
      row.append(cell);
    }
    return row;
  });
  byId('file-rows').replaceChildren(...rows);
  byId('empty-files').hidden = files.length > 0;
  byId('files').hidden = files.length === 0;
  byId('cache-display').textContent = cache ?? 'Cache is empty.';
  const fields = files.map(({ path, revision, label }) => ({ path, revision, label }));
  byId('proof-details').textContent = JSON.stringify({ files: fields, cache }, null, 2);
}

function setAccount(next) {
  account = next;
  byId('active-email').textContent = next?.email ?? '';
  renderProof({ files: [], cache: null });
  for (const form of proof.querySelectorAll('form')) form.reset();
  authentication.hidden = Boolean(next);
  proof.hidden = !next;
}

async function request(path, { body, proofRequest = false, allowUnauthorized = false } = {}) {
  const headers = new Headers();
  if (proofRequest) {
    if (!account) throw new Error('Sign in to use the fixture.');
    headers.set('x-pdfit-account', account.accountId);
  }
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  const response = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'same-origin',
    cache: 'no-store',
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (response.status === 401 && allowUnauthorized) return null;
  if (proofRequest && (response.status === 401 || response.status === 409)) {
    setAccount(null);
    throw new Error('The browser session changed. Sign in or reload.');
  }
  if (!response.ok) throw new Error(`Request failed (${response.status}).`);
  return response;
}

async function refreshProof() {
  const response = await request('/proof', { proofRequest: true });
  renderProof(await response.json());
}

async function run(action) {
  if (busy) return;
  busy = true;
  for (const button of buttons) button.disabled = true;
  error.hidden = true;
  error.textContent = '';
  status.textContent = 'Working…';
  try {
    status.textContent = await action();
  } catch (failure) {
    status.textContent = account ? 'Signed in.' : 'Signed out.';
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    busy = false;
    for (const button of buttons) button.disabled = false;
  }
}

function onSubmit(id, action) {
  byId(id).addEventListener('submit', (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    void run(() => action(values, form));
  });
}

async function authenticate(path, values, form) {
  const response = await request(path, { body: values });
  setAccount(await response.json());
  form.reset();
  await refreshProof();
  return 'Signed in.';
}

onSubmit('sign-in', (values, form) => authenticate('/api/auth/sign-in/email', values, form));

onSubmit('enrollment-start', async (values) => {
  await request('/api/auth/enroll/start', { body: values });
  byId('verification-email').value = values.email;
  return 'Enrollment code requested.';
});

onSubmit('enrollment-finish', (values, form) => authenticate('/api/auth/enroll/finish', values, form));

async function changeProof(path, body, message) {
  await request(path, { body, proofRequest: true });
  await refreshProof();
  return message;
}

onSubmit('cache-form', (values) => changeProof('/proof/cache', values, 'Cache saved.'));
onSubmit('label-form', (values) => changeProof('/proof/label', values, 'Personal label saved.'));
onSubmit('source-form', (values) => changeProof('/proof/source', values, 'Source change applied.'));

byId('refresh-proof').addEventListener('click', () => void run(async () => {
  await refreshProof();
  return 'Proof refreshed.';
}));

byId('reconcile-folder').addEventListener('click', () => void run(() =>
  changeProof('/proof/refresh', {}, 'Folder reconciled.')));

byId('sign-out').addEventListener('click', () => void run(async () => {
  await refreshProof();
  await request('/api/auth/sign-out', { body: {} });
  setAccount(null);
  return 'Signed out.';
}));

void run(async () => {
  const response = await request('/api/auth/get-session', { allowUnauthorized: true });
  setAccount(response ? await response.json() : null);
  if (!account) return 'Signed out.';
  await refreshProof();
  return 'Signed in.';
});
