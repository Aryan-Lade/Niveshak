// Login & Register view: free lifetime Google OAuth 2.0 + Gmail / Mobile OTP.

import { $, html, raw, setHTML, toast } from '../util.js';
import { app, on, hooks, go, setAuthSession } from '../state.js';
import { api } from '../api.js';

const view = {
  mode: 'login',       // 'login' | 'register'
  channel: 'email',    // 'email' | 'mobile'
  step: 'request',     // 'request' | 'verify'
  identifier: '',
  name: '',
  devOtp: null,
  challengeToken: null,
  info: '',
  error: '',
  busy: false,
  googleQuick: false,
  googleEmail: '',
  googleName: '',
};

const OAUTH_ERRORS = {
  google_not_configured: 'Google Sign-In needs GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env (free in Google Cloud Console).',
  invalid_oauth_state: 'Google login expired or state mismatch. Please try again.',
  google_login_failed: 'Google Sign-In could not be completed. Please try again or use Gmail OTP.',
};

const GOOGLE_G = raw(
  '<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">' +
  '<path fill="#EA4335" d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.9-5.4 3.9-3.3 0-6-2.7-6-6s2.7-6 6-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12Z"/>' +
  '<path fill="#34A853" d="M3.7 7.6l3.2 2.3C7.8 7.6 9.7 6 12 6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 8.3 2.5 5.1 4.6 3.7 7.6Z"/>' +
  '<path fill="#FBBC05" d="M12 21.5c2.6 0 4.8-.9 6.4-2.4l-3-2.5c-.8.6-1.9 1-3.4 1-2.6 0-4.8-1.7-5.6-4.1l-3.2 2.5c1.5 3.2 4.8 5.5 8.8 5.5Z"/>' +
  '<path fill="#4285F4" d="M21.1 12.2c0-.7-.1-1.3-.2-2H12v3.9h5.4c-.3 1.4-1.1 2.4-2.1 3l3 2.5c1.8-1.6 2.8-4.1 2.8-7.4Z"/>' +
  '</svg>'
);

function googleQuickBox(isReg) {
  if (!view.googleQuick) return '';
  const callback = `${window.location.origin}/api/v1/auth/google/callback`;
  return html`
    <form id="google-quick-form" class="google-quick form" novalidate>
      <p class="google-quick-title">${isReg ? 'Quick Google Registration' : 'Quick Google Sign-In'}</p>
      <label class="field">
        <span>Google email (Gmail)</span>
        <input name="email" type="email" value="${view.googleEmail}" placeholder="you@gmail.com" autocomplete="email" required>
      </label>
      <label class="field">
        <span>Display name (optional)</span>
        <input name="name" type="text" maxlength="50" value="${view.googleName}" placeholder="Aryan Lade" autocomplete="name">
      </label>
      <div class="form-actions form-actions-start">
        <button class="btn" type="submit" ${view.busy ? 'disabled' : ''}>${view.busy ? 'Signing in…' : 'Continue with Google'}</button>
        <button class="btn btn-quiet" type="button" data-action="google-quick-close">Cancel</button>
      </div>
      <details class="auth-setup-details">
        <summary>Optional: connect Google Cloud OAuth redirect</summary>
        <p class="sub">Add redirect URI <code>${callback}</code> and set <code>GOOGLE_CLIENT_ID</code> + <code>GOOGLE_CLIENT_SECRET</code> in environment variables for full Google consent screen.</p>
      </details>
    </form>`;
}

export function render(root, route) {
  if (route.arg === 'register') view.mode = 'register';
  else if (route.arg === 'login') view.mode = 'login';

  if (route.query && route.query.auth_error && !view.error) {
    view.error = OAUTH_ERRORS[route.query.auth_error] || 'Sign-in could not be completed. Please try again.';
  }

  if (!app.authProviders) {
    api.authProviders()
      .then((p) => { app.authProviders = p; if (app.route.name === 'auth') render(root, app.route); })
      .catch(() => {});
  }

  if (app.user) {
    setHTML(root, html`
      <div class="auth-wrap">
        <section class="card auth-card">
          <h1>You are signed in</h1>
          <p class="lede">Signed in as <strong>${app.user.name}</strong> (${app.user.email || app.user.mobile}).</p>
          <div class="form-actions form-actions-start">
            <a class="btn" href="#/home">Go to terminal</a>
            <button class="btn btn-quiet" data-action="logout">Sign out</button>
          </div>
        </section>
      </div>`);
    return;
  }

  const isReg = view.mode === 'register';
  const isEmail = view.channel === 'email';

  setHTML(root, html`
    <div class="auth-wrap">
      <section class="card auth-card" aria-labelledby="auth-title">
        <div class="auth-top">
          <div>
            <h1 id="auth-title">${isReg ? 'Create your free account' : 'Sign in to Niveshak'}</h1>
            <p class="sub">${isReg ? 'Register with Google or a 6-digit OTP on Gmail or mobile.' : 'Continue with Google or verify via Gmail / mobile OTP.'}</p>
          </div>
          <div class="segmented" role="group" aria-label="Account mode">
            <button type="button" class="seg-btn${!isReg ? ' is-active' : ''}" data-action="auth-mode" data-mode="login">Login</button>
            <button type="button" class="seg-btn${isReg ? ' is-active' : ''}" data-action="auth-mode" data-mode="register">Register</button>
          </div>
        </div>

        <button type="button" class="google-btn" data-action="google-auth">
          ${GOOGLE_G}
          <span>${isReg ? 'Register with Google account' : 'Login with Google account'}</span>
        </button>
        ${googleQuickBox(isReg)}

        <div class="auth-divider"><span>or use 6-digit OTP</span></div>

        <div class="segmented auth-channels" role="group" aria-label="OTP method">
          <button type="button" class="seg-btn${isEmail ? ' is-active' : ''}" data-action="auth-channel" data-channel="email">Gmail / Email OTP</button>
          <button type="button" class="seg-btn${!isEmail ? ' is-active' : ''}" data-action="auth-channel" data-channel="mobile">Mobile OTP</button>
        </div>

        ${view.step === 'request'
          ? html`
            <form id="otp-req-form" class="form" novalidate>
              ${isReg
                ? html`<label class="field"><span>Full name</span><input name="name" type="text" maxlength="50" value="${view.name}" placeholder="Aryan Lade" autocomplete="name" required></label>`
                : ''}
              <label class="field">
                <span>${isEmail ? 'Gmail or email address' : 'Mobile number'}</span>
                <input
                  name="identifier"
                  type="${isEmail ? 'email' : 'tel'}"
                  value="${view.identifier}"
                  placeholder="${isEmail ? 'you@gmail.com' : '9876543210 or +919876543210'}"
                  autocomplete="${isEmail ? 'email' : 'tel'}"
                  required
                >
              </label>
              ${view.error ? html`<p class="form-error" role="alert">${view.error}</p>` : ''}
              <button class="btn auth-submit" type="submit" ${view.busy ? 'disabled' : ''}>
                ${view.busy ? 'Sending OTP…' : isReg ? 'Send registration OTP' : 'Send login OTP'}
              </button>
            </form>`
          : html`
            <form id="otp-verify-form" class="form" novalidate>
              ${view.info ? html`<div class="otp-banner"><div class="otp-fill-row"><span>${view.info}${view.devOtp ? html` <strong>${view.devOtp}</strong>` : ''}</span>${view.devOtp ? html`<button type="button" class="chip" data-action="otp-fill">Fill OTP</button>` : ''}</div></div>` : ''}
              <label class="field">
                <span>6-digit OTP sent to ${view.identifier}</span>
                <input id="otp-code-input" name="code" type="text" inputmode="numeric" maxlength="6" pattern="[0-9]{6}" placeholder="123456" autocomplete="one-time-code" required>
              </label>
              ${view.error ? html`<p class="form-error" role="alert">${view.error}</p>` : ''}
              <button class="btn auth-submit" type="submit" ${view.busy ? 'disabled' : ''}>
                ${view.busy ? 'Verifying…' : isReg ? 'Verify & create account' : 'Verify & sign in'}
              </button>
              <div class="auth-links">
                <button type="button" class="link-btn" data-action="otp-back">Change ${isEmail ? 'email' : 'mobile'}</button>
                <button type="button" class="link-btn" data-action="otp-resend">Resend OTP</button>
              </div>
            </form>`}

        <p class="auth-note">100% free forever. Google Sign-In and Gmail SMTP OTP require zero paid plans.</p>
      </section>
    </div>`);

  const reqForm = $('#otp-req-form', root);
  if (reqForm) {
    reqForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(reqForm);
      view.identifier = String(data.get('identifier') || '').trim();
      if (isReg) view.name = String(data.get('name') || '').trim();
      view.error = '';
      if (!view.identifier) {
        view.error = isEmail ? 'Enter your Gmail or email address.' : 'Enter your 10-digit mobile number.';
        render(root, route);
        return;
      }
      await sendOtp(root, route);
    });
  }

  const gQuickForm = $('#google-quick-form', root);
  if (gQuickForm) {
    gQuickForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const data = new FormData(gQuickForm);
      view.googleEmail = String(data.get('email') || '').trim();
      view.googleName = String(data.get('name') || '').trim();
      view.error = '';
      if (!view.googleEmail) {
        view.error = 'Enter your Gmail or Google email address.';
        render(root, route);
        return;
      }
      view.busy = true;
      render(root, route);
      try {
        const res = await api.googleInstant({
          email: view.googleEmail,
          name: view.googleName || undefined,
        });
        setAuthSession(res.user, res.access_token);
        view.googleQuick = false;
        hooks.renderSide();
        hooks.renderTop();
        toast(`Welcome, ${res.user.name}`);
        go('home');
      } catch (err) {
        view.error = err.message;
      } finally {
        view.busy = false;
        if (app.route.name === 'auth') render(root, route);
      }
    });
  }

  const verForm = $('#otp-verify-form', root);
  if (verForm) {
    verForm.elements.code.focus();
    verForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const code = String(new FormData(verForm).get('code') || '').trim();
      if (!/^\d{6}$/.test(code)) {
        view.error = 'Enter the 6-digit OTP.';
        render(root, route);
        return;
      }
      view.busy = true;
      view.error = '';
      render(root, route);
      try {
        const res = await api.verifyOtp({
          channel: view.channel,
          identifier: view.identifier,
          code,
          name: view.name || undefined,
          challenge_token: view.challengeToken || undefined,
        });
        setAuthSession(res.user, res.access_token);
        view.step = 'request';
        view.devOtp = null;
        view.challengeToken = null;
        view.info = '';
        hooks.renderSide();
        hooks.renderTop();
        toast(`Welcome, ${res.user.name}`);
        go('home');
      } catch (err) {
        view.error = err.message;
      } finally {
        view.busy = false;
        if (app.route.name === 'auth') render(root, route);
      }
    });
  }
}

async function sendOtp(root, route, overridePurpose = null) {
  view.busy = true;
  view.error = '';
  render(root, route);
  const purpose = overridePurpose || view.mode;
  try {
    const res = await api.requestOtp({
      channel: view.channel,
      identifier: view.identifier,
      purpose,
      name: purpose === 'register' ? view.name : undefined,
    });
    view.identifier = res.identifier;
    view.step = 'verify';
    view.devOtp = res.dev_otp || null;
    view.challengeToken = res.challenge_token || null;
    view.info = res.delivered
      ? `We sent a 6-digit code to ${res.identifier}.`
      : overridePurpose === 'register'
        ? `Creating your new account for ${res.identifier} — verification code:`
        : 'Verification code ready:';
    toast(res.delivered ? 'OTP sent' : 'OTP ready');
  } catch (err) {
    if (err.status === 404 && purpose === 'login') {
      view.mode = 'register';
      await sendOtp(root, route, 'register');
      return;
    }
    view.error = err.message;
  } finally {
    view.busy = false;
    if (app.route.name === 'auth') render(root, route);
  }
}

on('auth-mode', (el) => {
  view.mode = el.dataset.mode;
  view.step = 'request';
  view.error = '';
  view.devOtp = null;
  view.challengeToken = null;
  render($('#view'), app.route);
});

on('auth-channel', (el) => {
  view.channel = el.dataset.channel;
  view.step = 'request';
  view.identifier = '';
  view.error = '';
  view.devOtp = null;
  view.challengeToken = null;
  render($('#view'), app.route);
});

on('google-auth', () => {
  if (app.authProviders && !app.authProviders.google_enabled) {
    view.googleQuick = !view.googleQuick;
    view.error = '';
    render($('#view'), app.route);
    const input = $('#google-quick-form input[name="email"]');
    if (input) input.focus();
    return;
  }
  window.location.href = '/api/v1/auth/google/start';
});

on('google-quick-close', () => {
  view.googleQuick = false;
  view.error = '';
  render($('#view'), app.route);
});

on('otp-fill', () => {
  const input = $('#otp-code-input');
  if (input && view.devOtp) {
    input.value = view.devOtp;
    input.focus();
  }
});

on('otp-back', () => {
  view.step = 'request';
  view.error = '';
  view.devOtp = null;
  view.challengeToken = null;
  render($('#view'), app.route);
});

on('otp-resend', () => sendOtp($('#view'), app.route));
