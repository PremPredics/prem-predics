import { createPremPredicsClient } from './supabase-factory.js';

const form = document.querySelector('[data-reset-form]');
const submit = document.querySelector('[data-reset-submit]');
const status = document.querySelector('[data-reset-status]');
const request = document.querySelector('[data-request-new-link]');
const retry = document.querySelector('[data-retry-link]');
const login = document.querySelector('[data-back-to-login]');
const heading = document.querySelector('[data-reset-heading]');
const intro = document.querySelector('[data-reset-intro]');

function message(text, type = 'info') {
  status.textContent = text;
  status.dataset.type = type;
}

function invalid(text = 'This link is invalid or has expired. Open the newest email or request a new link.') {
  form.reset();
  form.hidden = true;
  heading.textContent = 'Request a new link';
  intro.hidden = true;
  retry.hidden = true;
  request.hidden = false;
  message(text, 'error');
}

function connectionError(error) {
  return !navigator.onLine || error instanceof TypeError || error?.status === 0
    || error?.status >= 500 || error?.name === 'AuthRetryableFetchError';
}

export async function startRecovery(link) {
  if (link.has('error') || link.has('error_code')) return invalid();
  if (link.has('code')) {
    // This site requests cross-device links. An old PKCE code needs the
    // verifier held by the original browser and must never use a saved login.
    return invalid('This link needs the browser where it was requested. Request a new link to reset your password on this device.');
  }
  const access = link.get('access_token');
  const refresh = link.get('refresh_token');
  const tokenHash = link.get('token_hash');
  if (link.get('type') !== 'recovery' || !(tokenHash || (access && refresh))) return invalid();

  const { auth } = createPremPredicsClient({
    storageKey: 'pp-password-recovery',
    detectSessionInUrl: false,
    persistSession: false,
    autoRefreshToken: false,
  });
  let verified = false;
  let busy = false;

  async function verify() {
    const { data, error } = tokenHash
      ? await auth.verifyOtp({ type: 'recovery', token_hash: tokenHash })
      : await auth.setSession({ access_token: access, refresh_token: refresh });
    if (error) throw error;
    verified = Boolean(data?.session?.user?.id);
    return verified;
  }

  async function openForm() {
    if (busy) return;
    busy = true;
    retry.hidden = true;
    request.hidden = true;
    message('Checking your reset link…');
    try {
      // Direct token-hash links are single-use. A mail preview opening the
      // page must not consume the token before the user submits the form.
      if (!tokenHash && !await verify()) return invalid();
      form.hidden = false;
      message(verified ? 'Link verified. Choose your new password.' : 'We’ll verify your link when you save your password.', 'info');
      form.elements.newPassword.focus();
    } catch (error) {
      if (!connectionError(error)) return invalid();
      message('Couldn’t check the link. Check your connection and try again.', 'error');
      retry.hidden = false;
    } finally {
      busy = false;
    }
  }

  retry.addEventListener('click', openForm);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy || form.hidden) return;
    const { newPassword, confirmPassword } = form.elements;
    const password = newPassword.value;
    if (password.length < 6) {
      message('Use at least 6 characters.', 'error');
      newPassword.focus();
      return;
    }
    if (password !== confirmPassword.value) {
      message('The passwords don’t match. Enter the same password in both boxes.', 'error');
      confirmPassword.focus();
      return;
    }

    busy = true;
    submit.disabled = true;
    message('Updating your password…');
    try {
      if (!verified && !await verify()) return invalid();
      const { data, error } = await auth.updateUser({ password });
      if (error) throw error;
      if (!data?.user?.id) return invalid();
    } catch (error) {
      if (error?.status === 429) {
        message('Too many attempts. Wait a few minutes and try again.', 'error');
      } else if (connectionError(error)) {
        message('Couldn’t confirm the update. Check your connection and try again.', 'error');
      } else if (!verified || error?.status === 401 || error?.status === 403
        || ['session_not_found', 'session_expired', 'bad_jwt'].includes(error?.code)) {
        invalid();
      } else if (error?.code === 'same_password') {
        message('Choose a different password from your current one.', 'error');
      } else {
        message('We couldn’t save that password. Try a stronger password or request a new link.', 'error');
        request.hidden = false;
      }
      busy = false;
      submit.disabled = false;
      return;
    }

    form.reset();
    form.hidden = true;
    request.hidden = true;
    verified = false;
    heading.textContent = 'Password updated';
    intro.hidden = true;
    login.href = 'login.html?password_reset=success';
    login.textContent = 'Log In';
    message('Log in with your new password here or return to the Prem Predics app.', 'success');
    // Sign out only the in-memory recovery session. A cleanup error must
    // never make a successful password change look like a failed update.
    try { await auth.signOut({ scope: 'local' }); } catch { /* No session is saved on this device. */ }
  });

  await openForm();
}
