// Public cosmetic setting: deliberately independent of auth and page loading.
(() => {
  const cacheKey = 'pp-seasonal-theme-v2';
  const root = document.documentElement;
  const themeColor = document.querySelector('meta[name="theme-color"]');
  const standardColor = themeColor?.content;
  const logos = document.querySelectorAll('img[src="logo-left.png"]');
  const offlinePage = Boolean(document.querySelector('.offline-card'));
  const endpoint = 'https://bduiyeddwlgxzpzbelqf.supabase.co/rest/v1/site_theme_settings?id=eq.true&select=halloween_enabled,winter_enabled';
  const apiKey = 'sb_publishable_-h1kA0MhtiH4_RuZBxKGbg_thh6RRG-';
  let active = false, busy = false, scheduled = false, lastRead = 0, revision = 0;
  let winterSky, winterScene;
  const starPage = /(?:^|\/)(?:star-man|star-man-hub|all-star-men)(?:\.html)?$/.test(location.pathname);
  const seed = Math.floor(Math.random() * 10000);
  const segments = 'main > section, main > .panel, .league-panel, .play-card, .quick-league-card, .award-card, .champions-section, .player-box, .curse-target, .account-panel, .league-card';
  const pumpkin = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M24 14q-2-8 4-10" fill="none" stroke="#b6b45c" stroke-width="4" stroke-linecap="round"/><path d="M25 12q10-6 15-1-8 5-15 1" fill="#8e9948"/><ellipse cx="15" cy="28" rx="12" ry="15" fill="#d85b18"/><ellipse cx="33" cy="28" rx="12" ry="15" fill="#e57020"/><ellipse cx="24" cy="28" rx="13" ry="16" fill="#ff9b32"/><path d="m14 26 5-6 3 7m4 0 3-7 5 6M15 32q9 10 18 0l-6 3-3-3-3 3Z" fill="#47213a"/><path d="M24 15q-6 12-2 24" fill="none" stroke="#ffca65" stroke-width="2" opacity=".5"/></svg>';
  function decorate() {
    scheduled = false;
    if (!active) return;
    const candidates = [...document.querySelectorAll(segments)];
    candidates.forEach((el, index) => {
      if (el.closest('dialog,[hidden]') || el.querySelector(':scope > .pp-pumpkin')) return;
      // Scatter accents between panels, not on every item or inside compact cards.
      if (index !== 0 && (index + seed) % 3 !== 0) return;
      const badge = document.createElement('span');
      badge.className = 'pp-pumpkin';
      badge.setAttribute('aria-hidden', 'true');
      badge.innerHTML = pumpkin;
      el.classList.add('pp-autumn-panel');
      el.append(badge);
    });
  }
  const observer = new MutationObserver(records => {
    if (!active || scheduled || !records.some(r => [...r.addedNodes].some(n => n.nodeType === 1 && !n.classList.contains('pp-pumpkin')))) return;
    scheduled = true;
    requestAnimationFrame(decorate);
  });
  function fitWinterScene() {
    if (!winterScene || offlinePage || !window.matchMedia('(max-width: 650px)').matches) {
      winterScene?.style.removeProperty('--winter-scene-fit');
      return;
    }
    const naturalHeight = winterScene.clientWidth * 286 / 1280;
    const dock = document.querySelector('.pp-nav-shell:not(.pp-nav-obscured)');
    const viewportHeight = Math.min(window.innerHeight, window.visualViewport?.height ?? window.innerHeight);
    const visibleBottom = Math.min(viewportHeight, dock?.getBoundingClientRect().top ?? viewportHeight);
    const available = Math.floor(visibleBottom - winterScene.getBoundingClientRect().top - window.scrollY - 3);
    // Fit a near miss. On longer pages keep the full scene at the bottom of the content.
    const fit = available < naturalHeight && available >= naturalHeight * .63 ? `${available}px` : '';
    if (winterScene.style.getPropertyValue('--winter-scene-fit') !== fit) {
      winterScene.style.setProperty('--winter-scene-fit', fit);
    }
  }
  const sceneObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => requestAnimationFrame(fitWinterScene)) : null;
  function applyWinter(enabled) {
    root.classList.toggle('pp-winter', enabled);
    root.classList.toggle('pp-winter-star-page', enabled && starPage);
    if (themeColor) themeColor.content = enabled ? '#0096ff' : standardColor;
    for (const logo of logos) {
      const source = enabled ? 'assets/winter/winter-crest.webp' : 'logo-left.png';
      if (logo.getAttribute('src') !== source) logo.src = source;
    }
    if (enabled && !winterSky) {
      winterSky = document.createElement('div');
      winterSky.className = 'pp-winter-sky';
      winterSky.setAttribute('aria-hidden', 'true');
      for (const flake of ['❄', '·', '❅', '·', '❄', '❆', '·', '❅']) {
        const particle = document.createElement('span');
        particle.textContent = flake;
        winterSky.append(particle);
      }

      winterScene = document.createElement('div');
      winterScene.className = 'pp-winter-scene';
      winterScene.setAttribute('aria-hidden', 'true');
      document.body.append(winterSky);
      const footer = document.querySelector('body > footer, .awards-footer');
      if (footer) footer.before(winterScene);
      else document.body.append(winterScene);
      sceneObserver?.observe(document.body);
      window.addEventListener('resize', fitWinterScene);
      window.visualViewport?.addEventListener('resize', fitWinterScene);
      requestAnimationFrame(fitWinterScene);
    } else if (!enabled && winterSky) {
      sceneObserver?.disconnect();
      window.removeEventListener('resize', fitWinterScene);
      window.visualViewport?.removeEventListener('resize', fitWinterScene);
      winterSky.remove();
      winterScene.remove();
      winterSky = winterScene = null;
    }
  }
  function apply(settings) {
    const winter = settings?.winter_enabled === true;
    active = !winter && settings?.halloween_enabled === true;
    root.classList.toggle('pp-halloween', active);
    if (active) {
      decorate();
      observer.observe(document.body, {childList:true, subtree:true});
    } else {
      observer.disconnect();
      document.querySelectorAll('.pp-pumpkin').forEach(el => el.remove());
      document.querySelectorAll('.pp-autumn-panel').forEach(el => el.classList.remove('pp-autumn-panel'));
    }
    applyWinter(winter);
  }
  function save(settings) {
    apply(settings);
    try { localStorage.setItem(cacheKey, JSON.stringify({settings, at:Date.now()})); } catch {}
  }
  async function refresh() {
    if (busy || document.hidden || Date.now() - lastRead < 15000) return;
    busy = true; lastRead = Date.now();
    const requestRevision = revision;
    try {
      const response = await fetch(endpoint, {headers:{apikey:apiKey}, cache:'no-store', signal:AbortSignal.timeout(5000)});
      if (!response.ok) return;
      const rows = await response.json();
      if (requestRevision === revision) save(rows[0]);
    } catch { /* A cosmetic lookup must never block the page. */ }
    finally { busy = false; }
  }
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey));
    if (cached && Date.now() - cached.at < 300000) apply(cached.settings);
  } catch {}
  window.addEventListener('pp-theme-changed', event => {
    revision++;
    save(event.detail);
  });
  window.addEventListener('storage', event => {
    if (event.key === cacheKey) {
      try {
        revision++;
        apply(JSON.parse(event.newValue)?.settings);
      } catch {}
    }
  });
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('online', refresh);
  setInterval(refresh, 60000);
  setTimeout(refresh, 0);
})();
