import {
  escapeHtml,
  leagueUrl,
  loadLeagueContext,
} from './league-context.js';
import { isGameweekStarted, loadActiveGameweek } from './gameweek-context.js';
import { currentLiveCurseEffects } from './live-curses-model.js?v=20260901-vetoed-v1';
import {
  nextMedalProgress,
  STAR_MAN_GOAL_MEDAL_THRESHOLDS,
  UC_POINT_MEDAL_THRESHOLDS,
} from './medal-progress.js';
import { finishPageLoader, setPageLoaderProgress } from './page-loader.js?v=20260920-reliable';
import { formatDeadlineDuration } from './deadline-countdown.js';
import { supabase } from './supabase-client.js';
import { readData } from './async-read.js';
import { predictionActionStatus } from './prediction-action-status.js';

const leagueName = document.querySelector('[data-league-name]');
const memberCount = document.querySelector('[data-member-count]');
const joinCode = document.querySelector('[data-join-code]');
const joinCodePanel = document.querySelector('[data-join-code-panel]');
const copyJoinCodeButton = document.querySelector('[data-copy-join-code]');
const gameweekCountdown = document.querySelector('[data-gameweek-countdown]');
const gameweekCard = document.querySelector('[data-gameweek-card]');
const deadlineStrip = document.querySelector('[data-deadline-strip]');
const playGrid = document.querySelector('[data-play-grid]');
const profileLink = document.querySelector('[data-profile-link]');
const profileAvatar = document.querySelector('[data-profile-avatar]');
const liveCurseAlert = document.querySelector('[data-live-curse-alert]');
const medalProgressPanel = document.querySelector('[data-medal-progress]');
const hubActionGrid = document.querySelector('[data-hub-action-grid]');
const choiceOverlay = document.querySelector('[data-hub-choice-overlay]');
const choiceDialog = document.querySelector('[data-hub-choice-dialog]');
const choiceTitle = document.querySelector('[data-hub-choice-title]');
const choiceCopy = document.querySelector('[data-hub-choice-copy]');
const choiceOptions = document.querySelector('[data-hub-choice-options]');
let deadlineTimer = null;
let liveCurseChannel = null;
let liveCursePollTimer = null;
let choiceMenus = new Map();
let lastChoiceTrigger = null;
function setLeaguePageLoadProgress(value) {
  setPageLoaderProgress(value);
}

function startLeaguePageLoading() {
  setLeaguePageLoadProgress(8);
}

function finishLeaguePageLoading() {
  finishPageLoader();
}

function renderError(error) {
  leagueName.textContent = 'Private league unavailable';
  gameweekCountdown.textContent = error;
  gameweekCard?.classList.remove('is-active', 'is-countdown');
  joinCode.textContent = '-';
  if (memberCount) {
    memberCount.textContent = '';
  }
  playGrid.innerHTML = '';
  if (deadlineStrip) {
    deadlineStrip.innerHTML = '';
  }
}

function renderProfileAvatar(profile, user) {
  if (!profileAvatar) {
    return;
  }

  const imageUrl = profile?.profile_image_url || '';
  if (imageUrl) {
    profileAvatar.innerHTML = `<img src="${escapeHtml(imageUrl)}" alt="">`;
    return;
  }

  const fallback = profile?.display_name || user?.email || 'P';
  profileAvatar.textContent = fallback.trim().charAt(0).toUpperCase() || 'P';
}

async function loadOwnProfile(user) {
  const { data, error } = await supabase
    .from('profiles')
    .select('display_name, profile_image_url')
    .eq('id', user.id)
    .maybeSingle();

  if (!error) {
    renderProfileAvatar(data, user);
  } else {
    renderProfileAvatar(null, user);
  }
}

function earliestTime(values) {
  return values
    .filter(Boolean)
    .map((value) => new Date(value).getTime())
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b)[0] || null;
}

function isoFromMs(value) {
  return value ? new Date(value).toISOString() : null;
}

function medalProgressCardMarkup({ label, icon, unit, progress, className }) {
  const currentText = Number(progress.current).toLocaleString('en-GB');
  if (progress.complete) {
    return `
      <article class="medal-progress-card ${className} complete">
        <div class="medal-progress-top"><span><i aria-hidden="true">${icon}</i>${escapeHtml(label)}</span><strong>100%</strong></div>
        <div class="medal-progress-copy"><b>${currentText}</b><span>All milestone medals earned</span></div>
        <div class="medal-progress-track"><span style="width:100%"></span></div>
      </article>`;
  }

  return `
    <article class="medal-progress-card ${className}">
      <div class="medal-progress-top"><span><i aria-hidden="true">${icon}</i>${escapeHtml(label)}</span><strong>${progress.percentage}%</strong></div>
      <div class="medal-progress-copy"><b>${currentText}/${progress.nextThreshold}</b><span>Next medal at ${progress.nextThreshold} ${escapeHtml(unit)}</span></div>
      <div class="medal-progress-track" role="progressbar" aria-label="${escapeHtml(label)} medal progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${progress.percentage}"><span style="width:${progress.percentage}%"></span></div>
    </article>`;
}

async function renderMedalProgress(league, user) {
  if (!medalProgressPanel) return;
  medalProgressPanel.innerHTML = '<span class="medal-progress-loading">Loading medal progress...</span>';
  const { error: syncError } = await supabase.rpc('sync_my_card_draw_tokens', { target_competition_id: league.id });
  if (syncError) console.warn('Could not sync medal progress', syncError);

  const [leaderboardResponse, tokensResponse] = await Promise.all([
    supabase.from('leaderboard').select('ultimate_champion_points, star_man_goals')
      .eq('competition_id', league.id).eq('user_id', user.id).maybeSingle(),
    supabase.from('card_draw_tokens').select('source_key, status')
      .eq('competition_id', league.id).eq('user_id', user.id)
      .eq('source_type', 'accolade').neq('status', 'void'),
  ]);

  if (leaderboardResponse.error || tokensResponse.error) {
    medalProgressPanel.innerHTML = '<span class="medal-progress-loading">Medal progress is temporarily unavailable.</span>';
    return;
  }

  const ranking = leaderboardResponse.data || {};
  const sourceKeys = (tokensResponse.data || []).map((token) => token.source_key).filter(Boolean);
  const ucProgress = nextMedalProgress(ranking.ultimate_champion_points, UC_POINT_MEDAL_THRESHOLDS, sourceKeys, 'uc_points_');
  const goalsProgress = nextMedalProgress(ranking.star_man_goals, STAR_MAN_GOAL_MEDAL_THRESHOLDS, sourceKeys, 'star_man_goals_');
  medalProgressPanel.innerHTML = `
    <div class="medal-progress-heading"><a href="${leagueUrl('medals.html', league.id)}">View All Medals</a></div>
    <div class="medal-progress-grid">
      ${medalProgressCardMarkup({ label: 'UC Points', icon: '&#9733;', unit: 'UC pts', progress: ucProgress, className: 'uc-progress' })}
      ${medalProgressCardMarkup({ label: 'Star Man Goals', icon: '&#9917;', unit: 'goals', progress: goalsProgress, className: 'goal-progress' })}
    </div>`;
}

async function loadOwnLiveCurseCount(league, user, activeGameweek) {
  if (!activeGameweek || !user?.id) return 0;
  const [{ data: effects, error: effectError }, { data: gameweeks, error: gameweekError }] = await Promise.all([
    supabase
      .from('active_card_effects')
      .select('gameweek_id, start_gameweek_id, end_gameweek_id, target_user_id, status, payload, card_definitions!inner(category, effect_key)')
      .eq('competition_id', league.id)
      .eq('season_id', league.season_id)
      .eq('target_user_id', user.id)
      .in('status', ['active', 'resolved'])
      .eq('card_definitions.category', 'curse'),
    supabase
      .from('gameweek_deadlines')
      .select('gameweek_id, gameweek_number')
      .eq('season_id', league.season_id),
  ]);
  if (effectError || gameweekError) throw effectError || gameweekError;
  const gameweekNumbers = new Map((gameweeks || []).map((gameweek) => [
    String(gameweek.gameweek_id),
    Number(gameweek.gameweek_number),
  ]));
  return currentLiveCurseEffects(effects, activeGameweek, gameweekNumbers)
    .filter((effect) => {
      const definition = Array.isArray(effect?.card_definitions)
        ? effect.card_definitions[0]
        : effect?.card_definitions;
      const effectKey = effect?.payload?.effect_key || definition?.effect_key || '';
      return !(String(effect?.status || '').toLowerCase() === 'resolved' && effectKey === 'curse_thief');
    })
    .length;
}

async function renderOwnLiveCurseAlert(league, user, activeGameweek) {
  if (!liveCurseAlert) return;
  try {
    const count = await loadOwnLiveCurseCount(league, user, activeGameweek);
    liveCurseAlert.classList.toggle('show', count > 0);
    liveCurseAlert.innerHTML = count > 0
      ? `<a href="${leagueUrl('live-curses.html', league.id)}">
          <span class="live-curse-alert-icon" aria-hidden="true">&#9760;</span>
          <span class="live-curse-alert-copy">
            <strong>Live Curse Alert</strong>
            <small>You have ${count} Live Curse${count === 1 ? '' : 's'} affecting you</small>
          </span>
          <span class="live-curse-alert-action">View <span aria-hidden="true">&#8594;</span></span>
        </a>`
      : '';
  } catch (error) {
    console.warn('Could not load live curse alert', error);
    liveCurseAlert.classList.remove('show');
    liveCurseAlert.innerHTML = '';
  }
}

function subscribeToOwnLiveCurses(league, user, activeGameweek) {
  if (liveCurseChannel) supabase.removeChannel(liveCurseChannel);
  window.clearInterval(liveCursePollTimer);
  liveCurseChannel = supabase
    .channel(`league-live-curses-${league.id}`)
    .on('postgres_changes', {
      event: '*',
      schema: 'public',
      table: 'active_card_effects',
      filter: `competition_id=eq.${league.id}`,
    }, () => renderOwnLiveCurseAlert(league, user, activeGameweek))
    .subscribe();
  liveCursePollTimer = window.setInterval(() => {
    if (!document.hidden) renderOwnLiveCurseAlert(league, user, activeGameweek);
  }, 30000);
}

function fixturePredictionLockTime(fixture) {
  if (fixture?.prediction_locks_at) {
    const configuredLockTime = new Date(fixture.prediction_locks_at).getTime();
    if (Number.isFinite(configuredLockTime)) {
      return configuredLockTime;
    }
  }

  if (fixture?.kickoff_at) {
    const kickoffTime = new Date(fixture.kickoff_at).getTime();
    if (Number.isFinite(kickoffTime)) {
      return kickoffTime - (90 * 60 * 1000);
    }
  }

  return null;
}

function predictionLockProgress(fixtures, now = Date.now()) {
  const totalCount = fixtures.length;
  const lockedCount = fixtures.reduce((count, fixture) => {
    const lockTime = fixturePredictionLockTime(fixture);
    return count + (lockTime !== null && now >= lockTime ? 1 : 0);
  }, 0);

  return { lockedCount, totalCount };
}

function compactCountdownText(value) {
  if (!value) {
    return 'Not Set';
  }

  const remainingMs = new Date(value).getTime() - Date.now();
  if (remainingMs <= 0) {
    return 'Locked';
  }

  return formatDeadlineDuration(remainingMs);
}

function deadlineDisplay(value, options = {}) {
  if (options.message) {
    return {
      className: options.messageClassName || 'bad locked message',
      action: options.message,
      countdown: '',
      isMessage: true,
    };
  }

  if (options.enabled === false) {
    return {
      className: 'disabled',
      action: 'Disabled',
      countdown: '',
    };
  }

  if (!value) {
    return {
      className: 'disabled',
      action: 'Not Set',
      countdown: '',
    };
  }

  const locked = Date.now() >= new Date(value).getTime();
  const countdown = compactCountdownText(value);

  if (options.windowOnly) {
    return {
      className: locked ? 'bad locked' : 'good',
      action: locked ? 'Locked' : '',
      countdown: locked ? '' : countdown,
    };
  }

  if (locked) {
    return {
      className: 'bad locked',
      action: 'Locked',
      countdown: '',
    };
  }

  if (!options.completed) {
    return {
      className: 'action',
      action: 'Action Required',
      countdown,
    };
  }

  return {
    className: 'good',
    action: '',
    countdown,
  };
}

function renderDeadlineCard(label, value, options = {}) {
  const display = deadlineDisplay(value, options);
  const messageClass = display.isMessage ? ' deadline-message' : '';

  return `
    <div class="deadline-card ${escapeHtml(display.className)}">
      <span class="deadline-title">${escapeHtml(label)}</span>
      <div class="deadline-body">
        <span class="deadline-action${messageClass}">${escapeHtml(display.action || '')}</span>
        <strong class="deadline-countdown">${escapeHtml(display.countdown)}</strong>
        <span class="deadline-light" aria-hidden="true"></span>
      </div>
    </div>
  `;
}

async function loadPredictionCompletion(league, user, fixtures) {
  const activeFixtures = fixtures.filter((fixture) => fixture.status !== 'postponed');
  if (!activeFixtures.length) {
    return false;
  }

  const fixtureIds = activeFixtures.map((fixture) => fixture.id);
  const currentGameweekId = activeFixtures[0]?.gameweek_id;

  const [primaryResult, hatedResult, randomResult, deletedMatchResult, hedgeEffectResult] = await Promise.all([
    supabase
      .from('predictions')
      .select('fixture_id, home_goals, away_goals')
      .eq('competition_id', league.id)
      .eq('season_id', league.season_id)
      .eq('user_id', user.id)
      .eq('prediction_slot', 'primary')
      .in('fixture_id', fixtureIds),
    supabase
      .from('curse_hated_forced_predictions')
      .select('fixture_id, home_goals, away_goals')
      .eq('competition_id', league.id)
      .eq('target_user_id', user.id)
      .in('fixture_id', fixtureIds),
    supabase
      .from('curse_gambler_rolls')
      .select('fixture_id, home_goals, away_goals')
      .eq('competition_id', league.id)
      .eq('target_user_id', user.id)
      .in('fixture_id', fixtureIds),
    supabase
      .from('active_card_effects')
      .select('fixture_id, card_definitions!inner(effect_key)')
      .eq('competition_id', league.id)
      .eq('season_id', league.season_id)
      .eq('target_user_id', user.id)
      .eq('status', 'active')
      .eq('card_definitions.effect_key', 'curse_deleted_match')
      .in('fixture_id', fixtureIds),
    supabase
      .from('active_card_effects')
      .select('id, gameweek_id, start_gameweek_id, end_gameweek_id, card_definitions!inner(effect_key)')
      .eq('competition_id', league.id)
      .eq('season_id', league.season_id)
      .eq('played_by_user_id', user.id)
      .eq('status', 'active')
      .eq('card_definitions.effect_key', 'power_hedge'),
  ]);

  if (primaryResult.error || hatedResult.error || randomResult.error || deletedMatchResult.error || hedgeEffectResult.error) {
    return false;
  }

  const completeRows = [
    ...(primaryResult.data || []),
    ...(hatedResult.data || []),
    ...(randomResult.data || []),
  ];

  const completedFixtureIds = new Set(completeRows
    .filter((prediction) => Number.isFinite(Number(prediction.home_goals)) && Number.isFinite(Number(prediction.away_goals)))
    .map((prediction) => prediction.fixture_id));

  (deletedMatchResult.data || [])
    .map((effect) => effect.fixture_id)
    .filter(Boolean)
    .forEach((fixtureId) => completedFixtureIds.add(fixtureId));

  if (!activeFixtures.every((fixture) => completedFixtureIds.has(fixture.id))) {
    return false;
  }

  const hedgeEffects = (hedgeEffectResult.data || []).filter((effect) => {
    const ids = [effect.gameweek_id, effect.start_gameweek_id, effect.end_gameweek_id]
      .filter((value) => value !== null && value !== undefined)
      .map((value) => String(value));
    return !ids.length || ids.includes(String(currentGameweekId));
  });

  if (!hedgeEffects.length) {
    return true;
  }

  const hedgeEffectIds = hedgeEffects.map((effect) => effect.id);
  const { data: hedgePredictions, error: hedgePredictionError } = await supabase
    .from('predictions')
    .select('source_card_effect_id, home_goals, away_goals, prediction_slot')
    .eq('competition_id', league.id)
    .eq('season_id', league.season_id)
    .eq('user_id', user.id)
    .in('source_card_effect_id', hedgeEffectIds);

  if (hedgePredictionError) {
    return false;
  }

  const completedHedgeEffectIds = new Set((hedgePredictions || [])
    .filter((prediction) => String(prediction.prediction_slot || '').startsWith('hedge'))
    .filter((prediction) => Number.isFinite(Number(prediction.home_goals)) && Number.isFinite(Number(prediction.away_goals)))
    .map((prediction) => prediction.source_card_effect_id));

  return hedgeEffectIds.every((effectId) => completedHedgeEffectIds.has(effectId));
}

async function loadStarManCompletion(league, user, activeGameweek) {
  if (!activeGameweek) {
    return false;
  }

  const { data, error } = await supabase
    .from('star_man_picks')
    .select('id, player_id')
    .eq('competition_id', league.id)
    .eq('season_id', league.season_id)
    .eq('gameweek_id', activeGameweek.gameweek_id)
    .eq('user_id', user.id)
    .eq('pick_slot', 'primary')
    .maybeSingle();

  if (error) {
    return false;
  }

  if (!data?.id) {
    return false;
  }

  return loadSavedStarManStillValid(league, user, activeGameweek, data.player_id);
}

const SCRABBLE_SCORES = {
  a: 1, b: 3, c: 3, d: 2, e: 1, f: 4, g: 2, h: 4, i: 1, j: 8, k: 5, l: 1, m: 3,
  n: 1, o: 1, p: 3, q: 10, r: 1, s: 1, t: 1, u: 1, v: 4, w: 4, x: 8, y: 4, z: 10,
};

const MICROSTATE_NATIONALITIES = new Set([
  'albania', 'andorra', 'antigua and barbuda', 'armenia', 'austria', 'bahamas', 'bahrain', 'barbados',
  'belarus', 'belize', 'bhutan', 'bosnia and herzegovina', 'botswana', 'brunei', 'bulgaria',
  'cabo verde', 'central african republic', 'congo republic', 'congo republic of the', 'costa rica',
  'croatia', 'cyprus', 'denmark', 'djibouti', 'dominica', 'el salvador', 'equatorial guinea',
  'eritrea', 'eswatini', 'estonia', 'fiji', 'finland', 'gabon', 'gambia', 'georgia', 'grenada',
  'guinea bissau', 'guyana', 'hungary', 'iceland', 'ireland', 'israel', 'kiribati', 'kuwait',
  'kyrgyzstan', 'laos', 'latvia', 'lebanon', 'lesotho', 'liberia', 'libya', 'liechtenstein',
  'lithuania', 'luxembourg', 'maldives', 'marshall islands', 'mauritania', 'mauritius', 'micronesia',
  'monaco', 'montenegro', 'mongolia', 'namibia', 'nauru', 'new zealand', 'nicaragua', 'north macedonia',
  'norway', 'oman', 'palau', 'panama', 'palestine', 'palestine west bank and gaza', 'paraguay',
  'qatar', 'republic of congo', 'republic of ireland', 'republic of the congo', 'saint kitts and nevis',
  'saint lucia', 'saint vincent and the grenadines', 'samoa', 'san marino', 'sao tome and principe',
  'serbia', 'seychelles', 'sierra leone', 'singapore', 'slovakia', 'slovenia', 'solomon islands',
  'suriname', 'switzerland', 'timor leste', 'togo', 'tonga', 'trinidad and tobago', 'turkmenistan',
  'tuvalu', 'uruguay', 'vanuatu', 'vatican city', 'west bank and gaza',
]);

function normaliseText(value) {
  return String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[Øø]/g, 'o')
    .replace(/[Ææ]/g, 'ae')
    .replace(/[Œœ]/g, 'oe')
    .replace(/[Đđ]/g, 'd')
    .replace(/[Þþ]/g, 'th')
    .replace(/[Łł]/g, 'l')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

function surnameForScrabble(name) {
  const words = normaliseText(name).split(' ').filter(Boolean);
  const vanIndex = words.findIndex((word) => word === 'van');
  if (vanIndex >= 0 && vanIndex < words.length - 1) {
    return words.slice(vanIndex).join('');
  }
  return words.at(-1) || '';
}

function scrabbleScore(value) {
  return surnameForScrabble(value)
    .split('')
    .reduce((total, letter) => total + (SCRABBLE_SCORES[letter] || 0), 0);
}

function activeEffectForGameweek(effect, activeGameweek) {
  const number = Number(activeGameweek.gameweek_number || 0);
  const direct = !effect.gameweek_id || String(effect.gameweek_id) === String(activeGameweek.gameweek_id);
  const startOk = !effect.start_gameweek_id || Number(effect.start_gameweek_id) <= number;
  const endOk = !effect.end_gameweek_id || Number(effect.end_gameweek_id) >= number;
  return direct && startOk && endOk;
}

function effectKeyFromRow(effect) {
  const definition = Array.isArray(effect.card_definitions)
    ? effect.card_definitions[0]
    : effect.card_definitions;
  return definition?.effect_key || '';
}

async function loadSavedStarManStillValid(league, user, activeGameweek, playerId) {
  const [{ data: player }, { data: effects, error: effectsError }] = await Promise.all([
    supabase
      .from('players')
      .select('id, display_name, nationality, team_id')
      .eq('id', playerId)
      .maybeSingle(),
    supabase
      .from('active_card_effects')
      .select('id, gameweek_id, start_gameweek_id, end_gameweek_id, card_definitions(effect_key)')
      .eq('competition_id', league.id)
      .eq('season_id', league.season_id)
      .eq('target_user_id', user.id)
      .eq('status', 'active'),
  ]);

  if (!player || effectsError) {
    return false;
  }

  const restrictionKeys = (effects || [])
    .filter((effect) => activeEffectForGameweek(effect, activeGameweek))
    .map(effectKeyFromRow)
    .filter(Boolean);

  if (!restrictionKeys.length) {
    return true;
  }

  const surnameScore = scrabbleScore(player.display_name);
  if (restrictionKeys.includes('curse_alphabet_15') && surnameScore < 15) return false;
  if (restrictionKeys.includes('curse_alphabet_20') && surnameScore < 20) return false;
  if (restrictionKeys.includes('curse_random_roulette') && !MICROSTATE_NATIONALITIES.has(normaliseText(player.nationality))) return false;

  if (restrictionKeys.includes('curse_tiny_club')) {
    const { data: previousGameweeks } = await supabase
      .from('gameweek_deadlines')
      .select('gameweek_id, gameweek_number')
      .eq('season_id', league.season_id)
      .lt('gameweek_number', activeGameweek.gameweek_number)
      .order('gameweek_number', { ascending: false })
      .limit(1);
    const previousGameweekId = previousGameweeks?.[0]?.gameweek_id;
    if (previousGameweekId) {
      const { data: topTenRows } = await supabase
        .from('team_gameweek_computed_standings')
        .select('team_id')
        .eq('season_id', league.season_id)
        .eq('gameweek_id', previousGameweekId)
        .lte('league_position', 10);
      if ((topTenRows || []).some((row) => String(row.team_id) === String(player.team_id))) {
        return false;
      }
    }
  }

  const droughtWindow = restrictionKeys.includes('curse_scoring_drought_5')
    ? 5
    : restrictionKeys.includes('curse_scoring_drought_3')
      ? 3
      : 0;
  if (droughtWindow) {
    const { data: previousGameweeks } = await supabase
      .from('gameweek_deadlines')
      .select('gameweek_id, gameweek_number')
      .eq('season_id', league.season_id)
      .lt('gameweek_number', activeGameweek.gameweek_number)
      .order('gameweek_number', { ascending: false })
      .limit(droughtWindow);
    const previousIds = (previousGameweeks || []).map((gameweek) => gameweek.gameweek_id);
    if (previousIds.length) {
      const { data: goalRows } = await supabase
        .from('player_gameweek_stats')
        .select('goals')
        .eq('season_id', league.season_id)
        .eq('player_id', playerId)
        .in('gameweek_id', previousIds);
      if ((goalRows || []).some((row) => Number(row.goals || 0) > 0)) {
        return false;
      }
    }
  }

  return true;
}

async function loadGameCardCompletion(league, user, activeGameweek) {
  if (!activeGameweek) {
    return { enabled: false, completed: false };
  }

  try {
    await supabase.rpc('ensure_game_card_rounds', {
      target_competition_id: league.id,
    });

    const [{ data: gameweeks, error: gameweekError }, { data: rounds, error: roundError }] = await Promise.all([
      supabase
        .from('gameweeks')
        .select('id, number')
        .eq('season_id', league.season_id),
      supabase
        .from('game_card_rounds')
        .select('id, start_gameweek_id, end_gameweek_id, status')
        .eq('competition_id', league.id)
        .eq('season_id', league.season_id)
        .order('round_number', { ascending: true }),
    ]);

    if (gameweekError || roundError) {
      return { enabled: false, completed: false };
    }

    const numberById = new Map((gameweeks || []).map((gameweek) => [String(gameweek.id), Number(gameweek.number)]));
    const activeNumber = Number(activeGameweek.gameweek_number || 0);
    const activeRound = (rounds || []).find((round) => {
      const startNumber = numberById.get(String(round.start_gameweek_id));
      const endNumber = numberById.get(String(round.end_gameweek_id));
      return activeNumber >= startNumber && activeNumber <= endNumber;
    });

    if (!activeRound) {
      return { enabled: false, completed: false };
    }

    const { data, error } = await supabase
      .from('game_card_predictions')
      .select('id, predicted_value')
      .eq('round_id', activeRound.id)
      .eq('gameweek_id', activeGameweek.gameweek_id)
      .eq('user_id', user.id)
      .maybeSingle();

    if (error) {
      return { enabled: true, completed: false };
    }

    return {
      enabled: true,
      completed: data?.predicted_value !== null && data?.predicted_value !== undefined && String(data.predicted_value) !== '',
    };
  } catch {
    return { enabled: false, completed: false };
  }
}

async function renderDeadlineStrip(activeGameweek, fixtures, league, user) {
  if (!deadlineStrip) {
    return;
  }

  if (deadlineTimer) {
    window.clearInterval(deadlineTimer);
    deadlineTimer = null;
  }

  const firstKickoffMs = earliestTime(fixtures.map((fixture) => fixture.kickoff_at));
  const predictionDeadlineMs = firstKickoffMs ? firstKickoffMs - (90 * 60 * 1000) : earliestTime(fixtures.map((fixture) => fixture.prediction_locks_at));
  const curseDeadlineMs = firstKickoffMs ? firstKickoffMs - (24 * 60 * 60 * 1000) : null;
  const starDeadline = activeGameweek?.star_man_locks_at || isoFromMs(predictionDeadlineMs);
  const cardsBeginAfterGameweekOne = Number(activeGameweek?.gameweek_number || 0) <= 1;
  const cardDeadlineOptions = cardsBeginAfterGameweekOne
    ? {
        windowOnly: true,
        message: 'Cards Begin When Gameweek 1 Ends',
        messageClassName: 'bad locked message',
      }
    : { windowOnly: true };
  function update() {
    const eligibleFixtures = fixtures.filter(fixture => fixture.status !== 'postponed' && fixture.status !== 'cancelled');
    const nextLock = earliestTime(eligibleFixtures.map(fixturePredictionLockTime).filter(time => time !== null && time > Date.now()));
    const predictionDeadlineOptions = nextLock
      ? { windowOnly: true }
      : { message: eligibleFixtures.length ? 'All predictions locked' : 'No scheduled fixtures', messageClassName: 'locked message' };

    deadlineStrip.innerHTML = [
      renderDeadlineCard('Next Prediction Deadline', isoFromMs(nextLock), predictionDeadlineOptions),
      renderDeadlineCard('Star Man, Game Card & Play Power Card Deadline', starDeadline, { windowOnly: true }),
      renderDeadlineCard('Play Curse Card Deadline', isoFromMs(curseDeadlineMs), cardDeadlineOptions),
    ].join('');
  }

  update();
  deadlineTimer = window.setInterval(update, 1000);
}

async function copyJoinCode() {
  const code = joinCode.textContent.trim();
  if (!code || code === '-' || code === '...') {
    return;
  }

  try {
    await navigator.clipboard.writeText(code);
    copyJoinCodeButton.textContent = 'Copied';
    setTimeout(() => {
      copyJoinCodeButton.textContent = 'Copy';
    }, 1400);
  } catch {
    copyJoinCodeButton.textContent = code;
  }
}

function closeHubChoicePanel() {
  if (!choiceOverlay || choiceOverlay.hidden) return;
  choiceOverlay.hidden = true;
  choiceOverlay.setAttribute('aria-hidden', 'true');
  document.body.classList.remove('choice-panel-open');
  lastChoiceTrigger?.focus();
  lastChoiceTrigger = null;
}

function openHubChoicePanel(menuKey, trigger) {
  const menu = choiceMenus.get(menuKey);
  if (!menu || !choiceOverlay || !choiceDialog || !choiceTitle || !choiceCopy || !choiceOptions) return;
  lastChoiceTrigger = trigger || document.activeElement;
  choiceTitle.textContent = menu.title;
  choiceCopy.textContent = menu.copy;
  choiceDialog.style.setProperty('--choice-accent', menu.accent);
  choiceOptions.innerHTML = menu.options.map((option) => `
    <a class="hub-choice-option" href="${leagueUrl(option.page, menu.leagueId)}" style="--option-accent: ${option.accent}">
      <strong>${escapeHtml(option.title)}</strong>
      <span>${escapeHtml(option.detail)}</span>
    </a>
  `).join('');
  choiceOverlay.hidden = false;
  choiceOverlay.setAttribute('aria-hidden', 'false');
  document.body.classList.add('choice-panel-open');
  choiceDialog.focus();
}


function updateHubAction(tile, info) {
  if(!tile)return;
  const state=info?.state||'na';
  const remaining=state==='required'&&Number(info.remaining)>0?' ('+Number(info.remaining)+')':'';
  const names={required:'Action Required',complete:'Completed',na:'N/A',pending:'Checking…',error:'Unavailable'};
  const label=tile.querySelector('[data-action-state]');
  if(label){label.className='hub-action-state '+state;label.textContent=(names[state]||names.na)+remaining;}
  tile.dataset.actionState=state;
}
async function renderHubActions(league,user,activeGameweek,fixtures) {
  if(!hubActionGrid)return;
  const tiles=[['Predictions','predictions','predictions.html'],['Star Man','star','star-man.html'],['Game Card','game','game-card.html']];
  hubActionGrid.innerHTML=tiles.map(([title,tone,page])=>
    `<a class="hub-action-tile" data-hub-action="${tone}" data-tone="${tone}" href="${leagueUrl(page,league.id)}">
       <strong>${title}</strong><span class="hub-action-state pending" data-action-state>Checking…</span></a>`).join('');
  if(!activeGameweek){
    hubActionGrid.querySelectorAll('.hub-action-tile').forEach(el=>updateHubAction(el,{state:'na'}));
    return;
  }
  const locked=Boolean(activeGameweek.star_man_locks_at &&
    new Date(activeGameweek.star_man_locks_at).getTime()<=Date.now());
  const checks=[
    ['predictions',predictionActionStatus({supabase,readData,userId:user.id,league,fixtures})],
    ['star',locked?Promise.resolve({state:'complete'}):
      loadStarManCompletion(league,user,activeGameweek).then(done=>({state:done?'complete':'required'}))],
    ['game',loadGameCardCompletion(league,user,activeGameweek).then(r=>
      ({state:!r.enabled||locked&&!r.completed?'na':r.completed?'complete':'required'}))]
  ];
  await Promise.allSettled(checks.map(async ([tone,promise])=>{
    let status;
    try{status=await promise;}catch(err){console.warn('League action check unavailable:',tone,err);status={state:'error'};}
    updateHubAction(hubActionGrid.querySelector(`[data-hub-action="${tone}"]`),status);
  }));
}

// Choose the largest readable title that fits in the LEFT column, at most two
// balanced lines, so a 20-character name never crowds the right-hand badges.
function fitLeagueHeading() {
  if (!leagueName) return;
  // Clear any previous centring offset before measuring again on a resize.
  leagueName.style.transform = 'none';
  const availableWidth = leagueName.clientWidth;
  if (!availableWidth) return;
  const maximum = Math.min(44, Math.max(26, window.innerWidth * 0.07));
  const minimum = 15;
  let low = minimum;
  let high = maximum;
  let chosen = minimum;
  for (let i = 0; i < 9; i += 1) {
    const size = (low + high) / 2;
    leagueName.style.fontSize = size.toFixed(2) + 'px';
    const lineHeight = parseFloat(getComputedStyle(leagueName).lineHeight) || size * 1.07;
    const fits = leagueName.scrollHeight <= lineHeight * 2.16
      && leagueName.scrollWidth <= availableWidth + 2;
    if (fits) { chosen = size; low = size; }
    else high = size;
  }
  leagueName.style.fontSize = chosen.toFixed(2) + 'px';

  // Centre on the precise midpoint between the OUTER left border of the
  // league segment and the leftmost edge of the badges on the right.
  // This is consistent for short names and the full 20-character allowance.
  const panel = leagueName.closest('.league-panel');
  const controls = panel?.querySelector('.league-quick-meta');
  if (panel && controls) {
    const panelLeft = panel.getBoundingClientRect().left;
    const controlsLeft = controls.getBoundingClientRect().left;
    const titleRect = leagueName.getBoundingClientRect();
    const targetCentre = (panelLeft + controlsLeft) / 2;
    const currentCentre = titleRect.left + titleRect.width / 2;
    leagueName.style.transform = 'translateX(' + (targetCentre - currentCentre).toFixed(2) + 'px)';
  }
}
window.addEventListener('resize', () => requestAnimationFrame(fitLeagueHeading));

// Two-tone marks use the destination accent, including the gold honours page.
const hubEmblems = {
  medal: `<path fill="#ffdf91" d="M4 2h8l5 9-6 3z"/><path fill="currentColor" d="M19 2h9l-7 12-7-3z"/>
    <path fill="#fff" opacity=".45" d="M7 2h2l5.5 10h-2zM22 2h2l-5.5 10h-2z"/>
    <circle cx="16" cy="20" r="10.5" fill="currentColor"/><circle cx="16" cy="20" r="8.4" stroke="#ffe69d" stroke-width="1.5"/>
    <path fill="#fff1c2" d="m16 13.7 1.9 3.9 4.4.6-3.2 3.1.8 4.3-3.9-2-3.9 2 .8-4.3-3.2-3.1 4.4-.6Z"/>`,
  podium: `<path fill="currentColor" d="M1 18h8v11H3a2 2 0 0 1-2-2z" opacity=".8"/>
    <path fill="currentColor" opacity=".55" d="M23 21h8v6a2 2 0 0 1-2 2h-6z"/>
    <path fill="currentColor" d="M11 15a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v14H11zm-3-11 4.5 2.7L16 1l3.5 5.7L24 4l-2 6H10Z"/>
    <path d="m14 20 2.5-2v7" stroke="#303969" stroke-width="2"/>`,
  stats: `<rect x="3" y="20" width="6" height="9" rx="1.4" fill="currentColor" opacity=".52"/>
    <rect x="13" y="15" width="6" height="14" rx="1.4" fill="currentColor" opacity=".76"/>
    <rect x="23" y="10" width="6" height="19" rx="1.4" fill="currentColor"/>
    <path d="m3 14 8-7 6 3 10-8m-6 0h6v5" stroke="#ede9ff" stroke-width="2.3"/>`,
  target: `<circle cx="15" cy="17" r="13" fill="currentColor" opacity=".17"/>
    <path d="M19 4.6a13 13 0 1 0 8.4 8.4M16 10a7 7 0 1 0 6 6" stroke="currentColor" stroke-width="2.6"/>
    <circle cx="15" cy="17" r="2.7" fill="#ffe2f0"/><path d="M15 17 26 6" stroke="#ffe2f0" stroke-width="2.2"/>
    <path fill="#ffd1eb" d="m22 10 1-5 5-5v4h4l-5 5z"/>`,
  curse: `<path fill="currentColor" d="M3 15a13 13 0 1 1 26 0c0 4-2.2 6.8-6.2 8v4a2 2 0 0 1-2 2h-9.6a2 2 0 0 1-2-2v-4C5.2 21.8 3 19 3 15Z"/>
    <path fill="#ff938e" d="M3 15A13 13 0 0 1 26 6.8C17 2 6 6 3 15Z"/>
    <path fill="#341631" d="m7 13 7 2.6a3.6 3.6 0 1 1-7-1.5Zm18 0-7 2.6a3.6 3.6 0 1 0 7-1.5ZM16 18.5l2.1 4h-4.2z"/>
    <path stroke="var(--surface)" stroke-width="1.7" d="M14 26v4m4-4v4"/>`,
  cup: `<path stroke="currentColor" stroke-width="2.2" d="M8 6H2q0 10 10 10m12-10h6q0 10-10 10M16 18v7"/>
    <path fill="currentColor" d="M7 3h18v8a9 9 0 0 1-18 0zm7 20h4l2 3h-8zm-4 4h12a2 2 0 0 1 2 2v1H8v-1a2 2 0 0 1 2-2Z"/>
    <path fill="#fff2b8" d="M7 3h6v8q0 6 4 9a9 9 0 0 1-10-9Z"/>
    <path fill="#845421" d="m16 5 1.6 3.5 3.8.4-2.8 2.6.7 3.7-3.3-1.8-3.3 1.8.7-3.7L10.6 9l3.8-.5Z"/>`,
};

function leagueTileContent(item) {
  return `<svg class="pp-emblem" aria-hidden="true" viewBox="0 0 32 32" fill="none" stroke-linejoin="round" stroke-linecap="round">${hubEmblems[item.icon]}</svg>
    <strong>${escapeHtml(item.title)}</strong>
    <span class="play-detail">${escapeHtml(item.detail)}</span>
    <svg class="pp-nav-chevron" aria-hidden="true" viewBox="0 0 24 24"><path d="m9 6 6 6-6 6"/></svg>`;
}

async function renderLeague(league, user) {
  const { activeGameweek, fixturesByGameweek } = await loadActiveGameweek(league);
  setLeaguePageLoadProgress(38);
  const gameweekNumber = activeGameweek?.gameweek_number || 'X';
  const pages = [
    {
      page: 'medals.html',
      title: 'Medals',
      detail: 'Your collection',
      icon: 'medal',
      accent: '#f59e0b',
      tier: 'game',
    },
    {
      page: 'leaderboard.html',
      title: 'Leaderboard',
      detail: 'League standings',
      icon: 'podium',
      accent: '#ffffff',
      tier: 'reference',
    },
    {
      page: 'statistics.html',
      title: 'Statistics',
      detail: 'Player totals',
      icon: 'stats',
      accent: '#c4b5fd',
      tier: 'reference',
    },
    {
      page: 'correct-scores.html',
      title: 'Correct Scores',
      detail: 'Score history',
      icon: 'target',
      accent: '#f472b6',
      tier: 'reference',
    },
    {
      page: 'live-curses.html',
      title: 'Live Curses',
      detail: activeGameweek ? `Gameweek ${gameweekNumber}` : 'Curse board',
      icon: 'curse',
      accent: '#ef4444',
      tier: 'reference',
      className: 'live-curses-card',
    },
    {
      page: 'awards.html',
      title: 'Awards',
      detail: 'League honours',
      icon: 'cup',
      accent: '#e7c77d',
      tier: 'reference',
      className: 'awards-card',
    },
  ];

  choiceMenus = new Map(pages
    .filter((item) => item.menu)
    .map((item) => [item.menu, {
      title: item.title,
      copy: item.copy,
      accent: item.accent,
      options: item.options,
      leagueId: league.id,
    }]));

  leagueName.textContent = league.name;
  requestAnimationFrame(fitLeagueHeading);
  joinCode.textContent = league.join_code;
  if (profileLink) {
    profileLink.href = leagueUrl('profile.html', league.id);
  }
  const memberCountTask = memberCount ? supabase
    .from('competition_members')
    .select('user_id', { count: 'exact', head: true })
    .eq('competition_id', league.id)
    .then(({ count, error }) => {
      const total = Number(count || 0);
      memberCount.textContent = error ? '' : `👤${total}`;
      if (!error) memberCount.setAttribute('aria-label', `${total} active players`);
    }) : Promise.resolve();
  void Promise.all([memberCountTask, loadOwnProfile(user)]).catch(error => console.warn('League profile/count unavailable:', error));
  setLeaguePageLoadProgress(58);
  void renderMedalProgress(league, user);
  void renderHubActions(league,user,activeGameweek,
    activeGameweek?(fixturesByGameweek.get(String(activeGameweek.gameweek_id))||[]):[]);

  if (activeGameweek) {
    const activeFixtures = fixturesByGameweek.get(String(activeGameweek.gameweek_id)) || [];
    void renderDeadlineStrip(activeGameweek, activeFixtures.filter((fixture) => fixture.status !== 'postponed'), league, user)
      .catch(() => { if (deadlineStrip) deadlineStrip.textContent = 'Deadlines temporarily unavailable. Refresh to retry.'; });
    setLeaguePageLoadProgress(82);
    const started = isGameweekStarted(activeGameweek);
    gameweekCountdown.textContent = `Gameweek ${activeGameweek.gameweek_number}`;
    gameweekCountdown.classList.toggle('active-gameweek', started);
    gameweekCard?.classList.toggle('is-active', started);
    gameweekCard?.classList.toggle('is-countdown', !started);
    renderOwnLiveCurseAlert(league, user, activeGameweek);
    subscribeToOwnLiveCurses(league, user, activeGameweek);
  } else {
    gameweekCountdown.classList.remove('active-gameweek');
    gameweekCard?.classList.remove('is-active', 'is-countdown');
    gameweekCountdown.textContent = 'No active gameweek found';
    if (deadlineStrip) {
      deadlineStrip.textContent = 'No active Gameweek deadlines.';
    }
    if (liveCurseAlert) {
      liveCurseAlert.classList.remove('show');
      liveCurseAlert.innerHTML = '';
    }
  }

  playGrid.innerHTML = pages.map((item) => item.menu ? `
    <button class="play-card pp-nav-tile ${escapeHtml(item.className || '')}" type="button" data-choice-menu="${escapeHtml(item.menu)}" aria-haspopup="dialog" style="--accent: ${item.accent}">
      ${leagueTileContent(item)}
    </button>
  ` : `
    <a class="play-card pp-nav-tile ${escapeHtml(item.className || '')}" href="${leagueUrl(item.page, league.id)}" style="--accent: ${item.accent}">
      ${leagueTileContent(item)}
    </a>
  `).join('');
  setLeaguePageLoadProgress(96);
}

async function initializeLeaguePage() {
  startLeaguePageLoading();
  try {
    const context = await loadLeagueContext();
    setLeaguePageLoadProgress(22);
    if (context.error) {
      renderError(context.error);
      return;
    }
    await renderLeague(context.league, context.user);
  } catch (error) {
    renderError(error.message || 'Could not load this private league.');
  } finally {
    finishLeaguePageLoading();
  }
}

initializeLeaguePage();

copyJoinCodeButton?.addEventListener('click', copyJoinCode);
playGrid?.addEventListener('click', (event) => {
  const trigger = event.target.closest('[data-choice-menu]');
  if (trigger) openHubChoicePanel(trigger.dataset.choiceMenu, trigger);
});
choiceOverlay?.addEventListener('click', (event) => {
  if (event.target.closest('[data-hub-choice-dismiss]')) closeHubChoicePanel();
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !choiceOverlay?.hidden) closeHubChoicePanel();
});
window.addEventListener('beforeunload', () => {
  if (liveCurseChannel) supabase.removeChannel(liveCurseChannel);
  window.clearInterval(liveCursePollTimer);
});
