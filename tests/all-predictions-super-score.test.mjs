import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

// Exercise the page renderer with fixture data and no signed-in browser.
const source = readFileSync(new URL('../assets/js/all-predictions.js', import.meta.url), 'utf8');
const renderer = source.slice(source.indexOf('const title ='), source.indexOf('async function render()'));
const goals = (home_goals, away_goals) => ({ home_goals, away_goals });
const effect = (effect_key, extra = {}) => ({
  id: effect_key, gameweek_id: 1, played_by_user_id: 'player',
  card_definitions: { effect_key, name: effect_key === 'super_score' ? 'Super Score' : effect_key },
  ...extra,
});

async function render({ pick = goals(2, 1), result = goals(2, 1), points = 0,
  predictions = [goals(1, 1)], extra = [], locked = true, card = {} } = {}) {
  const fixture = { id: 'match', prediction_locks_at: locked ? '2000-01-01' : '2999-01-01' };
  const week = { gameweek_id: 1, gameweek_number: 16, first_fixture_kickoff_at: fixture.prediction_locks_at };
  const tables = {
    active_card_effects: [...extra, effect('super_score', { super_score_picks: pick, ...card })],
    predictions: predictions.map((score, i) => ({
      ...score, fixture_id: fixture.id, prediction_slot: i ? 'hedge_' + i : 'primary',
    })),
    match_results: result ? [{ fixture_id: fixture.id, ...result }] : [],
    prediction_fixture_scores: result && predictions.length
      ? [{ fixture_id: fixture.id, points, is_correct_result: points === 1, is_correct_score: points === 3 }]
      : [],
  };
  const nodes = {};
  const document = { querySelector(key) {
    return nodes[key] ??= {
      classList: { add() {}, remove() {} }, setAttribute() {},
      querySelectorAll: () => [], querySelector: (name) => document.querySelector(name),
    };
  } };
  const page = vm.runInNewContext(renderer + '\n({ state, renderPredictionRows, openCurseModal })', {
    document, escapeHtml: String, shortTeamName: String, kickoffLabel: () => 'TBC',
    normaliseNested: (value) => Array.isArray(value) ? value[0] : value,
    boundedRead: (read) => read(),
    supabase: { from: (table) => ({
      select(fields) {
        if (table === 'active_card_effects') assert.equal(fields.includes('super_score_picks('), locked);
        return this;
      },
      eq() { return this; }, in: () => ({ data: tables[table] || [] }),
    }) },
  });
  Object.assign(page.state, {
    league: { id: 'league', season_id: 'season' }, user: { id: 'viewer' }, selectedUserId: 'player',
    members: [{ user_id: 'player', display_name: 'Player' }], gameweeks: [week],
    fixturesByGameweek: new Map([['1', [fixture]]]),
  });
  await page.renderPredictionRows(week);
  const rows = nodes['[data-prediction-list]'].innerHTML;
  const marker = rows.match(/data-card-fixture="([^"]+)" data-card-kind="super"/);
  if (marker) page.openCurseModal(marker[1], 'super');
  return { rows, modal: nodes['[data-curse-modal-body]'].innerHTML };
}

test('matching results add Super Score to the UC badge independently of prediction accuracy', async () => {
  for (const [predictions, points] of [[[goals(1, 0)], 1], [[goals(1, 1)], 0], [[goals(2, 1)], 3], [[], 0]]) {
    const { rows, modal } = await render({ predictions, points });
    assert.ok(rows.includes('aria-label="' + (points + 3) + ' UC points"'));
    assert.doesNotMatch(rows, /super-score-breakdown|Prediction \d|\+3 Super Score/);
    assert.match(rows, /<button class="super-marker"[^>]*aria-label="View Super Score \(\+3 UC\)"/);
    assert.match(modal, /Super Score[\s\S]*2–1[\s\S]*\+3 UC/);
  }
});

test('no marker or bonus for a reversed, unplayed, hidden or unrelated scoreline', async () => {
  for (const options of [
    { result: goals(1, 2) }, { result: null }, { pick: null }, { pick: [] }, { locked: false },
    { card: { played_by_user_id: 'someone-else' } }, { card: { gameweek_id: 2 } },
  ]) {
    const { rows, modal } = await render(options);
    assert.doesNotMatch(rows, /super-marker|super-score-breakdown|uc-point-badge/);
    assert.equal(modal, undefined);
  }
});

test('a 0–0 bonus can coexist with a curse that cancels prediction points', async () => {
  const { rows } = await render({
    pick: [goals(0, 0)], result: goals(0, 0), predictions: [goals(0, 0)],
    extra: [effect('curse_glasses', { target_user_id: 'player' })],
  });
  assert.match(rows, /super-marker[\s\S]*curse-marker[\s\S]*3 UC points/);
});

test('a winning or tied hedge shows only one bonus and keeps both cards available', async () => {
  for (const first of [goals(1, 1), goals(3, 0)]) {
    const { rows, modal } = await render({
      points: 1, predictions: [first, goals(1, 0)], extra: [effect('power_hedge')],
    });
    assert.equal(rows.match(/super-marker/g).length, 1);
    assert.equal(rows.match(/uc-point-badge/g).length, 1);
    assert.match(rows, /4 UC points/);
    assert.match(modal, /Super Score[\s\S]*of 2/);
  }
});
