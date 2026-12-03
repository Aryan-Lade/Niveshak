// Shared application state and the action registry. Views import from here
// so they never need to import main.js (no import cycles).

import { store } from './util.js';

export const DEFAULT_SETTINGS = {
  name: 'Aryan',
  theme: 'dark',        // 'dark' | 'light' | 'system'
  refreshSec: 20,       // 0 turns auto-refresh off
  startPage: 'home',
};

export const app = {
  settings: { ...DEFAULT_SETTINGS, ...store.load('settings', {}) },
  user: null,           // authenticated user profile when signed in
  authProviders: null,  // { google_enabled, gmail_smtp_enabled, sms_enabled, dev_mode }
  snapshot: null,       // latest /snapshot payload
  error: null,          // message when the last refresh failed
  at: null,             // 'HH:MM' while replaying, null when live
  lessons: null,        // /lessons payload, loaded on demand
  engine: null,         // { health, risk } from the backend, for the sidebar and Settings
  route: { name: 'home', arg: null, query: {} },
};

/** data-action handlers, called as handler(element, event). */
export const actions = {};
export const on = (name, handler) => { actions[name] = handler; };

/** Hooks main.js fills in so views can ask for app-level behaviour. */
export const hooks = {
  refresh: async () => {},
  rerender: () => {},
  openStock: () => {},
  renderSide: () => {},
  renderTop: () => {},
  applyTheme: () => {},
  reschedule: () => {},
};

export function saveSettings(patch) {
  Object.assign(app.settings, patch);
  store.save('settings', app.settings);
}

export function setAuthSession(user, token = undefined) {
  app.user = user || null;
  try {
    if (token) localStorage.setItem('niveshak.token', token);
    else if (user === null) localStorage.removeItem('niveshak.token');
  } catch (error) { /* storage unavailable */ }
  if (user && user.name) saveSettings({ name: user.name });
}

export const go = (path) => { window.location.hash = '#/' + path; };
