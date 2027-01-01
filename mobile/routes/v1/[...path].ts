import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { defineHandler } from 'void';
import { callApp } from 'void/apps';
import { env } from 'void/env';
import { storage } from 'void/storage';
import {
  hostAction,
  snapshotManifest,
  RequestError,
  privateHeaders,
  maxBundleBytes,
  maxRequestBytes,
} from '../../catalog.mjs';
import { appResponse, authorize, failure, json, send } from '../../cloud.mjs';
import { Host } from '../../durable-objects/catalog';

const maxAsset = {
  bundle: Math.ceil(maxBundleBytes * 1.5),
  cover: maxRequestBytes,
  icon: 256 * 1024,
};
const digestPattern = /^[a-f0-9]{64}$/;

// A machine uploads only the base64 HTML payload. Construct the manifest here
// so no machine can reference a different app's private assets by digest.
async function snapshot(request: Request, bundle: string, token: string) {
  const raw = request.headers.get('x-gleam-snapshot') ?? '';
  const size = Number(request.headers.get('content-length'));
  if (
    !raw ||
    raw.length > 4096 ||
    !request.body ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size % 4 ||
    size > Math.ceil(maxBundleBytes / 3) * 4
  ) {
    throw new RequestError('Invalid snapshot.');
  }
  let meta;
  try {
    meta = JSON.parse(Buffer.from(raw, 'base64').toString());
  } catch {
    throw new RequestError('Invalid snapshot metadata.');
  }
  const { args, end: suffix, manifest, start: prefix } = snapshotManifest(meta ?? {});
  const relay = createHash('sha256').update(token).digest('hex');
  function submit(
    role: 'MACHINE' | 'SNAPSHOT',
    body:
      | { action: string; args: { agent: string; operation: 'verify' } }
      | { args: typeof args; bundle: string },
  ) {
    return Host.get('personal').fetch(
      new Request(request.url, {
        body: JSON.stringify(body),
        headers: {
          'content-type': 'application/json',
          'x-gleam-relay': relay,
          'x-gleam-role': role,
        },
        method: 'POST',
      }),
    );
  }
  const authorization = await submit('MACHINE', {
    action: 'agent-v1/device',
    args: { agent: args.agent, operation: 'verify' },
  });
  if (!authorization.ok) {
    return authorization;
  }
  const start = Buffer.from(prefix);
  const end = Buffer.from(suffix);
  if ((size * 3) / 4 - 2 + Buffer.byteLength(manifest, 'base64') > maxBundleBytes) {
    throw new RequestError('Snapshot too large.', 413);
  }
  // Preserve a known content length for R2. Even a large preview stays streamed.
  const { readable, writable } = new FixedLengthStream(start.length + size + end.length);
  const writer = writable.getWriter();
  const input = request.body;
  async function write() {
    try {
      await writer.write(start);
      let remaining = size;
      let padding = 0;
      for await (const bytes of input) {
        remaining -= bytes.byteLength;
        const data = Buffer.from(bytes).toString('latin1');
        if (!/^[a-zA-Z0-9+/]*={0,2}$/.test(data) || (padding && data !== '=')) {
          throw new RequestError('Invalid HTML payload.');
        }
        padding += data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
        if (padding && remaining + padding > 2) {
          throw new RequestError('Invalid HTML padding.');
        }
        await writer.write(bytes);
      }
      if (
        remaining !== 0 ||
        (size * 3) / 4 - padding + Buffer.byteLength(manifest, 'base64') > maxBundleBytes
      ) {
        throw new RequestError('Invalid snapshot size.');
      }
      await writer.write(end);
      await writer.close();
    } catch (error) {
      await writer.abort(error);
      throw error;
    }
  }
  await Promise.all([write(), storage.put('bundle/' + bundle, readable, { sha256: bundle })]);
  return submit('SNAPSHOT', { args, bundle });
}

async function manage(request: Request, path: string) {
  if (request.method === 'PUT') {
    const match = /^\/v1\/assets\/(bundle|cover|icon)\/([a-f0-9]{64})$/.exec(path);
    if (!match || !request.body) {
      throw new RequestError('Invalid upload.');
    }
    const [, kind, digest] = match;
    const size = Number(request.headers.get('content-length'));
    if (!size || size > maxAsset[kind as keyof typeof maxAsset]) {
      throw new RequestError('Invalid asset size.', 413);
    }
    await storage.put(kind + '/' + digest, request.body, { sha256: digest });
    return send(200, { digest });
  }
  if (request.method !== 'POST' || path !== '/v1/manage') {
    throw new RequestError('Invalid request.');
  }
  const job = await json(request, maxRequestBytes + 65_536);
  job.action = hostAction(job.action);
  if (job.action === 'publish') {
    if (!job.assets?.bundle || !job.args || 'files' in job.args || 'cover' in job.args) {
      throw new RequestError('Expected an asset manifest.');
    }
    for (const kind of Object.keys(maxAsset)) {
      const digest = job.assets[kind];
      if (digest === undefined) {
        continue;
      }
      if (
        typeof digest !== 'string' ||
        !digestPattern.test(digest) ||
        !(await storage.head(kind + '/' + digest))
      ) {
        throw new RequestError('Missing ' + kind + '.');
      }
    }
  }
  return new Request(request.url, {
    body: JSON.stringify(job),
    headers: { 'content-type': 'application/json' },
    method: 'POST',
  });
}

export const GET = defineHandler(async (c) => {
  try {
    const request = c.req.raw;
    // This landing page sits behind the platform's own Access policy. No
    // session or application data is returned to the sign-in browser.
    if (request.method === 'GET' && new URL(request.url).pathname === '/v1/access') {
      return new Response('Signing in…', {
        headers: { ...privateHeaders, 'content-type': 'text/plain;charset=utf-8' },
      });
    }
    const path = new URL(request.url).pathname;
    const auth = request.headers.get('authorization') || '';
    const upload = /^\/v1\/snapshot\/([a-f0-9]{64})$/.exec(path);
    if (upload && request.method === 'PUT') {
      if (!/^Bearer m1_[a-f0-9]{64}$/.test(auth)) {
        throw new RequestError('Machine credential required.', 403);
      }
      return await snapshot(request, upload[1], auth.slice(7));
    }
    const device =
      path === '/v1/pair' && request.method === 'POST'
        ? 'invite'
        : /^Bearer g1_[a-f0-9]{64}$/.test(auth)
          ? createHash('sha256').update(auth.slice(7)).digest('hex')
          : 'legacy';
    const relay = path === '/v1/relay' && /^Bearer [rm]1_[a-f0-9]{64}$/.test(auth);
    const pairing =
      path === '/v1/manage' && request.method === 'POST' && /^Bearer m1_[a-f0-9]{64}$/.test(auth);
    const role = pairing
      ? 'MACHINE'
      : relay
        ? 'RELAY'
        : device === 'legacy'
          ? authorize(request, env)
          : 'PHONE';
    if (
      role === 'RELAY' &&
      (request.method !== 'GET' || request.headers.get('upgrade')?.toLowerCase() !== 'websocket')
    ) {
      throw new RequestError('WebSocket required.', 426);
    }
    const input = role === 'PUBLISH' ? await manage(request, path) : request;
    if ('status' in input) {
      return input;
    }
    const headers = new Headers(input.headers);
    for (const name of [
      'authorization',
      'cookie',
      'cf-access-token',
      'cf-access-client-id',
      'cf-access-client-secret',
      'cf-access-jwt-assertion',
    ]) {
      headers.delete(name);
    }
    headers.set(
      'x-gleam-relay',
      relay || pairing ? createHash('sha256').update(auth.slice(7)).digest('hex') : '',
    );
    headers.set('x-gleam-device', device);
    headers.set('x-gleam-role', role);
    const result = await Host.get('personal').fetch(new Request(input, { headers }));
    if (!result.ok || request.method !== 'GET' || !path.startsWith('/v1/items/')) {
      return result;
    }
    if (/^\/v1\/items\/[^/]+\/[^/]+\/api\//.test(path)) {
      const route = await result.json<{ alias: string; path: string }>();
      return await appResponse(callApp, route.alias, route.path);
    }
    if (/^\/v1\/items\/[^/]+\/[^/]+\/(bundle|cover|icon)$/.test(path)) {
      const { asset, digest } = await result.json<{ asset: string; digest: string }>();
      const object = await storage.get(asset + '/' + digest);
      if (!object) {
        throw new RequestError('Missing asset.', 404);
      }
      return new Response(object.body, {
        headers: {
          ...privateHeaders,
          'content-type':
            asset === 'bundle'
              ? 'application/json'
              : asset === 'icon'
                ? 'image/png'
                : 'application/octet-stream',
        },
      });
    }
    return result;
  } catch (error) {
    return failure(error);
  }
});
export const PUT = GET;
export const POST = GET;
