import { getMatchingCountry, populateCountryOptions } from './countries.js';

const form = document.querySelector('[data-auth-form]');
const modeButtons = document.querySelectorAll('[data-auth-mode]');
const modeTabs = document.querySelector('[data-mode-tabs]');
const title = document.querySelector('[data-auth-title]');
const submitButton = document.querySelector('[data-auth-submit]');
const message = document.querySelector('[data-auth-message]');
const passwordField = document.querySelector('[data-password-field]');
const passwordInput = document.querySelector('[data-password-input]');
const forgotPasswordButton = document.querySelector('[data-forgot-password]');
const recoveryIntro = document.querySelector('[data-recovery-intro]');
const recoveryBackButton = document.querySelector('[data-recovery-back]');
const signupFields = document.querySelector('[data-signup-fields]');
const signupOnlyInputs = document.querySelectorAll('[data-signup-only]');
const favoriteTeamSelect = document.querySelector('[data-favorite-team]');
const nationalityOptions = document.querySelector('[data-nationality-options]');

let mode = 'signin';
let isSubmitting = false;
let isRedirecting = false;

const PASSWORD_RESET_REDIRECT_URL = 'https://prempredics.com/reset-password.html';

// Keep the form usable while the network loads the auth library.
async function getClient() {
  const { supabase } = await import('./supabase-client.js');
  return supabase;
}

const fallbackPremierLeagueTeams = [
  'Bournemouth',
  'Arsenal',
  'Aston Villa',
  'Brentford',
  'Brighton',
  'Chelsea',
  'Coventry',
  'Crystal Palace',
  'Everton',
  'Fulham',
  'Hull',
  'Ipswich',
  'Leeds',
  'Liverpool',
  'Manchester City',
  'Manchester United',
  'Newcastle',
  'Nottingham Forest',
  'Sunderland',
  'Tottenham',
];

const currentPremierLeagueTeamNames = new Set(fallbackPremierLeagueTeams);

function redirectTarget() {
  const params = new URLSearchParams(window.location.search);
  const requestedTarget = params.get('redirect');

  if (!requestedTarget) {
    return 'index.html';
  }

  try {
    const target = new URL(requestedTarget, window.location.href);
    if (target.origin !== window.location.origin || !['http:', 'https:'].includes(target.protocol)) {
      return 'index.html';
    }

    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return 'index.html';
  }
}

function setFormBusy(isBusy) {
  submitButton.disabled = isBusy;
  modeButtons.forEach((button) => {
    button.disabled = isBusy;
  });
  forgotPasswordButton.setAttribute('aria-disabled', String(isBusy));
  recoveryBackButton.disabled = isBusy;
  form.setAttribute('aria-busy', String(isBusy));
}

function safeRedirect(target = redirectTarget()) {
  if (isRedirecting) {
    return;
  }

  isRedirecting = true;
  setFormBusy(true);
  window.location.replace(target);
}

function setMessage(text, type = 'info') {
  message.textContent = text;
  message.dataset.type = type;
}

function setMode(nextMode) {
  mode = nextMode;
  const isSignup = mode === 'signup';
  const isRecovery = mode === 'recovery';

  title.textContent = isSignup ? 'Create Account' : isRecovery ? 'Reset Password' : 'Log In';
  submitButton.textContent = isSignup ? 'Create Account' : isRecovery ? 'Email Reset Link' : 'Log In';
  modeTabs.hidden = isRecovery;
  passwordField.hidden = isRecovery;
  passwordInput.disabled = isRecovery;
  passwordInput.required = !isRecovery;
  forgotPasswordButton.hidden = mode !== 'signin';
  recoveryIntro.hidden = !isRecovery;
  recoveryBackButton.hidden = !isRecovery;
  signupFields.hidden = !isSignup;

  signupOnlyInputs.forEach((input) => {
    input.disabled = !isSignup;
  });

  modeButtons.forEach((button) => {
    button.classList.toggle('active', button.dataset.authMode === mode);
  });

  setMessage('', 'info');
}

function setTeamOptions(teams, source) {
  favoriteTeamSelect.innerHTML = '<option value="">Choose later</option>';

  teams.forEach((team) => {
    const option = document.createElement('option');
    option.textContent = team.name;

    if (source === 'database') {
      option.value = team.id;
      option.dataset.teamId = team.id;
    } else {
      option.value = team.name;
      option.dataset.teamName = team.name;
    }

    favoriteTeamSelect.append(option);
  });
}

async function loadFavoriteTeams() {
  if (!favoriteTeamSelect) {
    return;
  }

  try {
    const supabase = await getClient();
    const { data, error } = await supabase
      .from('teams')
      .select('id, name')
      .order('name', { ascending: true });

    if (error || !data?.length) {
      throw error || new Error('No teams returned.');
    }

    const currentTeams = data.filter((team) => currentPremierLeagueTeamNames.has(team.name));
    setTeamOptions(currentTeams.length ? currentTeams : data, 'database');
  } catch {
    setTeamOptions(
      fallbackPremierLeagueTeams.map((name) => ({ name })),
      'fallback'
    );
  }
}

modeButtons.forEach((button) => {
  button.addEventListener('click', () => {
    if (!isSubmitting && !isRedirecting) {
      setMode(button.dataset.authMode);
    }
  });
});

forgotPasswordButton.addEventListener('click', (event) => {
  event.preventDefault();
  if (!isSubmitting && !isRedirecting) {
    setMode('recovery');
    form.elements.email.focus();
  }
});

recoveryBackButton.addEventListener('click', () => {
  if (!isSubmitting && !isRedirecting) {
    setMode('signin');
    form.elements.password.focus();
  }
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (isSubmitting || isRedirecting) {
    return;
  }

  isSubmitting = true;
  setMessage(mode === 'recovery' ? 'Requesting a reset link…' : 'Working…', 'info');
  setFormBusy(true);

  const formData = new FormData(form);
  const email = String(formData.get('email') || '').trim();
  const password = String(formData.get('password') || '');
  const displayName = String(formData.get('displayName') || '').trim();
  const firstName = String(formData.get('firstName') || '').trim();
  const lastName = String(formData.get('lastName') || '').trim();
  const nationality = String(formData.get('nationality') || '').trim();
  const favoriteColor = String(formData.get('favoriteColor') || '#ffffff');
  const ageConfirmed = formData.get('ageConfirm') === 'yes';
  const legalAccepted = formData.get('legalAccept') === 'yes';
  const favoriteTeamOption = favoriteTeamSelect?.selectedOptions?.[0];
  const favoriteTeamId = favoriteTeamOption?.dataset.teamId || null;
  const favoriteTeamName = favoriteTeamOption?.value
    ? favoriteTeamOption.dataset.teamName || favoriteTeamOption.textContent?.trim() || null
    : null;

  try {
    const supabase = await getClient();
    if (mode === 'recovery') {
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: PASSWORD_RESET_REDIRECT_URL,
      });

      if (error) {
        throw error;
      }

      setMessage('If you have an account, check your inbox or spam folder. Open the newest link in your browser, even on another device.', 'success');
      return;
    }

    if (mode === 'signup') {
      if (displayName.length < 2) {
        setMessage('Username must be at least 2 characters.', 'error');
        return;
      }

      if (displayName.length > 28) {
        setMessage('Username must be 28 characters or fewer.', 'error');
        return;
      }

      if (!firstName) {
        setMessage('First name is required.', 'error');
        return;
      }

      if (nationality && !getMatchingCountry(nationality)) {
        setMessage('Choose nationality from the list.', 'error');
        return;
      }

      if (!ageConfirmed) {
        setMessage('You must confirm that you are 18 or over to create an account.', 'error');
        return;
      }

      if (!legalAccepted) {
        setMessage('You must accept the Terms of Use and Privacy Policy to create an account.', 'error');
        return;
      }

      const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
          data: {
            display_name: displayName,
            first_name: firstName,
            last_name: lastName || null,
            nationality: getMatchingCountry(nationality),
            favorite_team_id: favoriteTeamId,
            favorite_team_name: favoriteTeamId ? null : favoriteTeamName,
            favorite_color: favoriteColor,
            age_confirmed_18_plus: true,
            legal_terms_accepted: true,
            legal_terms_version: '2026-06-04',
            legal_terms_accepted_at: new Date().toISOString(),
          },
        },
      });

      if (error) {
        throw error;
      }

      if (data.session) {
        safeRedirect();
        return;
      }

      setMode('signin');
      setMessage('Account created. Check your email if Supabase asks you to confirm it, then log in.', 'success');
      return;
    }

    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) {
      throw error;
    }

    safeRedirect();
  } catch (error) {
    if (mode === 'recovery') {
      const busy = error?.status === 429;
      setMessage(busy
        ? 'Too many requests. Wait a few minutes before requesting another link.'
        : 'We couldn’t request a reset link. Check your connection and try again.', 'error');
    } else {
      setMessage(error.message || 'Something went wrong. Please try again.', 'error');
    }
  } finally {
    if (!isRedirecting) {
      isSubmitting = false;
      setFormBusy(false);
    }
  }
});

async function initializeLogin() {
  const params = new URLSearchParams(window.location.search);
  const recovery = params.get('mode') === 'recovery';
  const updated = params.get('password_reset') === 'success';
  setMode(recovery ? 'recovery' : 'signin');
  setFormBusy(false);
  populateCountryOptions(nationalityOptions);
  void loadFavoriteTeams();

  if (updated) {
    setMessage('Your password has been updated. Log in with your new password.', 'success');
    try { window.history.replaceState(null, '', 'login.html'); } catch { /* Embedded browser. */ }
  }
  if (recovery || updated) return;

  try {
    const supabase = await getClient();
    const { data } = await supabase.auth.getUser();
    if (data?.user && mode === 'signin' && !isSubmitting) safeRedirect();
  } catch {
    if (mode === 'signin' && !isSubmitting) {
      setMessage('Check your connection and try again.', 'error');
    }
  }
}

if (!window.ppOpeningRecovery) void initializeLogin();
