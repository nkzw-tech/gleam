import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import { maxFeedbackBytes, RequestError, privateHeaders, validID } from './catalog.mjs';

/** @param {Request} request @param {Record<string,unknown>} env */
export function authorize(request, env) {
  const path = new URL(request.url).pathname;
  const role =
    path === '/v1/manage' || path.startsWith('/v1/assets/')
      ? 'PUBLISH'
      : path === '/v1/relay'
        ? 'RELAY'
        : 'PHONE';
  const secret = env['GLEAM_' + role + '_TOKEN'];
  if (typeof secret !== 'string' || secret.length < 32) {
    throw new RequestError('Host is not configured.', 503);
  }
  const auth = Buffer.from(request.headers.get('authorization') || '');
  const expected = Buffer.from('Bearer ' + secret);
  if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
    throw new RequestError('Unauthorized.', 401);
  }
  return role;
}

/** @param {number} status @param {unknown} body */
export function send(status, body, type = 'application/json; charset=utf-8') {
  return new Response(
    status === 204
      ? null
      : typeof body === 'string' || ArrayBuffer.isView(body)
        ? /** @type {BodyInit} */ (body)
        : JSON.stringify(body),
    { headers: { ...privateHeaders, 'content-type': type }, status },
  );
}
/** @param {unknown} error */
export function failure(error) {
  if (error instanceof RequestError) {
    return send(error.status, { error: error.message });
  }
  console.error('Gleam request failed', Error.isError(error) ? error.name : 'Unknown');
  return send(500, { error: 'Server error.' });
}

/** @param {Request} req */
export async function json(req, limit = maxFeedbackBytes) {
  if (!/^application\/json(?:;|$)/i.test(req.headers.get('content-type') || '')) {
    throw new RequestError('Expected JSON.', 415);
  }
  if (!req.body) {
    throw new RequestError('Missing body.');
  }
  let size = 0;
  const chunks = [];
  for await (const bytes of req.body) {
    if ((size += bytes.length) > limit) {
      throw new RequestError('Request too large.', 413);
    }
    chunks.push(bytes);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new RequestError('Invalid JSON.');
  }
}

/** @param {(alias:string,path:string,options:RequestInit)=>Promise<Response>} call @param {string} alias @param {string} path */
export async function appResponse(call, alias, path) {
  if (
    !validID.test(alias) ||
    !path.startsWith('/api/') ||
    /[\\#]/.test(path) ||
    /%(?:2e|2f|5c|00|25)/i.test(path.split('?')[0]) ||
    new URL(path, 'https://gleam.invalid').pathname !== path.split('?')[0]
  ) {
    throw new RequestError('Invalid API path.');
  }
  let result;
  try {
    result = await call(alias, path, {
      headers: { accept: 'application/json' },
      method: 'GET',
      redirect: 'manual',
    });
  } catch {
    throw new RequestError('App is unavailable.', 502);
  }
  if (result.status >= 300 && result.status < 400) {
    throw new RequestError('Unexpected upstream redirect.', 502);
  }
  const headers = new Headers(privateHeaders);
  headers.set('x-gleam-app-response', '1');
  for (const name of ['content-type', 'x-gleam-stale']) {
    const header = result.headers.get(name);
    if (header) {
      headers.set(name, header);
    }
  }
  return new Response(result.body, { headers, status: result.status });
}

// Durable Object SQL and node:sqlite share a small synchronous statement API.
/** @param {DurableObjectStorage} storage */
export function database(storage) {
  return {
    exec: (/** @type {string} */ sql) => storage.sql.exec(sql),
    /** @param {string} sql */
    prepare(sql) {
      /** @param {...SqlStorageValue} params */
      const run = (...params) => storage.sql.exec(sql, ...params);
      return {
        all: (/** @type {SqlStorageValue[]} */ ...args) => run(...args).toArray(),
        get: (/** @type {SqlStorageValue[]} */ ...args) => run(...args).toArray()[0],
        run: (/** @type {SqlStorageValue[]} */ ...args) => ({ changes: run(...args).rowsWritten }),
      };
    },
    transactionSync: /** @template T @param {()=>T} fn */ (fn) => storage.transactionSync(fn),
  };
}
