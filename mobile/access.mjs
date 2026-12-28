import { spawnSync } from 'node:child_process';
import { Entry } from '@napi-rs/keyring';

// The Void control plane and the Gleam project have different Access audiences.
/** @param {string} origin */
export function explicitAccess(origin, env = process.env) {
  if (!origin.startsWith('https://')) {
    return {};
  }
  const table = JSON.parse(env.VOID_ACCESS_CREDENTIALS || '{}');
  const entry = table[origin] ?? (env.VOID_ACCESS_ORIGIN === origin ? env : null);
  if (!entry) {
    return {};
  }
  if (entry.CF_ACCESS_CLIENT_ID && entry.CF_ACCESS_CLIENT_SECRET) {
    return {
      'CF-Access-Client-Id': entry.CF_ACCESS_CLIENT_ID,
      'CF-Access-Client-Secret': entry.CF_ACCESS_CLIENT_SECRET,
    };
  }
  if (entry.CF_ACCESS_TOKEN) {
    return { 'cf-access-token': entry.CF_ACCESS_TOKEN };
  }
  throw Error('Incomplete Access credentials for ' + origin);
}

/** @param {string} origin */
function key(origin) {
  return new Entry('tech.nakazawa.gleam.access', origin);
}

/** @param {string|null|undefined} token */
function fresh(token) {
  if (!token) {
    return false;
  }
  try {
    // Only a cache hint. Cloudflare verifies the token on every connection.
    return JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).exp > Date.now() / 1000 + 30;
  } catch {
    return false;
  }
}

/** @param {string} origin */
export function accessHeaders(origin) {
  if (!origin.startsWith('https://')) {
    return {};
  }
  const supplied = explicitAccess(origin);
  if (Object.keys(supplied).length) {
    return supplied;
  }
  let saved;
  try {
    saved = key(origin).getPassword();
  } catch {
    return {};
  }
  return fresh(saved) ? { 'cf-access-token': saved } : {};
}

/** @param {string} origin */
export function login(origin) {
  if (!origin.startsWith('https://') || new URL(origin).origin !== origin) {
    throw Error('Access requires an HTTPS origin.');
  }
  if (Object.keys(explicitAccess(origin)).length) {
    throw Error('Update or remove the configured Access credentials for ' + origin + '.');
  }
  const args = ['access', 'login', '--quiet', origin];
  const result = spawnSync('cloudflared', args, { stdio: ['inherit', 'ignore', 'inherit'] });
  if (result.error && 'code' in result.error && result.error.code === 'ENOENT') {
    throw Error('Install cloudflared to sign in to Cloudflare Access.');
  }
  if (result.status !== 0) {
    throw Error('Cloudflare Access login failed.');
  }
  const token = spawnSync('cloudflared', ['access', 'token', '-app=' + origin], {
    encoding: 'utf8',
  }).stdout?.trim();
  if (!fresh(token)) {
    throw Error('No current Access session for ' + origin);
  }
  key(origin).setPassword(token);
}

/** @param {number|undefined} status @param {string|null|undefined} location */
export function challenge(status, location) {
  if (status === 403) {
    return true;
  }
  if (!status || status < 300 || status >= 400 || !location) {
    return false;
  }
  try {
    const url = new URL(location);
    return url.protocol === 'https:' && url.pathname.startsWith('/cdn-cgi/access/login/');
  } catch {
    return false;
  }
}

/** @param {string} origin @param {string} path @param {RequestInit & {headers:Record<string,string>}} init */
export async function accessFetch(
  origin,
  path,
  init,
  session = { fetch, headers: accessHeaders, interactive: process.stdin.isTTY, login },
) {
  const url = new URL(path, origin);
  if (url.origin !== origin || url.username || url.password) {
    throw Error('Invalid Gleam destination.');
  }
  for (let attempt = 0; ; attempt++) {
    const response = await session.fetch(url, {
      ...init,
      headers: Object.assign({}, init.headers, session.headers(origin)),
      redirect: 'manual',
    });
    if (!challenge(response.status, response.headers.get('location'))) {
      return response;
    }
    await response.body?.cancel();
    if (attempt || !session.interactive) {
      throw Error('Access denied for ' + origin + '. Run gleam login or check the Access policy.');
    }
    session.login(origin);
  }
}
