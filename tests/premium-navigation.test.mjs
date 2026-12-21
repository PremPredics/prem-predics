import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { testDependency } from './support/dependencies.mjs';

const { JSDOM } = testDependency('jsdom');
const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root), 'utf8');
const source = read('assets/js/premium-navigation.js').replace(/^import .*;$/gm, '');
const query = '?competition_id=league%2B1';

async function fixture(t, page, hash = '', user = { id: 'preview' }) {
  const { window } = new JSDOM(read(page), {
    url: 'https://test.invalid/' + page + query + hash,
    runScripts: 'outside-only',
    pretendToBeVisual: true,
  });
  let onSession;
  t.after(() => {
    onSession?.(null, 'SIGNED_OUT');
    window.close();
  });
  Object.assign(window, {
    getCompetitionIdFromUrl: () => new URLSearchParams(window.location.search).get('competition_id'),
    leagueUrl: (file, id) => file + '?competition_id=' + encodeURIComponent(id),
    escapeHtml: text => text.replaceAll("'", '&#39;'),
    getSessionUser: async () => user,
    onSessionUserChange: callback => { onSession = callback; },
    matchMedia: () => ({ matches: true }),
  });
  window.eval(source);
  await new Promise(resolve => setImmediate(resolve));
  const doc = window.document;
  const find = selector => doc.querySelector(selector);
  const links = selector => [...doc.querySelectorAll(selector + ' a')].map(a => a.getAttribute('href'));
  return { window, doc, find, links };
}

test('the two direct-view rows and Game Card keep the competition and keyboard focus', async t => {
  const { window, doc, find, links } = await fixture(t, 'all-predictions.html');
  const button = find('[data-nav-group=predictions]');
  const panel = find('#pp-nav-flyout');
  button.click();
  assert.equal(button.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(links('#pp-nav-flyout'), [
    'predictions.html', 'all-predictions.html', 'star-man.html', 'all-star-men.html', 'game-card.html',
  ].map(dest => dest + query));
  assert.deepEqual(links('.pp-nav-secondary'), links('#pp-nav-flyout').slice(0, 2));
  assert.equal(find('#pp-nav-flyout [aria-current]').getAttribute('href'), 'all-predictions.html' + query);
  assert.equal(doc.activeElement, panel.querySelector('a'));
  doc.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape' }));
  assert.equal(panel.hidden, true);
  assert.equal(doc.activeElement, button);
  assert.equal(button.getAttribute('aria-expanded'), 'false');
});

test('switching groups and tapping the shade dismisses without following an underlying link', async t => {
  const { find, links, doc, window } = await fixture(t, 'league.html');
  const predictions = find('[data-nav-group=predictions]');
  const cards = find('[data-nav-group=cards]');
  predictions.click();
  cards.click();
  assert.equal(predictions.getAttribute('aria-expanded'), 'false');
  assert.equal(cards.getAttribute('aria-expanded'), 'true');
  assert.deepEqual(links('#pp-nav-flyout'), ['power-cards.html' + query, 'power-cards.html' + query + '#shop']);
  find('.pp-nav-shade').click();
  assert.equal(find('#pp-nav-flyout').hidden, true);
  assert.equal(doc.activeElement, cards);
  assert.equal(window.location.pathname, '/league.html');
});

test('Cards and Shop reflect the current hash in both menus, including Back', async t => {
  const { find, window } = await fixture(t, 'power-cards.html', '#shop');
  assert.equal(find('#cardsShopPanel').hidden, false);
  assert.equal(find('.pp-nav-primary [aria-current]').hash, '#shop');
  find('[data-nav-group=cards]').click();
  assert.equal(find('#pp-nav-flyout [aria-current]').hash, '#shop');
  window.history.replaceState(null, '', 'power-cards.html' + query);
  window.dispatchEvent(new window.HashChangeEvent('hashchange'));
  assert.equal(find('#pp-nav-flyout').hidden, true);
  assert.equal(find('#cardsShopPanel').hidden, true);
  assert.equal(find('.pp-nav-primary [aria-current]').hash, '');
});

test('league navigation is absent for signed-out users', async t => {
  const { find } = await fixture(t, 'league.html', '', null);
  assert.equal(find('[data-premium-nav]'), null);
});

test('all league destinations are packaged and reference the same cached navigation release', () => {
  const packaging = read('scripts/prepare-capacitor-web.js');
  const cache = read('service-worker.js');
  const refs = html => [...html.matchAll(/assets\/(?:css|js)\/premium-navigation\.(?:css|js)\?v=[\w-]+/g)].map(m => m[0]);
  const expected = refs(read('league.html'));
  assert.equal(expected.length, 2);
  for (const path of expected) assert.ok(cache.includes(path), path);
  for (const path of readdirSync(root).filter(file => file.endsWith('.html'))) {
    const html = read(path);
    if (html.includes('data-require-league="true"') || path === 'awards.html') {
      assert.deepEqual(refs(html), expected, path);
      assert.ok(packaging.includes(`'${path}'`), `missing Android page ${path}`);
      assert.ok(cache.includes(`'./${path}'`), `missing PWA page ${path}`);
    }
  }
});
