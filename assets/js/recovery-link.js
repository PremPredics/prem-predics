// Run before the normal sign-in client can consume a password reset callback.
(() => {
  const url = new URL(window.location.href);
  const onResetPage = url.pathname.endsWith('/reset-password.html');
  const fragment = new URLSearchParams(url.hash.slice(1));
  const read = (key) => fragment.get(key) || url.searchParams.get(key);
  const type = read('type');
  if (!onResetPage && type !== 'recovery') return;

  // Keep only the fields needed by recovery. Never forward a return URL or
  // put credentials in a new request's query string.
  const values = new URLSearchParams();
  for (const name of ['type', 'access_token', 'refresh_token', 'token_hash', 'code', 'error', 'error_code']) {
    const value = read(name);
    if (value) values.set(name, value);
  }
  try {
    window.history.replaceState(null, '', url.pathname);
  } catch {
    // Some email webviews restrict history replacement.
  }

  if (!onResetPage) {
    window.ppOpeningRecovery = true;
    window.location.replace('reset-password.html#' + values.toString());
    return;
  }

  // Keep tokens in this page only. The reset client never adopts a session
  // that was already signed in here, even in another tab of the same browser.
  document.addEventListener('DOMContentLoaded', async () => {
    try {
      const { startRecovery } = await import('./reset-password.js?v=20261220-recovery');
      await startRecovery(values);
    } catch {
      document.querySelector('[data-reset-status]').textContent =
        'Couldn’t load password reset. Check your connection and open the newest link from your email again.';
      document.querySelector('[data-request-new-link]').hidden = false;
    }
  }, { once: true });
})();
