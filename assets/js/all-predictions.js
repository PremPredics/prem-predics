import {
  escapeHtml,
  leagueUrl,
  loadLeagueContext,
  normaliseNested,
  shortTeamName,
} from './league-context.js';
import { selectActiveGameweek } from './gameweek-context.js?v=20260924-fast';
import { kickoffLabel } from './prediction-kickoff.js';
import { boundedRead } from './async-read.js';
import { finishPageLoader, setPageLoaderProgress } from './page-loader.js?v=20260920-adaptive';
import { supabase } from './supabase-client.js';

const title = document.querySelector('[data-view-title]');
const subtitle = document.querySelector('[data-view-subtitle]');
const currentGameweek = document.querySelector('[data-current-gameweek]');
const previousButton = document.querySelector('[data-previous-gameweek]');
const nextButton = document.querySelector('[data-next-gameweek]');
const playerPills = document.querySelector('[data-player-pills]');
const predictionList = document.querySelector('[data-prediction-list]');
const leagueBackLink = document.querySelector('[data-league-back]');
const curseModal = document.querySelector('[data-curse-modal]');
const curseModalBody = document.querySelector('[data-curse-modal-body]');
const closeCurseButton = document.querySelector('[data-close-curse]');

const predictionCurseKeys = new Set([
  'curse_deleted_match',
  'curse_glasses',
  'curse_even_number',
  'curse_odd_number',
  'curse_hated',
  'curse_gambler',
]);

const predictionPowerKeys = new Set([
  'power_laundrette',
  'power_pessimist',
  'power_hedge',
  'power_snow',
  'super_score',
]);

// super_score_bonus_details awards these separately from prediction_fixture_scores.
const superScorePointsPerMatch = 3;

const effectNameOverrides = {
  curse_gambler: 'Curse of the Random',
};

const effectDescriptionOverrides = {
  curse_deleted_match: "Valid for 1 Gameweek. Choose one opponent prediction. The opponent cannot earn points from this game. Must be played at least 24 hours before the gameweek's first KO time. Cannot be played on a fixture while Power of the Hedge is active.",
  curse_glasses: "Valid for 1 Gameweek. Any 0-0 prediction that the opponent makes scores nothing. Must be played at least 24 hours before the gameweek's first KO time.",
  curse_even_number: "Valid for 1 Gameweek. Opponent can only predict an even number of goals for all teams. Must be played at least 24 hours before the gameweek's first KO time.",
  curse_odd_number: "Valid for 1 Gameweek. Opponent can only predict an odd number of goals for all teams. Must be played at least 24 hours before the gameweek's first KO time.",
  curse_hated: "Valid for 1 Gameweek. Opponent must predict 8-2 in at least one game this Gameweek. Must be played at least 24 hours before the gameweek's first KO time.",
  curse_gambler: "Valid for 1 Gameweek. For 3 games, roll a dice to determine the score predictions of an opponent. Must be played at least 24 hours before the gameweek's first KO time.",
};

const state = {
  user: null,
  league: null,
  teams: new Map(),
  gameweeks: [],
  fixturesByGameweek: new Map(),
  members: [],
  effectProfiles: new Map(),
  visibleEffectsByFixture: new Map(),
  fixtureGameStats: new Map(),
  selectedGameweekIndex: 0,
  selectedUserId: null,
  curseChannel: null,
  curseRefreshTimer: null,
};

function isPast(value) {
  return value ? Date.now() >= new Date(value).getTime() : false;
}

function teamName(teamId) {
  return shortTeamName(state.teams.get(teamId) || 'Team');
}

function memberName(userId) {
  return state.members.find((member) => member.user_id === userId)?.display_name || 'Player';
}

function effectDefinition(effect) {
  return normaliseNested(effect?.card_definitions) || {};
}

function effectKey(effect) {
  return effectDefinition(effect).effect_key;
}

function effectName(effect) {
  const key = effectKey(effect);
  return effectNameOverrides[key] || effectDefinition(effect).name || 'Curse Card';
}

function effectDescription(effect) {
  const key = effectKey(effect);
  if (key === 'super_score') {
    const pick = normaliseNested(effect.super_score_picks);
    return `Selected scoreline ${pick.home_goals}–${pick.away_goals} (home–away)\n\n+${superScorePointsPerMatch} UC for this match\n\nEvery matching result this gameweek earns the bonus, even if the match prediction was wrong or missing.`;
  }
  return effectDescriptionOverrides[key] || effectDefinition(effect).description || 'This curse affects this prediction.';
}

function playedByName(effect) {
  return state.effectProfiles.get(effect.played_by_user_id)?.display_name || 'An opponent';
}

function effectGameweekNumber(effect) {
  if (effect.gameweek_number) return effect.gameweek_number;
  const effectGameweekId = effect.start_gameweek_id || effect.gameweek_id;
  const gameweek = state.gameweeks.find((item) => String(item.gameweek_id || '') === String(effectGameweekId || ''));
  return gameweek?.gameweek_number || null;
}

function playedByGameweekText(effect) {
  const gameweekNumber = Number(effectGameweekNumber(effect));
  return Number.isFinite(gameweekNumber) && gameweekNumber > 0 ? ` in GW${escapeHtml(gameweekNumber)}` : '';
}

function playedByMarkup(effect) {
  const profile = state.effectProfiles.get(effect.played_by_user_id);
  const name = playedByName(effect);
  const imageUrl = profile?.profile_image_url?.startsWith('data:image/')
    ? profile.profile_image_url
    : '';
  const fallback = escapeHtml((name || 'P').trim().charAt(0).toUpperCase() || 'P');
  const avatar = imageUrl
    ? `<img src="${escapeHtml(imageUrl)}" alt="">`
    : fallback;
  return `
    <span class="played-by-avatar">${avatar}</span>
    <span>Played by ${escapeHtml(name)}${playedByGameweekText(effect)}</span>
  `;
}

function isPredictionCurse(effect) {
  return predictionCurseKeys.has(effectKey(effect));
}

function isPredictionPower(effect) {
  return predictionPowerKeys.has(effectKey(effect));
}

function effectCategory(effect) {
  const definition = effectDefinition(effect);
  const key = effectKey(effect);
  if (definition.category === 'super' || key.startsWith('super_')) {
    return 'super';
  }
  return isPredictionCurse(effect) ? 'curse' : 'power';
}

function sameId(left, right) {
  return left != null && right != null && String(left) === String(right);
}

function avatar(member) {
  const imageUrl = member.profile_image_url?.startsWith('data:image/')
    ? member.profile_image_url
    : null;

  if (imageUrl) {
    return `<img src="${escapeHtml(imageUrl)}" alt="">`;
  }

  return escapeHtml((member.display_name || 'P').trim().charAt(0).toUpperCase() || 'P');
}

function selectedGameweek() {
  return state.gameweeks[state.selectedGameweekIndex] || null;
}

function fixturesForGameweek(gameweekId) {
  return state.fixturesByGameweek.get(String(gameweekId)) || [];
}

function gameweekHasLockedPredictions(gameweek) {
  const fixtures = fixturesForGameweek(gameweek.gameweek_id).filter((fixture) => fixture.status !== 'postponed');
  return fixtures.some((fixture) => isPast(fixture.prediction_locks_at));
}

function predictionScoreText(prediction, locked, canViewPrediction) {
  if (!canViewPrediction) {
    return '-';
  }
  if (!prediction) {
    return locked ? 'X-X' : '-';
  }
  return `${prediction.home_goals}-${prediction.away_goals}`;
}

function initialGameweekIndex(activeGameweek) {
  const activeIndex = state.gameweeks.findIndex((gameweek) => (
    String(gameweek.gameweek_id) === String(activeGameweek?.gameweek_id)
  ));

  if (activeIndex >= 0) {
    return activeIndex;
  }

  const publicIndexes = state.gameweeks
    .map((gameweek, index) => ({ gameweek, index }))
    .filter(({ gameweek }) => gameweekHasLockedPredictions(gameweek));

  if (publicIndexes.length) {
    return publicIndexes[publicIndexes.length - 1].index;
  }

  return 0;
}

function renderPlayers() {
  playerPills.style.setProperty('--player-columns', state.members.length <= 5 ? Math.max(1, state.members.length) : Math.ceil(state.members.length / 2));
  playerPills.innerHTML = state.members.map((member) => `
    <button class="player-pill ${member.user_id === state.selectedUserId ? 'active' : ''}" type="button" data-user-id="${member.user_id}" aria-label="${escapeHtml(member.display_name)}" title="${escapeHtml(member.display_name)}">
      <span class="player-pill-name" style="color: ${/^#[0-9a-f]{6}$/i.test(member.favorite_color || '') ? member.favorite_color : '#ffffff'}"><span>${escapeHtml(member.display_name)}</span></span>
      <span class="player-pill-avatar">${avatar(member)}</span>
    </button>
  `).join('');

  playerPills.querySelectorAll('[data-user-id]').forEach((button) => {
    button.addEventListener('click', () => {
      state.selectedUserId = button.dataset.userId;
      render();
    });
  });
}

async function loadPredictions(gameweek, fixtures) {
  if (!fixtures.length) {
    return { primary: new Map(), hedges: [] };
  }

  const { data, error } = await supabase
    .from('predictions')
    .select('fixture_id, home_goals, away_goals, prediction_slot, source_card_effect_id, updated_at')
    .eq('competition_id', state.league.id)
    .eq('user_id', state.selectedUserId)
    .in('fixture_id', fixtures.map((fixture) => fixture.id));

  if (error) {
    throw error;
  }

  return {
    primary: new Map((data || [])
      .filter((prediction) => prediction.prediction_slot === 'primary')
      .map((prediction) => [prediction.fixture_id, prediction])),
    hedges: (data || []).filter((prediction) => (
      prediction.prediction_slot === 'hedge' || /^hedge_\d+$/.test(String(prediction.prediction_slot || ''))
    )),
  };
}

async function loadResults(fixtures) {
  if (!fixtures.length) {
    return new Map();
  }

  const { data, error } = await supabase
    .from('match_results')
    .select('fixture_id, home_goals, away_goals, had_clean_sheet')
    .in('fixture_id', fixtures.map((fixture) => fixture.id));

  if (error) {
    throw error;
  }

  return new Map((data || []).map((result) => [result.fixture_id, result]));
}

async function loadFixtureScores(gameweek, fixtures) {
  if (!fixtures.length) {
    return new Map();
  }

  const { data, error } = await supabase
    .from('prediction_fixture_scores')
    .select('fixture_id, points, is_correct_score, is_correct_result')
    .eq('competition_id', state.league.id)
    .eq('user_id', state.selectedUserId)
    .eq('gameweek_id', gameweek.gameweek_id)
    .in('fixture_id', fixtures.map((fixture) => fixture.id));

  if (error) {
    throw error;
  }

  return new Map((data || []).map((score) => [score.fixture_id, score]));
}

async function loadCurseOverrides(gameweek, fixtures) {
  if (!fixtures.length) {
    return [];
  }

  const fixtureIds = fixtures.map((fixture) => fixture.id);
  const [hatedResult, randomResult] = await Promise.all([
    supabase
      .from('curse_hated_forced_predictions')
      .select('fixture_id, home_goals, away_goals, card_effect_id')
      .eq('competition_id', state.league.id)
      .eq('gameweek_id', gameweek.gameweek_id)
      .eq('target_user_id', state.selectedUserId)
      .in('fixture_id', fixtureIds),
    supabase
      .from('curse_gambler_rolls')
      .select('fixture_id, home_goals, away_goals, card_effect_id')
      .eq('competition_id', state.league.id)
      .eq('gameweek_id', gameweek.gameweek_id)
      .eq('target_user_id', state.selectedUserId)
      .in('fixture_id', fixtureIds),
  ]);

  if (hatedResult.error) {
    throw hatedResult.error;
  }
  if (randomResult.error) {
    throw randomResult.error;
  }

  return [...(hatedResult.data || []), ...(randomResult.data || [])];
}

function isEffectForGameweek(effect, gameweek) {
  const gameweekId = Number(gameweek.gameweek_id);
  const directGameweek = !effect.gameweek_id || Number(effect.gameweek_id) === gameweekId;
  const startsOk = !effect.start_gameweek_id || Number(effect.start_gameweek_id) <= gameweekId;
  const endsOk = !effect.end_gameweek_id || Number(effect.end_gameweek_id) >= gameweekId;
  return directGameweek && startsOk && endsOk;
}

async function loadPredictionEffects(gameweek) {
  // Only request a member's saved scoreline once the gameweek has started.
  const showPicks = isPast(gameweek.first_fixture_kickoff_at);
  const columns = [
    'id, fixture_id, gameweek_id, start_gameweek_id, end_gameweek_id, played_at',
    'played_by_user_id, target_user_id, status, payload',
    'card_definitions(effect_key, name, description, category)',
  ];
  if (showPicks) columns.push('super_score_picks(home_goals, away_goals)');
  const query = supabase
    .from('active_card_effects')
    .select(columns.join(','))
    .eq('competition_id', state.league.id)
    .eq('season_id', state.league.season_id);
  if (showPicks) {
    query.eq('super_score_picks.gameweek_id', gameweek.gameweek_id)
      .eq('super_score_picks.user_id', state.selectedUserId);
  }
  const { data, error } = await query.in('status', ['active', 'resolved']);

  if (error) {
    throw error;
  }

  const effects = (data || [])
    .filter((effect) => isEffectForGameweek(effect, gameweek))
    .filter((effect) => (
      (isPredictionCurse(effect) && sameId(effect.target_user_id, state.selectedUserId))
      || (isPredictionPower(effect) && sameId(effect.played_by_user_id, state.selectedUserId))
    ));

  const playedByUserIds = [...new Set(effects.map((effect) => effect.played_by_user_id).filter(Boolean))];
  state.effectProfiles = new Map(state.members.map(member => [member.user_id, { ...member, id: member.user_id }]));
  const missingProfileIds = playedByUserIds.filter(id => !state.effectProfiles.has(id));
  if (missingProfileIds.length) {
    const { data: profiles, error: profilesError } = await supabase
      .from('profiles')
      .select('id, display_name, profile_image_url')
      .in('id', missingProfileIds);

    if (profilesError) {
      throw profilesError;
    }

    (profiles || []).forEach(profile => state.effectProfiles.set(profile.id, profile));
  }

  return effects;
}

function curseAppliesToFixture(effect, fixture, prediction, override) {
  const key = effectKey(effect);
  if (sameId(override?.source_card_effect_id, effect.id)) {
    return true;
  }

  if (key === 'curse_deleted_match' || key === 'curse_hated') {
    return sameId(effect.fixture_id, fixture.id);
  }

  if (key === 'curse_gambler') {
    const ids = effect.payload?.gambler_fixture_ids || [];
    return ids.some((id) => sameId(id, fixture.id));
  }

  if (key === 'curse_glasses') {
    return prediction && Number(prediction.home_goals) === 0 && Number(prediction.away_goals) === 0;
  }

  return true;
}

function allPredictionCursesForFixture(fixture, effects, prediction, override) {
  return effects
    .filter(isPredictionCurse)
    .filter((effect) => curseAppliesToFixture(effect, fixture, prediction, override))
    .sort((a, b) => new Date(a.played_at || 0) - new Date(b.played_at || 0));
}

function predictionCursesForFixture(fixture, effects, prediction, override) {
  const curses = allPredictionCursesForFixture(fixture, effects, prediction, override);
  const deletedMatchCurses = curses.filter((effect) => effectKey(effect) === 'curse_deleted_match');
  return deletedMatchCurses.length ? deletedMatchCurses : curses;
}

function deletedMatchCurseForFixture(fixture, effects) {
  return allPredictionCursesForFixture(fixture, effects, null, null)
    .filter((effect) => effectKey(effect) === 'curse_deleted_match')
    .at(-1) || null;
}

function effectPlayedAtMs(effect) {
  return new Date(effect?.played_at || 0).getTime() || 0;
}

function buildLatestCurseOverrideMap(rows, effects) {
  const effectById = new Map(effects.map((effect) => [String(effect.id), effect]));
  const overrides = new Map();

  (rows || [])
    .filter((row) => effectById.has(String(row.card_effect_id)))
    .sort((a, b) => (
      effectPlayedAtMs(effectById.get(String(a.card_effect_id)))
      - effectPlayedAtMs(effectById.get(String(b.card_effect_id)))
    ))
    .forEach((row) => {
      overrides.set(row.fixture_id, {
        fixture_id: row.fixture_id,
        home_goals: row.home_goals,
        away_goals: row.away_goals,
        prediction_slot: 'curse_override',
        source_card_effect_id: row.card_effect_id,
      });
    });

  return overrides;
}

function predictionPowersForFixture(fixture, effects, context = {}) {
  const fixtureStats = state.fixtureGameStats.get(String(fixture.id));
  return effects
    .filter(isPredictionPower)
    .filter((effect) => {
      const key = effectKey(effect);
      if (key === 'super_score') {
        const pick = normaliseNested(effect.super_score_picks);
        return pick?.home_goals != null && pick.away_goals != null
          && pick.home_goals === context.result?.home_goals
          && pick.away_goals === context.result?.away_goals;
      }
      if (key === 'power_pessimist') {
        return Boolean(context.showPessimist);
      }
      if (key === 'power_laundrette') {
        return Boolean(context.isCorrectResult && context.hadCleanSheet && Number(context.points || 0) > 0);
      }
      if (key === 'power_snow') {
        return Boolean(fixtureStats?.played_in_heavy_snow) && Number(context.points || 0) > 0;
      }
      return !effect.fixture_id || sameId(effect.fixture_id, fixture.id);
    })
    .sort((a, b) => new Date(a.played_at || 0) - new Date(b.played_at || 0));
}

async function loadFixtureGameStats(fixtures) {
  state.fixtureGameStats = new Map();
  if (!fixtures.length) {
    return;
  }

  const { data, error } = await supabase
    .from('fixture_game_stats')
    .select('fixture_id, played_in_heavy_snow')
    .in('fixture_id', fixtures.map((fixture) => fixture.id));

  if (error) {
    return;
  }

  state.fixtureGameStats = new Map((data || []).map((row) => [String(row.fixture_id), row]));
}

function renderCurseMarker(fixture, curses) {
  if (!curses.length) {
    return '';
  }

  const label = curses.length === 1 ? 'View active curse' : `View ${curses.length} active curses`;
  return `<button class="curse-marker" type="button" data-card-fixture="${fixture.id}" data-card-kind="curse" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><span>&#9760;</span></button>`;
}

function renderPowerMarker(fixture, powers, bonus, slot) {
  if (!powers.length) {
    return '';
  }

  const kind = bonus ? 'super' : 'power';
  const label = bonus
    ? `View Super Score (+${bonus} UC)`
    : (powers.length === 1 ? 'View active power' : `View ${powers.length} active powers`);
  const markerId = slot ? `${fixture.id}:${slot}` : fixture.id;
  state.visibleEffectsByFixture.set(`${markerId}:${kind}`, powers);
  return `<button class="${kind}-marker" type="button" data-card-fixture="${escapeHtml(markerId)}" data-card-kind="${kind}" aria-label="${escapeHtml(label)}" title="${escapeHtml(label)}"><span>&#9994;</span></button>`;
}

function renderPredictionActions(fixture, powers, curses, points, slot) {
  const bonus = powers.filter((power) => effectKey(power) === 'super_score').length * superScorePointsPerMatch;
  const total = points + bonus;
  return `
    <span class="row-actions">
      ${renderPowerMarker(fixture, powers, bonus, slot)}
      ${renderCurseMarker(fixture, curses)}
      ${total ? `<span class="uc-point-badge" aria-label="${total} UC points">${total}</span>` : ''}
    </span>
    ${bonus ? `<span class="super-score-breakdown">Prediction ${points} <b>+${bonus} Super Score</b></span>` : ''}
  `;
}

function pessimistSucceeded(fixtures, results) {
  const resultRows = fixtures.map((fixture) => results.get(fixture.id));
  return resultRows.length > 0
    && resultRows.every(Boolean)
    && resultRows.every((result) => Number(result.home_goals) < 3 && Number(result.away_goals) < 3);
}

function predictionClass(prediction, result, locked) {
  if (!locked || !prediction || !result) {
    return '';
  }

  const predictedHome = Number(prediction.home_goals);
  const predictedAway = Number(prediction.away_goals);
  const actualHome = Number(result.home_goals);
  const actualAway = Number(result.away_goals);

  if (predictedHome === actualHome && predictedAway === actualAway) {
    return 'correct-score';
  }

  if (Math.sign(predictedHome - predictedAway) === Math.sign(actualHome - actualAway)) {
    return 'correct-result';
  }

  return 'incorrect';
}

function rawPredictionPoints(prediction, result) {
  if (!prediction || !result) {
    return 0;
  }

  const predictedHome = Number(prediction.home_goals);
  const predictedAway = Number(prediction.away_goals);
  const actualHome = Number(result.home_goals);
  const actualAway = Number(result.away_goals);

  if (predictedHome === actualHome && predictedAway === actualAway) {
    return 3;
  }

  if (Math.sign(predictedHome - predictedAway) === Math.sign(actualHome - actualAway)) {
    return 1;
  }

  return 0;
}

function hedgeSlotNumber(prediction) {
  if (prediction.prediction_slot === 'hedge') {
    return 1;
  }
  const match = /^hedge_(\d+)$/.exec(String(prediction.prediction_slot || ''));
  return match ? Number(match[1]) : 1;
}

function curseCardDetailMarkup(effect) {
  const category = effectCategory(effect);
  return `
    <div class="curse-card-wrap">
      <div class="curse-card-played-by">${playedByMarkup(effect)}</div>
      <article class="curse-detail-card ${category === 'power' ? 'power-detail-card' : ''} ${category === 'super' ? 'super-detail-card' : ''}">
        <strong>${escapeHtml(effectName(effect))}</strong>
        <p>${escapeHtml(effectDescription(effect))}</p>
      </article>
    </div>
  `;
}

function openCurseModal(fixtureId, kind = 'curse') {
  const effects = state.visibleEffectsByFixture.get(`${fixtureId}:${kind}`) || [];
  if (!curseModal || !curseModalBody || !effects.length) {
    return;
  }

  const titleElement = curseModal.querySelector('h2');
  if (titleElement) {
    const plural = effects.length > 1;
    const heading = { super: 'Super Card', power: 'Power', curse: 'Curse' }[kind];
    titleElement.textContent = kind === 'super' && plural ? 'Active Cards' : `Active ${heading}${plural ? 's' : ''}`;
  }
  let activeIndex = kind === 'super' ? effects.findIndex((effect) => effectKey(effect) === 'super_score') : 0;
  const renderPage = () => {
    curseModalBody.classList.remove('audit-trail');
    curseModalBody.innerHTML = `
      <div class="card-effect-pager">
        <div class="card-effect-pager-card">${curseCardDetailMarkup(effects[activeIndex])}</div>
        ${effects.length > 1 ? `<div class="card-effect-pager-nav">
          <button type="button" class="card-effect-pager-btn" data-card-page="previous" ${activeIndex === 0 ? 'disabled' : ''}>Previous</button>
          <span class="card-effect-pager-count">${activeIndex + 1} of ${effects.length}</span>
          <button type="button" class="card-effect-pager-btn" data-card-page="next" ${activeIndex === effects.length - 1 ? 'disabled' : ''}>Next</button>
        </div>` : ''}
      </div>`;
    curseModalBody.querySelectorAll('[data-card-page]').forEach((button) => {
      button.addEventListener('click', () => {
        activeIndex += button.dataset.cardPage === 'next' ? 1 : -1;
        activeIndex = Math.max(0, Math.min(effects.length - 1, activeIndex));
        renderPage();
      });
    });
  };
  renderPage();
  curseModal.classList.add('show');
  curseModal.setAttribute('aria-hidden', 'false');

}

function closeCurseModal() {
  if (!curseModal) {
    return;
  }

  curseModal.classList.remove('show');
  curseModal.setAttribute('aria-hidden', 'true');
}

function wireCurseMarkers() {
  predictionList.querySelectorAll('[data-card-fixture]').forEach((button) => {
    button.addEventListener('click', (event) => {
      event.stopPropagation();
      openCurseModal(button.dataset.cardFixture, button.dataset.cardKind || 'curse');
    });
  });
}

function wireResultRows() {
  predictionList.querySelectorAll('[data-result-toggle]').forEach((row) => {
    const toggle = () => {
      const expanded = row.classList.toggle('expanded');
      row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
      row.querySelector('.actual-result-row')?.setAttribute('aria-hidden', expanded ? 'false' : 'true');
    };

    row.addEventListener('click', toggle);
    row.addEventListener('keydown', (event) => {
      if (event.target === row && (event.key === 'Enter' || event.key === ' ')) {
        event.preventDefault();
        toggle();
      }
    });
  });
}

function renderFixtureKickoff(fixture) {
  const label = kickoffLabel(fixture.kickoff_at);
  if(label === 'TBC') return '<span class="fixture-kickoff is-tbc">TBC</span>';
  const [weekday, time] = label.split(' ');
  return `<time class="fixture-kickoff" datetime="${escapeHtml(fixture.kickoff_at)}" title="${escapeHtml(label)} UK kick-off"><span class="kickoff-day">${escapeHtml(weekday)}</span><span class="kickoff-clock">${escapeHtml(time)}</span></time>`;
}
async function renderPredictionRows(gameweek) {
  const fixtures = fixturesForGameweek(gameweek.gameweek_id)
    .filter((fixture) => fixture.status !== 'postponed')
    .sort((a, b) => new Date(a.kickoff_at) - new Date(b.kickoff_at));

  if (!fixtures.length) {
    predictionList.innerHTML = '<p class="state-text">No fixtures found for this gameweek.</p>';
    return;
  }

  const requestedUserId = state.selectedUserId;
  const [predictions, results, fixtureScores, curseOverrideRows, predictionEffects] = await boundedRead(() => Promise.all([
    loadPredictions(gameweek, fixtures),
    loadResults(fixtures),
    loadFixtureScores(gameweek, fixtures),
    loadCurseOverrides(gameweek, fixtures),
    loadPredictionEffects(gameweek),
    loadFixtureGameStats(fixtures),
  ]));
  if (state.selectedUserId !== requestedUserId || selectedGameweek()?.gameweek_id !== gameweek.gameweek_id) return;
  state.visibleEffectsByFixture = new Map();
  const visibleEffectIds = new Set(predictionEffects.map((effect) => String(effect.id)));
  const curseOverrides = buildLatestCurseOverrideMap(curseOverrideRows, predictionEffects);
  const showPessimistPowers = pessimistSucceeded(fixtures, results);
  const primaryPredictions = predictions.primary;
  const hedgePredictions = predictions.hedges;
  // A fixture earns one total even if multiple prediction slots tie. Prefer the primary on ties.
  const scoringPredictions = new Map(primaryPredictions);
  hedgePredictions.forEach((hedge) => {
    const result = results.get(hedge.fixture_id);
    const current = scoringPredictions.get(hedge.fixture_id);
    if (result && (!current || rawPredictionPoints(hedge, result) > rawPredictionPoints(current, result))) {
      scoringPredictions.set(hedge.fixture_id, hedge);
    }
  });

  const fixtureRows = fixtures.map((fixture) => {
    const locked = isPast(fixture.prediction_locks_at);
    const rawOverride = curseOverrides.get(fixture.id);
    const override = rawOverride && visibleEffectIds.has(String(rawOverride.source_card_effect_id))
      ? rawOverride
      : null;
    // A forced Curse prediction is no longer controlled by the target, so it is
    // public to the league immediately. Ordinary predictions remain private
    // until their fixture locks.
    const forcedCurseVisible = Boolean(override);
    const canViewPrediction = locked || sameId(state.selectedUserId, state.user.id) || forcedCurseVisible;
    const primaryPrediction = primaryPredictions.get(fixture.id);
    const deletedMatch = canViewPrediction ? deletedMatchCurseForFixture(fixture, predictionEffects) : null;
    const prediction = canViewPrediction
      ? (deletedMatch ? null : (override || primaryPrediction))
      : null;
    const result = results.get(fixture.id);
    const scored = fixtureScores.get(fixture.id);
    const hadCleanSheet = Boolean(result?.had_clean_sheet || Number(result?.home_goals) === 0 || Number(result?.away_goals) === 0);
    const primaryUnused = canViewPrediction && scoringPredictions.get(fixture.id) !== primaryPrediction;
    const resultClass = scored
      ? (scored.is_correct_score ? 'correct-score' : scored.is_correct_result ? 'correct-result' : (locked && prediction && result ? 'incorrect' : ''))
      : predictionClass(prediction, result, locked);
    const points = primaryUnused ? 0 : Number(scored?.points || 0);
    const curses = canViewPrediction
      ? predictionCursesForFixture(fixture, predictionEffects, prediction, override)
      : [];
    const powers = (locked || sameId(state.selectedUserId, state.user.id))
      ? predictionPowersForFixture(fixture, predictionEffects, {
        showPessimist: showPessimistPowers,
        result: locked && !primaryUnused ? result : null,
        points,
        isCorrectResult: Boolean(scored?.is_correct_result),
        hadCleanSheet,
      })
      : [];
    state.visibleEffectsByFixture.set(`${fixture.id}:curse`, curses);
    const score = predictionScoreText(prediction, locked, canViewPrediction);
    const actualScore = result
      ? `${result.home_goals}-${result.away_goals}`
      : '-';
    return `
      <div class="prediction-row ${locked ? 'locked' : 'unlocked'} ${forcedCurseVisible ? 'curse-forced' : ''} ${primaryUnused ? 'unused-hedged' : ''} ${locked && !prediction ? 'missed' : ''} ${resultClass}" data-result-toggle role="button" tabindex="0" aria-expanded="false">
        ${renderFixtureKickoff(fixture)}
        <span>${escapeHtml(teamName(fixture.home_team_id))}</span>
        <strong>${escapeHtml(score)}</strong>
        <span>${escapeHtml(teamName(fixture.away_team_id))}</span>
        ${renderPredictionActions(fixture, powers, curses, points)}
        <span class="actual-result-row" aria-hidden="true">
          <span class="actual-result-label">FT</span>
          <span class="actual-result-home">${escapeHtml(teamName(fixture.home_team_id))}</span>
          <strong class="actual-result-score">${escapeHtml(actualScore)}</strong>
          <span class="actual-result-away">${escapeHtml(teamName(fixture.away_team_id))}</span>
          <span aria-hidden="true"></span>
        </span>
      </div>
    `;
  });

  const hedgeRows = hedgePredictions
    .sort((a, b) => (
      String(a.fixture_id).localeCompare(String(b.fixture_id))
      || hedgeSlotNumber(a) - hedgeSlotNumber(b)
      || String(a.updated_at || '').localeCompare(String(b.updated_at || ''))
    ))
    .map((prediction) => {
      const fixture = fixtures.find((item) => String(item.id) === String(prediction.fixture_id));
      if (!fixture) {
        return '';
      }
      const locked = isPast(fixture.prediction_locks_at);
      const canViewPrediction = locked || sameId(state.selectedUserId, state.user.id);
      if (!canViewPrediction) {
        return '';
      }
      const result = results.get(fixture.id);
      const scored = fixtureScores.get(fixture.id);
      const hadCleanSheet = Boolean(result?.had_clean_sheet || Number(result?.home_goals) === 0 || Number(result?.away_goals) === 0);
      const hedgeUnused = Boolean(result) && scoringPredictions.get(fixture.id) !== prediction;
      const points = hedgeUnused ? 0 : Number(scored?.points || 0);
      const resultClass = predictionClass(prediction, result, locked);
      const powers = predictionPowersForFixture(fixture, predictionEffects, {
        showPessimist: showPessimistPowers,
        result: locked && !hedgeUnused ? result : null,
        points,
        isCorrectResult: Boolean(scored?.is_correct_result),
        hadCleanSheet,
      });
      const actualScore = result ? `${result.home_goals}-${result.away_goals}` : '-';
      return `
        <div class="prediction-row hedge-row ${locked ? 'locked' : 'unlocked'} ${hedgeUnused ? 'unused-hedged' : ''} ${resultClass}" data-result-toggle role="button" tabindex="0" aria-expanded="false">
          <span class="kickoff-slot">${renderFixtureKickoff(fixture)}<span class="hedge-badge">Hedge</span></span>
          <span>${escapeHtml(teamName(fixture.home_team_id))}</span>
          <strong>${escapeHtml(`${prediction.home_goals}-${prediction.away_goals}`)}</strong>
          <span>${escapeHtml(teamName(fixture.away_team_id))}</span>
          ${renderPredictionActions(fixture, powers, [], points, prediction.prediction_slot)}
          <span class="actual-result-row" aria-hidden="true">
            <span class="actual-result-label">FT</span>
            <span class="actual-result-home">${escapeHtml(teamName(fixture.home_team_id))}</span>
            <strong class="actual-result-score">${escapeHtml(actualScore)}</strong>
            <span class="actual-result-away">${escapeHtml(teamName(fixture.away_team_id))}</span>
            <span aria-hidden="true"></span>
          </span>
        </div>
      `;
    });

  predictionList.innerHTML = [...fixtureRows, ...hedgeRows].join('');
  wireCurseMarkers();
  wireResultRows();
}

async function render() {
  const gameweek = selectedGameweek();
  if (!gameweek) {
    title.textContent = 'No predictions found';
    subtitle.textContent = 'No gameweeks are available for this league.';
    predictionList.innerHTML = '';
    return;
  }

  const selectedName = memberName(state.selectedUserId);
  title.textContent = `${selectedName}'s Predictions`;
  subtitle.textContent = `Gameweek ${gameweek.gameweek_number}`;
  currentGameweek.textContent = `GW${gameweek.gameweek_number}`;
  previousButton.disabled = state.selectedGameweekIndex <= 0;
  nextButton.disabled = state.selectedGameweekIndex >= state.gameweeks.length - 1;
  renderPlayers();

  try {
    await renderPredictionRows(gameweek);
  } catch (error) {
    predictionList.innerHTML = `<p class="state-text">${escapeHtml(error.message || 'Could not load predictions.')}</p>`;
  }
}

async function loadData() {
  const [teamsResponse, deadlinesResponse, fixturesResponse, membersResponse] = await boundedRead(() => Promise.all([
    supabase.from('teams').select('id, name').order('name', { ascending: true }),
    supabase
      .from('gameweek_deadlines')
      .select('gameweek_id, season_id, gameweek_number, first_fixture_kickoff_at, star_man_locks_at')
      .eq('season_id', state.league.season_id)
      .order('gameweek_number', { ascending: true }),
    supabase
      .from('fixtures')
      .select('id, season_id, gameweek_id, home_team_id, away_team_id, kickoff_at, prediction_locks_at, status, sort_order')
      .eq('season_id', state.league.season_id)
      .order('kickoff_at', { ascending: true }),
    supabase
      .from('competition_members')
      .select('user_id, joined_at, profiles(display_name, profile_image_url, favorite_color)')
      .eq('competition_id', state.league.id)
      .order('joined_at', { ascending: true }).order('user_id', { ascending: true }),
  ]));

  for (const response of [teamsResponse, deadlinesResponse, fixturesResponse, membersResponse]) {
    if (response.error) {
      throw response.error;
    }
  }

  state.teams = new Map((teamsResponse.data || []).map((team) => [team.id, team.name]));
  state.gameweeks = (deadlinesResponse.data || [])
    .filter((gameweek) => Number(gameweek.gameweek_id) >= Number(state.league.starts_gameweek_id));
  state.fixturesByGameweek = new Map();
  (fixturesResponse.data || []).forEach((fixture) => {
    const key = String(fixture.gameweek_id);
    const group = state.fixturesByGameweek.get(key) || [];
    group.push(fixture);
    state.fixturesByGameweek.set(key, group);
  });
  state.members = (membersResponse.data || []).map((member) => {
    const profile = normaliseNested(member.profiles);
    return {
      user_id: member.user_id,
      display_name: profile?.display_name || 'Player',
      favorite_color: profile?.favorite_color || '#ffffff',
      profile_image_url: profile?.profile_image_url || null,
    };
  });

  state.selectedUserId = state.user.id;
  state.selectedGameweekIndex = initialGameweekIndex(selectActiveGameweek(state.gameweeks, state.fixturesByGameweek));
}

function scheduleCurseRefresh() {
  window.clearTimeout(state.curseRefreshTimer);
  state.curseRefreshTimer = window.setTimeout(() => render(), 180);
}

function subscribeToForcedCurseOutcomes() {
  if (state.curseChannel) supabase.removeChannel(state.curseChannel);
  state.curseChannel = supabase
    .channel(`all-predictions-curses-${state.league.id}`)
    .on('postgres_changes', {
      event: '*', schema: 'public', table: 'active_card_effects', filter: `competition_id=eq.${state.league.id}`,
    }, scheduleCurseRefresh)
    .on('postgres_changes', {
      event: '*', schema: 'public', table: 'curse_hated_forced_predictions', filter: `competition_id=eq.${state.league.id}`,
    }, scheduleCurseRefresh)
    .on('postgres_changes', {
      event: '*', schema: 'public', table: 'curse_gambler_rolls', filter: `competition_id=eq.${state.league.id}`,
    }, scheduleCurseRefresh)
    .subscribe();
}

previousButton.addEventListener('click', () => {
  state.selectedGameweekIndex = Math.max(0, state.selectedGameweekIndex - 1);
  render();
});

nextButton.addEventListener('click', () => {
  state.selectedGameweekIndex = Math.min(state.gameweeks.length - 1, state.selectedGameweekIndex + 1);
  render();
});

closeCurseButton?.addEventListener('click', closeCurseModal);
curseModal?.addEventListener('click', (event) => {
  if (event.target === curseModal) {
    closeCurseModal();
  }
});

async function initializeAllPredictions() {
  try {
    const context = await loadLeagueContext();
    setPageLoaderProgress(32);
    if (context.error) {
      title.textContent = 'Predictions unavailable';
      subtitle.textContent = context.error;
      predictionList.innerHTML = '';
      return;
    }

    state.user = context.user;
    state.league = context.league;
    leagueBackLink.href = leagueUrl('league.html', state.league.id);
    leagueBackLink.removeAttribute('aria-disabled');
    setPageLoaderProgress(52);
    await loadData();
    setPageLoaderProgress(78);
    await render();
    setPageLoaderProgress(94);
    subscribeToForcedCurseOutcomes();
  } catch (error) {
    title.textContent = 'Predictions unavailable';
    subtitle.textContent = error.message || 'Could not load predictions.';
    predictionList.innerHTML = '';
  } finally {
    finishPageLoader();
  }
}

initializeAllPredictions();

window.addEventListener('beforeunload', () => {
  window.clearTimeout(state.curseRefreshTimer);
  if (state.curseChannel) supabase.removeChannel(state.curseChannel);
});
