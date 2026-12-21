import { escapeHtml, getCompetitionIdFromUrl, leagueUrl } from './league-context.js';
import { getSessionUser, onSessionUserChange } from './session-user.js';

// A navigation-only layer. No router, score queries, redirects or card actions.
const predictions = ['prediction-hub.html','predictions.html','all-predictions.html'];
const starMan = ['star-man-hub.html','star-man.html','all-star-men.html'];
const gameplay = [...predictions,...starMan,'game-card.html'];
const allowed = new Set(['league.html',...gameplay,'power-cards.html','leaderboard.html','correct-scores.html','statistics.html','medals.html','live-curses.html','awards.html']);
const page = location.pathname.split('/').pop();
const competitionId = getCompetitionIdFromUrl();
// Native full-page navigation preserves history and existing page loading.
const icons = {
  predictions: 'M8 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h7M16 4h1a2 2 0 0 1 2 2v2M8 2h7v4H8zM7 10h6m-6 4h2m3 4 7.7-7.7a1 1 0 0 1 1.4 0l1 1a1 1 0 0 1 0 1.4L14.4 21l-3.4.6Z',
  hub: 'M3 10.5 10.8 4a1.9 1.9 0 0 1 2.4 0l7.8 6.5V19a2 2 0 0 1-2 2h-4v-6a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v6H5a2 2 0 0 1-2-2Z',
  cards: 'm5 17-1 .3-2-12L12 3l.3 1.5M10 6l12 2.5-3 13-12-2.6Z M14 10l-2.5 4 3.4.6-1.2 2.6 3.4-4.3-3.5-.7Z',
  star: 'm12 2 3 6.3 7 .9-5.1 4.9 1.3 7-6.2-3.4-6.2 3.4 1.3-7L2 9.2l7-.9Z',
  game: 'M3 5h18v14H3zM3 10h18M9 10v9m6-9v9M3 14.5h18',
  shop: 'M4 7h16l1 12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM8 10V6a4 4 0 0 1 8 0v4',
  everyone: 'M13 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 20v-1a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v1M16 4.4a4 4 0 0 1 0 7.2m2 2.6a5 5 0 0 1 4 4.8v1',
  chevron: 'm9 6 6 6-6 6',
  check: 'm5 12 5 5 9-10',
};
const icon = (name, className = 'pp-nav-icon') =>
  `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}"/></svg>`;

// Keep the same destination and category colours in the dock and page tabs.
const groups = {
  predictions: [
    { label: 'Predictions', page: 'predictions.html', tone: 'predictions' },
    { label: 'Star Man', page: 'star-man.html', tone: 'star' },
    { label: 'Game Card', page: 'game-card.html', tone: 'game' },
  ],
  cards: [
    { label: 'Cards', page: 'power-cards.html', tone: 'cards' },
    { label: 'Shop', page: 'power-cards.html', tone: 'shop', hash: '#shop' },
  ],
};
const [picks, star, game] = groups.predictions;
const flyoutGroups = {
  predictions: [
    { ...picks, audience: 'my' },
    { ...picks, audience: 'everyone', page: 'all-predictions.html' },
    { ...star, audience: 'my' },
    { ...star, audience: 'everyone', page: 'all-star-men.html' },
    game,
  ],
  cards: groups.cards,
};
let shell, top, openGroup=null, observer, scheduled=false;
const eligibleDocument=()=>document.body.matches('[data-require-auth="true"][data-require-league="true"]') || page==='awards.html'&&Boolean(document.querySelector('.awards-shell'));
const overlaySelector='dialog,[role="dialog"],[aria-modal="true"],[class*="modal"],.hub-choice-overlay,.league-menu-shade,.fullscreen-card-reveal,.premium-pack-reveal,.super-draw-reveal,.countdown-overlay,.cards-shuffle-display,.sign-out-dialog,.pp-page-loader';
let viewportHeight=window.visualViewport?.height||innerHeight;
const isShopView=()=>page==='power-cards.html'&&['#shop','#primarySideActions'].includes(location.hash);
function syncCardsView() {
  if(page!=='power-cards.html')return;
  const panel=document.getElementById('cardsShopPanel');
  if(!panel)return;
  const show=isShopView();
  panel.hidden=!show;
  document.body.classList.toggle('pp-cards-shop-view',show);
}
const audienceName = audience => audience === 'everyone' ? "Everyone's" : 'My';

function tabLink({ label, page: destination, tone, hash = '', audience }, current) {
  const name = audience ? `${audienceName(audience)} ${label}` : label;
  const href = leagueUrl(destination, competitionId) + hash;
  const state = hash ? 'location' : destination === page ? 'page' : 'true';
  return `<a href="${escapeHtml(href)}" data-nav-tone="${tone}"${current ? ` aria-current="${state}"` : ''}>${escapeHtml(name)}</a>`;
}

function renderTop() {
  if (!top) return;
  const isCards = page === 'power-cards.html';
  const items = isCards ? groups.cards : groups.predictions;
  const index = isCards ? Number(isShopView()) : starMan.includes(page) ? 1 : page === game.page ? 2 : 0;
  const primary = items.map((item, i) => tabLink(item, i === index)).join('');
  const paired = flyoutGroups.predictions.filter(item => item.audience && item.tone === items[index].tone);
  const secondary = paired.some(item => item.page === page)
    ? paired.map(item => tabLink(item, item.page === page)).join('') : '';
  top.innerHTML = `<nav class="pp-nav-primary" aria-label="${isCards ? 'Cards' : 'Predictions'}" style="--pp-nav-count:${items.length}">${primary}</nav>` +
    (secondary ? `<nav class="pp-nav-secondary" aria-label="${items[index].label} views">${secondary}</nav>` : '');
  syncCardsView();
}

function flyoutLink({ label, page: destination, tone, hash = '', audience }) {
  const current = destination === page && Boolean(hash) === isShopView();
  const everyone = audience === 'everyone';
  const href = leagueUrl(destination, competitionId) + hash;
  return `<a class="pp-nav-tile" href="${escapeHtml(href)}" data-nav-tone="${tone}"
      ${audience ? `data-nav-audience="${audience}"` : ''} ${current ? 'aria-current="location"' : ''}>
    ${icon(everyone ? 'everyone' : tone)}
    <span class="pp-nav-label">${audience ? `<small>${audienceName(audience)}</small> ` : ''}${escapeHtml(label)}</span>
    ${current ? icon('check', 'pp-nav-check') : icon('chevron', 'pp-nav-chevron')}
  </a>`;
}

function closeGroup(restore = false) {
  if (!shell || !openGroup) return;
  const previous = openGroup;
  openGroup = null;
  const flyout = shell.querySelector('.pp-nav-flyout');
  flyout.inert = true;
  flyout.hidden = true;
  delete flyout.dataset.navOpen;
  shell.classList.remove('is-expanded');
  const button = shell.querySelector(`[data-nav-group="${previous}"]`);
  button.setAttribute('aria-expanded', 'false');
  if (restore) button.focus({ preventScroll: true });
}

function toggleGroup(group) {
  if (openGroup === group) return closeGroup(true);
  openGroup = group;
  const flyout = shell.querySelector('.pp-nav-flyout');
  flyout.dataset.navOpen = group;
  flyout.innerHTML = flyoutGroups[group].map(flyoutLink).join('');
  flyout.setAttribute('aria-label', group === 'cards' ? 'Cards' : 'Predictions');
  shell.querySelectorAll('[data-nav-group]').forEach(button => {
    button.setAttribute('aria-expanded', String(button.dataset.navGroup === group));
  });
  shell.classList.add('is-expanded');
  flyout.inert = false;
  flyout.hidden = false;
  flyout.scrollTop = 0;
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches && flyout.animate) {
    flyout.getAnimations?.().forEach(animation => animation.cancel());
    flyout.animate([
      { opacity: 0, transform: 'translateY(10px) scale(.965)' },
      { opacity: 1, transform: 'none' },
    ], { duration: 185, easing: 'cubic-bezier(.2,.85,.25,1)' });
  }
  flyout.querySelector('a').focus({ preventScroll: true });
}
function syncVisibility() {
  scheduled=false;
  if(!shell)return;
  if(!shell.isConnected){destroy();return;}
  const field=document.activeElement?.matches('input:not([type=checkbox]):not([type=radio]),textarea,[contenteditable="true"]');
  const height=window.visualViewport?.height||innerHeight;
  if(!field)viewportHeight=height;
  const keyboard=field&&viewportHeight-height>100&&(window.visualViewport?.scale||1)===1;
  const overlay=document.body.matches('.league-menu-open,.choice-panel-open,.card-preview-open')||[...document.querySelectorAll(overlaySelector)].some(el=>{
    if(el.closest('[data-premium-nav]')||el.hidden)return false;
    const style=getComputedStyle(el);
    // A just-opened modal can be at opacity 0 on its first animation frame.
    const opening=el.classList.contains('show')||el.getAttribute('aria-hidden')==='false'||el.open;
    return style.display!=='none'&&style.visibility!=='hidden'&&(opening||Number(style.opacity)!==0)&&el.getClientRects().length>0;
  });
  const hidden=Boolean(keyboard||overlay);
  shell.classList.toggle('pp-nav-obscured',hidden);shell.inert=hidden;
  if(hidden)closeGroup();
}
function scheduleVisibility(){if(!scheduled){scheduled=true;requestAnimationFrame(syncVisibility);}}
function destroy() {
  closeGroup();
  shell?.remove();top?.remove();shell=null;top=null;
  document.documentElement.classList.remove('pp-nav-enabled');
  observer?.disconnect();
}
function mount() {
  if(shell||!eligibleDocument())return;
  const category=gameplay.includes(page)?'predictions':page==='power-cards.html'?'cards':'hub';
  document.documentElement.style.setProperty('--pp-nav-original-bottom',getComputedStyle(document.body).paddingBottom);
  document.documentElement.classList.add('pp-nav-enabled');
  shell=document.createElement('div');shell.className='pp-nav-shell';shell.dataset.premiumNav='';
  shell.innerHTML=`<div class="pp-nav-shade" aria-hidden="true"></div>
    <nav class="pp-nav-flyout" id="pp-nav-flyout" hidden></nav><nav class="pp-nav-dock" data-current-section="${category}" aria-label="Private league navigation">
    <button type="button" data-nav-group="predictions" data-nav-tone="predictions" aria-expanded="false" aria-controls="pp-nav-flyout" class="${category==='predictions'?'is-active':''}"${category==='predictions'?' aria-current="true"':''}>${icon('predictions')}<span>Predictions</span></button>
    <a class="pp-nav-home ${category==='hub'?'is-active':''}" data-nav-tone="hub" href="${escapeHtml(leagueUrl('league.html',competitionId))}"${category === 'hub' ? ` aria-current="${page === 'league.html' ? 'page' : 'true'}"` : ''}>${icon('hub')}<span>League Hub</span></a>
    <button type="button" data-nav-group="cards" data-nav-tone="cards" aria-expanded="false" aria-controls="pp-nav-flyout" class="${category==='cards'?'is-active':''}"${category==='cards'?' aria-current="true"':''}>${icon('cards')}<span>Cards</span></button></nav>`;
  document.body.append(shell);
  shell.addEventListener('click', event => {
    const button = event.target.closest('[data-nav-group]');
    if (button) toggleGroup(button.dataset.navGroup);
    else if (event.target.matches('.pp-nav-shade')) closeGroup(true);
    else if (event.target.closest('a')) closeGroup();
  });
  if(gameplay.includes(page)||page==='power-cards.html') {
    const header=document.querySelector('body > header, .awards-header, body > h1');
    if(header){top=document.createElement('div');top.className='pp-nav-top';top.dataset.premiumNav='';header.after(top);renderTop();}
  }
  observer=new MutationObserver(records=>{
    if(records.some(r=>r.target===document.body||r.target.matches?.(overlaySelector)||r.type==='childList'&&[...r.addedNodes].some(n=>n.nodeType===1&&(n.matches(overlaySelector)||n.querySelector(overlaySelector)))))scheduleVisibility();
  });
  observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['class','style','hidden','open','aria-hidden']});
  scheduleVisibility();
}
if(allowed.has(page)&&competitionId&&eligibleDocument()) {
  // Reuse the shared local session read. Membership/RLS remain owned by existing guards.
  getSessionUser().then(user=>{if(user)mount();}).catch(()=>{});
  onSessionUserChange((user,event)=>{if(!user&&event==='SIGNED_OUT')destroy();});
  window.addEventListener('pagehide',()=>closeGroup());
  window.addEventListener('pageshow',()=>{renderTop();scheduleVisibility();});
  window.addEventListener('hashchange',()=>{renderTop();closeGroup();});
  document.addEventListener('keydown',event=>{if(openGroup&&event.key==='Escape'){event.preventDefault();closeGroup(true);}});
  document.addEventListener('pointerdown',event=>{if(openGroup&&!shell?.contains(event.target))closeGroup();});
  document.addEventListener('focusin',event=>{if(openGroup&&!shell?.contains(event.target))closeGroup();scheduleVisibility();});
  document.addEventListener('focusout',scheduleVisibility);
  for(const event of ['transitionend','animationend'])document.addEventListener(event,e=>{if(e.target.matches?.(overlaySelector))scheduleVisibility();});
  window.visualViewport?.addEventListener('resize',scheduleVisibility,{passive:true});
  window.addEventListener('resize',scheduleVisibility,{passive:true});
}
