export const state = {user: null, csrf: null, version: '', maxFiles: 50, settings: null};

let onUnauthorized = () => {};
export const setUnauthorizedHandler = fn => { onUnauthorized = fn; };

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

export async function api(method, path, body) {
  const options = {method, headers: {}};
  if (body !== undefined) {
    options.headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(body);
  }
  if (method !== 'GET' && state.csrf) options.headers['X-CSRF-Token'] = state.csrf;
  const response = await fetch(path, options);
  let data = {};
  try {
    data = await response.json();
  } catch {
    data = {};
  }
  if (response.status === 401 && path !== '/api/auth/login') onUnauthorized();
  if (!response.ok) throw new ApiError(data.error || 'HTTP ' + response.status, response.status);
  return data;
}

export async function loadSession() {
  const s = await api('GET', '/api/session');
  Object.assign(state, {user: s.user, csrf: s.csrf, version: s.version, maxFiles: s.maxFiles || 50, settings: s.settings});
  return s;
}
