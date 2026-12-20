import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const origin = 'https://prempredics.com/';
const valid = '#access_token=test-access&refresh_token=test-refresh&type=recovery';
const session = { data: { session: { user: { id: 'reset-user' } } } };

function page(url) {
  const nodes = new Map();
  function element(name) {
    if (!nodes.has(name)) {
      const handlers = {};
      nodes.set(name, {
        hidden: true, dataset: {}, value: '', elements: {}, append() {}, setAttribute() {}, focus() {},
        reset() { for (const field of Object.values(this.elements)) field.value = ''; },
        addEventListener(event, fn) { handlers[event] = fn; },
        fire(event) { return handlers[event]?.({ preventDefault() {} }); },
      });
    }
    return nodes.get(name);
  }
  const document = Object.assign(element('document'), {
    querySelector: key => key === '[data-favorite-team]' ? null : element(key),
    querySelectorAll: () => [],
  });
  const location = Object.assign(new URL(url), { replace(next) { this.next = next; } });
  const window = { location, history: { replaceState(_s, _t, path) { location.href = new URL(path, location).href; } } };
  const context = vm.createContext({ window, document, URL, URLSearchParams, navigator: { onLine: true }, TypeError });
  return { context, element, location, document, window };
}

function entry(url) {
  const app = page(url);
  app.context.resetModule = { startRecovery: link => { app.link = link; } };
  const source = read('assets/js/recovery-link.js').replace(/import\('[^']+'\)/, 'resetModule');
  vm.runInContext(source, app.context);
  return app;
}

async function reset(tail, overrides = {}) {
  const app = entry(origin + 'reset-password.html' + tail);
  const { context, element, document } = app;
  const form = element('[data-reset-form]');
  form.elements = { newPassword: element('new'), confirmPassword: element('confirm') };
  const calls = [];
  const auth = {
    async setSession(input) { calls.push(['verify', input]); return session; },
    async verifyOtp(input) { calls.push(['otp', input]); return session; },
    async updateUser(input) { calls.push(['update', input]); return { data: { user: { id: 'reset-user' } } }; },
    async signOut(input) { calls.push(['logout', input.scope]); return {}; },
    ...overrides,
  };
  context.createPremPredicsClient = options => {
    assert.equal(options.persistSession, false);
    assert.equal(options.detectSessionInUrl, false);
    assert.equal(options.autoRefreshToken, false);
    return { auth };
  };
  await document.fire('DOMContentLoaded');
  const code = read('assets/js/reset-password.js').replace(/^import .*;$/m, '').replace('export ', '');
  const ready = vm.runInContext(code + '\nstartRecovery', context)(app.link);
  return { ...app, calls, ready, form, submit(a, b = a) {
    form.elements.newPassword.value = a;
    form.elements.confirmPassword.value = b;
    return form.fire('submit');
  } };
}

test('fallback URL stays on this site, drops redirects and scrubs credentials on both pages', async () => {
  for (const path of ['', 'index.html', 'login.html']) {
    const p = entry(origin + path + valid + '&next=https://invalid.example');
    assert.equal(p.location.hash, '');
    assert.ok(p.location.next.startsWith('reset-password.html#'));
    assert.ok(!p.location.next.includes('invalid.example'));
    const r = await reset(new URL(p.location.next, origin).hash);
    await r.ready;
    assert.equal(r.location.hash, '');
    assert.equal(r.form.hidden, false);
    assert.equal(r.calls[0][1].access_token, 'test-access');
  }
  assert.equal(entry(origin + '#type=signup&access_token=sample').location.next, undefined);
  assert.equal(entry(origin + 'login.html?mode=recovery').location.next, undefined);
});

test('a delayed verification does not flash an error or use an existing sign-in', async () => {
  const delayed = Promise.withResolvers();
  const p = await reset(valid, { setSession: () => delayed.promise });
  assert.equal(p.form.hidden, true);
  assert.equal(p.element('[data-request-new-link]').hidden, true);
  await p.submit('Example!1234');
  assert.equal(p.calls.length, 0);
  delayed.resolve(session);
  await p.ready;
  assert.equal(p.form.hidden, false);
});

test('an expired, malformed or unrelated callback cannot update a password', async () => {
  for (const tail of ['', '?code=unavailable', '#type=recovery', valid + '&error_code=otp_expired',
    valid.replace('recovery', 'signup'), valid.replace('refresh_token', 'missing'), valid]) {
    const p = await reset(tail, { setSession: async () => ({ error: { status: 401 } }) });
    await p.ready;
    assert.equal(p.form.hidden, true);
    assert.equal(p.element('[data-request-new-link]').hidden, false);
    await p.submit('Example!1234');
    assert.equal(p.calls.length, 0);
  }
});

test('a direct recovery hash is checked once on submit, after password validation', async () => {
  for (const prefix of ['?', '#']) {
    const p = await reset(prefix + 'token_hash=opaque&type=recovery');
    await p.ready;
    assert.equal(p.location.search, '');
    await p.submit('short');
    await p.submit('Example!1234', 'different');
    assert.equal(p.calls.length, 0);
    await Promise.all([p.submit('Example!1234'), p.submit('Example!1234')]);
    assert.deepEqual(p.calls.map(([action]) => action), ['otp', 'update', 'logout']);
    assert.equal(p.calls[0][1].type, 'recovery');
    assert.equal(p.calls[0][1].token_hash, 'opaque');
    assert.equal(p.calls[2][1], 'local');
    assert.equal(p.form.hidden, true);
    assert.equal(p.form.elements.newPassword.value, '');
    assert.match(p.element('[data-back-to-login]').href, /password_reset=success/);
  }
});

test('transient errors allow retry, and sign-out failure cannot undo a successful change', async () => {
  let online = false;
  const p = await reset(valid, {
    async setSession() { if (!online) throw new TypeError('offline'); return session; },
    async signOut() { throw new Error('offline'); },
  });
  await p.ready;
  const retry = p.element('[data-retry-link]');
  assert.equal(retry.hidden, false);
  online = true;
  await retry.fire('click');
  await p.submit('Example!1234');
  assert.equal(p.element('[data-reset-status]').dataset.type, 'success');
  assert.equal(p.calls.filter(([action]) => action === 'update').length, 1);
});

function login(url, auth) {
  const p = page(url);
  const form = p.element('[data-auth-form]');
  form.elements = { email: p.element('[name=email]'), password: p.element('[data-password-input]') };
  Object.assign(p.context, {
    client: { supabase: { auth } }, populateCountryOptions() {},
    FormData: class { get(key) { return key === 'email' ? ' sample@example.com ' : null; } },
  });
  const script = read('assets/js/login.js').replace(/^import .*;$/m, '')
    .replace("import('./supabase-client.js')", 'client');
  vm.runInContext(script, p.context);
  return { ...p, form };
}

test('a slow sign-in check cannot interrupt recovery on the web or in a packaged app', async () => {
  for (const base of [origin, 'https://localhost/', 'capacitor://localhost/']) {
    const delayed = Promise.withResolvers();
    let sent;
    const auth = {
      getUser: () => delayed.promise,
      async resetPasswordForEmail(email, opts) { sent = [email, opts.redirectTo]; return {}; },
    };
    const p = login(base + 'login.html', auth);
    await tick();
    p.element('[data-forgot-password]').fire('click');
    delayed.resolve({ data: { user: { id: 'already-signed-in' } } });
    await tick();
    assert.equal(p.location.next, undefined);
    assert.equal(p.form.elements.password.disabled, true);
    await p.form.fire('submit');
    assert.deepEqual(sent, ['sample@example.com', origin + 'reset-password.html']);
    assert.equal(p.element('[data-auth-message]').dataset.type, 'success');
    p.element('[data-recovery-back]').fire('click');
    assert.equal(p.form.elements.password.disabled, false);
  }
});

test('direct recovery and success pages are usable even with another account signed in', async () => {
  const auth = { getUser: async () => ({ data: { user: { id: 'other' } } }) };
  const normal = login(origin + 'login.html', auth);
  const recovery = login(origin + 'login.html?mode=recovery', auth);
  const success = login(origin + 'login.html?password_reset=success', auth);
  await tick();
  assert.equal(normal.location.next, 'index.html');
  assert.equal(recovery.location.next, undefined);
  assert.equal(success.location.next, undefined);
  assert.equal(recovery.form.elements.password.disabled, true);
  assert.equal(success.element('[data-auth-message]').dataset.type, 'success');
});

test('the service worker never caches token-bearing page requests', () => {
  const ctx = vm.createContext({ self: { addEventListener() {}, location: { origin: new URL(origin).origin } } });
  vm.runInContext(read('service-worker.js'), ctx);
  for (const url of ['reset-password.html', '?type=recovery', 'login.html?token_hash=opaque', '?code=test']) {
    assert.equal(ctx.isPasswordResetDocument(new URL(url, origin)), true);
  }
  assert.equal(ctx.isPasswordResetDocument(new URL('index.html', origin)), false);
});
