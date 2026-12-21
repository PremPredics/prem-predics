import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { testDependency } from './support/dependencies.mjs';
import { fakeSupabase } from './support/fake-supabase.mjs';

const { JSDOM } = testDependency('jsdom');
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const html = read('power-cards.html');
const worker = read('service-worker.js');

function shop(t, rows = []) {
  const { window } = new JSDOM(html, { runScripts: 'outside-only' });
  t.after(() => window.close());
  const { document } = window;
  const find = selector => document.querySelector(selector);
  const supabase = fakeSupabase({ card_draw_tokens: rows });
  const context = { league: { id: 'league' }, user: { id: 'me' } };
  Object.assign(window, { supabase, context });
  const slice = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
  window.eval(`
    let medalBalances = null, sequenceInProgress = false;
    const gameState = window.gameState = {};
    ${slice('function starterCardDrawLocked()', 'function starterCardDrawLockedText()')}
    ${slice('function updateMedalDisplays()', 'function getPlayerName(')}
    ${slice('async function syncMedals()', 'async function refreshHands(')}
    ${slice('function setDeckChoiceBusy(', 'function openDiscardPile(')}
    window.runtime = { ${slice('async redeemCardDraw(', 'async drawEffectCards(')} };
    Object.assign(window, { updateMedalDisplays, syncMedals, openDeckChoice });
  `);
  const numbers = type => Array.from(document.querySelectorAll(
    '[data-' + type + '-medals],[data-draw-' + type + '-medals]'
  ), element => element.textContent);
  return { window, document, supabase, find, numbers };
}

const token = { user_id: 'me', competition_id: 'league', status: 'available', token_type: 'regular_medal' };
const superToken = { ...token, token_type: 'super_medal' };

test('Shop, hand and picker share spendable balances for the signed-in player and current league', async t => {
  const { window, numbers, find } = shop(t, [
    token, token, superToken, { ...token, status: 'redeemed' },
    { ...token, user_id: 'another' }, { ...superToken, competition_id: 'other' },
  ]);
  window.updateMedalDisplays();
  assert.deepEqual(numbers('regular'), ['–','–','–']);
  assert.ok(find('.draw-card-btn').disabled);
  await window.syncMedals();
  assert.deepEqual(numbers('regular'), ['2','2','2']);
  assert.deepEqual(numbers('super'), ['1','1','1']);
  assert.equal(find('.draw-card-btn').disabled, false);
  window.gameState.starterCardsStatus = { pending: true };
  window.updateMedalDisplays();
  assert.ok(find('.draw-card-btn').disabled);
  assert.match(find('#shopHint').textContent, /starter cards/);
});

test('Empty wallet still allows the deck overview and prevents spending', async t => {
  const { window, find, numbers } = shop(t);
  await window.syncMedals();
  assert.deepEqual(numbers('super'), ['0','0','0']);
  assert.ok(find('.draw-card-btn').disabled);
  assert.equal(find('.deck-action-btn').disabled, false);
  assert.ok(find('[data-deck-choice="regular"]').disabled);
  assert.ok(find('[data-deck-choice="premium"]').disabled);
});

test('Opening the picker spends nothing and Escape returns focus to Draw', async t => {
  const { window, document, find, supabase } = shop(t, [token]);
  await window.syncMedals();
  find('#cardsShopPanel').hidden = false;
  window.openDeckChoice();
  assert.equal(document.activeElement, find('#deckChoiceModal .back'));
  assert.equal(find('[data-deck-choice="regular"]').disabled, false);
  assert.equal(find('[data-deck-choice="premium"]').disabled, true);
  document.activeElement.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  assert.equal(document.activeElement, find('.draw-card-btn'));
  assert.equal(find('#deckChoiceModal').classList.contains('show'), false);
  assert.ok(!supabase.calls.some(call => call.table.includes('redeem')));
});

test('Both redemptions apply server-returned balances and a failed redemption keeps them intact', async t => {
  const { window, supabase, numbers } = shop(t, [token, superToken]);
  await window.syncMedals();
  supabase.rpc = async (name, args) => {
    assert.equal(args.target_competition_id, 'league');
    const premium = name === 'redeem_super_card_draw_token';
    if (!premium) assert.equal(name, 'redeem_card_draw_token');
    return { data: [{ regular_medals: 0, super_medals: premium ? 0 : 1 }] };
  };
  await window.runtime.redeemCardDraw('regular');
  assert.deepEqual(numbers('regular'), ['0','0','0']);
  assert.deepEqual(numbers('super'), ['1','1','1']);
  supabase.rpc = async () => ({ error: new Error('draw declined') });
  await assert.rejects(window.runtime.redeemCardDraw('premium'), /draw declined/);
  assert.deepEqual(numbers('super'), ['1','1','1']);
  supabase.rpc = async name => {
    assert.equal(name, 'redeem_super_card_draw_token');
    return { data: [{ regular_medals: 0, super_medals: 0 }] };
  };
  await window.runtime.redeemCardDraw('premium');
  assert.deepEqual(numbers('super'), ['0','0','0']);
});

test('All entry points include the cached shared theme and the installed app keeps the same identity', () => {
  for (const page of readdirSync(root).filter(path => path.endsWith('.html'))) {
    const source = read(page);
    assert.match(source, /href="manifest\.webmanifest"/, page);
    const styles = [...source.matchAll(/href="(assets\/css\/(?:matchday|card-shop)\.css\?v=[^"]+)"/g)];
    assert.equal(styles.length, page === 'power-cards.html' ? 2 : 1, page);
    for (const [, href] of styles) assert.ok(worker.includes("'./" + href + "'"), href);
  }
  const manifest = JSON.parse(read('manifest.webmanifest'));
  assert.equal(manifest.id, './');
  assert.equal(manifest.start_url, './index.html');
  assert.equal(manifest.scope, './');
  for (const { src } of manifest.icons.concat(manifest.shortcuts.flatMap(s => s.icons))) {
    assert.match(src, /^assets\/pwa\/blue-.*\.png\?v=/);
    assert.ok(worker.includes("'./" + src + "'"));
  }
});

test('Manifest fetch revalidates even with a precached copy and keeps the latest response offline', async () => {
  let cached = new Response('old'), online = true;
  const handlers = {};
  const origin = 'https://test.invalid';
  const ctx = {
    URL, Response, Request, self: { location: { origin }, addEventListener: (type, handler) => handlers[type] = handler },
    caches: { open: async () => ({ match: async () => cached.clone(), put: async (_, response) => { cached = response; } }) },
    fetch: async (_, opts) => {
      if (!online) throw new Error('offline');
      assert.equal(opts.cache, 'no-cache');
      return new Response('blue');
    },
  };
  vm.runInNewContext(worker, ctx);
  const request = new Request(origin + '/manifest.webmanifest');
  const get = () => new Promise(resolve => handlers.fetch({ request, respondWith: resolve })).then(response => response.text());
  assert.equal(await get(), 'blue');
  online = false;
  assert.equal(await get(), 'blue');
});
