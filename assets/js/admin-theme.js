import { supabase } from './supabase-client.js';

const toggles = {
  halloween_enabled: document.querySelector('[data-halloween-toggle]'),
  winter_enabled: document.querySelector('[data-winter-toggle]'),
};
const fields = Object.keys(toggles);
const status = document.querySelector('[data-theme-status]');
let saved;

function render(disabled) {
  for (const field of fields) {
    toggles[field].checked = saved?.[field] === true;
    toggles[field].disabled = disabled;
  }
}

async function load() {
  const {data,error} = await supabase.from('site_theme_settings').select(fields.join(',')).eq('id',true).single();
  if (error) throw error;
  saved = data;
  render(false);
}

if (status) {
  for (const [field,toggle] of Object.entries(toggles)) {
    toggle.addEventListener('change', async () => {
      const enabled = toggle.checked;
      const other = fields.find(key => key !== field);
      const changes = enabled ? {[field]:true, [other]:false} : {[field]:false};
      for (const input of Object.values(toggles)) input.disabled = true;
      status.textContent = 'Saving for everyone…';
      try {
        const {data,error} = await supabase.from('site_theme_settings')
          .update(changes).eq('id',true).select(fields.join(',')).single();
        if (error || data?.[field] !== enabled) throw error || new Error('Not saved');
        saved = data;
        window.dispatchEvent(new CustomEvent('pp-theme-changed',{detail:saved}));
        const theme = saved.winter_enabled ? 'Winter theme is active.' :
          saved.halloween_enabled ? 'Halloween theme is active.' : 'Standard theme is active.';
        status.textContent = theme + ' Open pages update within a minute.';
      } catch {
        status.textContent = 'Could not save. Check your global-admin session and try again.';
      } finally { render(false); }
    });
  }
  load().catch(() => { status.textContent = 'Could not load theme settings. Refresh to retry.'; });
}
