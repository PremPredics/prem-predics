import { createPremPredicsClient } from './supabase-factory.js';
export { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './supabase-factory.js';

// A reset email may be opened in a different browser from the one requesting it.
export const supabase = createPremPredicsClient({ flowType: 'implicit' });

window.premPredicsSupabase = supabase;
// Auth listeners must not call Supabase while its internal auth lock is held.
supabase.auth.onAuthStateChange((event, session) => {
  setTimeout(() => window.dispatchEvent(new CustomEvent('pp-auth-state', {detail:{event,userId:session?.user?.id || null}})),0);
});

import('./ui-polish.js').catch((error) => {
  console.warn('Prem Predics UI polish failed to load:', error);
});

import('./wider-polish.js').catch((error) => {
  console.warn('Prem Predics wider polish failed to load:', error);
});

import('./desktop-polish.js').catch((error) => {
  console.warn('Prem Predics desktop polish failed to load:', error);
});

import('./desktop-summary-polish.js').catch((error) => {
  console.warn('Prem Predics desktop summary polish failed to load:', error);
});

import('./desktop-prediction-final-polish.js').catch((error) => {
  console.warn('Prem Predics final desktop prediction polish failed to load:', error);
});
