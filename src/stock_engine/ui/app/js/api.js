// Thin wrapper over the backend routes the terminal uses.

function authHeader() {
  try {
    const token = localStorage.getItem('niveshak.token');
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch (error) {
    return {};
  }
}

async function request(path, { method = 'GET', body = null } = {}) {
  const headers = { Accept: 'application/json', ...authHeader() };
  const init = { method, headers, credentials: 'same-origin' };
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let response;
  try {
    response = await fetch(path, init);
  } catch (error) {
    throw new Error('Cannot reach the Niveshak API. Check that the server is running.');
  }
  if (!response.ok) {
    let detail = '';
    try { detail = (await response.json()).detail || ''; } catch (error) { /* not JSON */ }
    const err = new Error(detail || `The server answered ${response.status} for ${path}`);
    err.status = response.status;
    throw err;
  }
  return response.json();
}

const get = (path) => request(path);
const post = (path, body = {}) => request(path, { method: 'POST', body });
const withAt = (path, at) => (at ? `${path}?at=${encodeURIComponent(at)}` : path);

export const api = {
  snapshot: (at) => get(withAt('/api/v1/niveshak/snapshot', at)),
  stock: (symbol, at) => get(withAt(`/api/v1/niveshak/stocks/${encodeURIComponent(symbol)}`, at)),
  lessons: () => get('/api/v1/niveshak/lessons'),
  health: () => get('/health'),
  risk: () => get('/risk/status'),
  authProviders: () => get('/api/v1/auth/providers'),
  requestOtp: (payload) => post('/api/v1/auth/otp/request', payload),
  verifyOtp: (payload) => post('/api/v1/auth/otp/verify', payload),
  googleInstant: (payload) => post('/api/v1/auth/google/instant', payload),
  me: () => get('/api/v1/auth/me'),
  logout: () => post('/api/v1/auth/logout', {}),
};
