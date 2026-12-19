(() => {
  const toggle = document.querySelector('.league-menu-toggle');
  const menu = document.querySelector('#league-navigation');
  const header = document.querySelector('.league-menu-header');
  const shade = document.querySelector('.league-menu-shade');
  if (!toggle || !menu || !header || !shade) return;
  const switcher = menu.querySelector('.league-switcher');
  const summary = switcher.querySelector('summary');
  const status = switcher.querySelector('[role="status"]');
  const retry = switcher.querySelector('.league-switcher-retry');
  const list = switcher.querySelector('ul');
  const row = switcher.querySelector('template');
  let opened = false;
  let requestId = 0;
  let unsubscribe;

  function resetLeagues() {
    requestId++;
    unsubscribe?.();
    unsubscribe = null;
    list.replaceChildren();
    retry.hidden = true;
    status.textContent = 'Loading leagues…';
  }

  async function loadLeagues() {
    resetLeagues();
    const id = requestId;
    const current = () => id === requestId && switcher.open && opened;
    try {
      // Keep the rest of Quick Links usable even if the data client cannot load.
      const [{ supabase }, { getSessionUser, onSessionUserChange }, { readData }, context] = await Promise.all([
        import('./supabase-client.js'),
        import('./session-user.js'),
        import('./async-read.js'),
        import('./league-context.js'),
      ]);
      if (!current()) return;
      const user = await getSessionUser();
      if (!current()) return;
      if (!user) {
        status.textContent = 'Sign in to see your leagues.';
        return;
      }
      unsubscribe = onSessionUserChange(next => {
        if (current() && next?.id !== user.id) setOpen(false, true);
      });

      // Filter the outer membership only. The nested count includes every member.
      const memberships = await readData(() => supabase.from('competition_members')
        .select('competitions(id, name, competition_members(count))')
        .eq('user_id', user.id)
        .order('joined_at', { ascending: false }));
      if (!current()) return;
      const activeId = context.getCompetitionIdFromUrl();
      const links = document.createDocumentFragment();
      for (const membership of memberships) {
        const league = context.normaliseNested(membership.competitions);
        if (!league?.id) continue;
        const count = context.normaliseNested(league.competition_members)?.count;
        const item = row.content.firstElementChild.cloneNode(true);
        const link = item.querySelector('a');
        link.href = context.leagueUrl('league.html', league.id);
        if (league.id === activeId) link.setAttribute('aria-current', 'page');
        link.querySelector('.league-switcher-name').textContent = league.name;
        const known = Number.isInteger(count);
        link.querySelector('.league-switcher-count span').textContent = known ? count : '–';
        const members = known ? `${count} ${count === 1 ? 'member' : 'members'}` : 'member count unavailable';
        link.setAttribute('aria-label', `${league.name}, ${members}`);
        links.append(item);
      }
      status.textContent = links.childElementCount ? '' : 'You haven’t joined any leagues yet.';
      list.replaceChildren(links);
    } catch {
      if (!current()) return;
      status.textContent = 'Couldn’t load your leagues.';
      retry.hidden = false;
    }
  }

  switcher.addEventListener('toggle', () => {
    if (switcher.open && opened) void loadLeagues();
    else resetLeagues();
  });
  retry.addEventListener('click', () => {
    summary.focus({ preventScroll: true });
    void loadLeagues();
  });

  function position() {
    document.documentElement.style.setProperty('--league-menu-top', `${Math.max(0, header.getBoundingClientRect().bottom)}px`);
  }
  function setOpen(value, restoreFocus = false) {
    opened = value;
    position();
    toggle.setAttribute('aria-expanded', String(value));
    toggle.setAttribute('aria-label', value ? 'Close navigation menu' : 'Open navigation menu');
    menu.inert = !value;
    document.body.classList.toggle('league-menu-open', value);
    if (value) {
      menu.scrollTop = 0;
      menu.querySelector('a,button')?.focus({ preventScroll:true });
    } else {
      switcher.open = false;
      if (restoreFocus) toggle.focus();
    }
  }
  toggle.addEventListener('click', () => setOpen(!opened));
  shade.addEventListener('click', () => setOpen(false, true));
  // Capture before the existing logout handler opens its confirmation dialog.
  menu.addEventListener('click', event => {
    if (event.target.closest('a,[data-sign-out]')) setOpen(false, true);
  }, true);
  document.addEventListener('keydown', event => {
    if (opened && event.key === 'Escape') {
      event.preventDefault();
      if (switcher.open) {
        switcher.open = false;
        summary.focus();
        return;
      }
      setOpen(false, true);
    }
  });
  document.addEventListener('pointerdown', event => {
    if (opened && !menu.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
  });
  document.addEventListener('focusin', event => {
    if (opened && !menu.contains(event.target) && !toggle.contains(event.target)) setOpen(false);
  });
  new ResizeObserver(position).observe(header);
  window.addEventListener('pagehide', () => setOpen(false));
  window.addEventListener('resize', position, { passive:true });
  position();
})();
