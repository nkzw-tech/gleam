import { createHash } from 'node:crypto';
import { defineHandler } from 'void';
import { callApp } from 'void/apps';
import { env } from 'void/env';
import { storage } from 'void/storage';
import {
  hostAction,
  RequestError,
  privateHeaders,
  maxBundleBytes,
  maxFeedbackBytes,
} from '../../catalog.mjs';
import { appResponse, authorize, failure, json, send } from '../../cloud.mjs';
import { Host } from '../../durable-objects/catalog';

const maxAsset = {
  bundle: Math.ceil(maxBundleBytes * 1.5),
  cover: maxFeedbackBytes,
  icon: 256 * 1024,
};
const digestPattern = /^[a-f0-9]{64}$/;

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
  const job = await json(request, maxFeedbackBytes + 65_536);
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
    const device =
      path === '/v1/pair' && request.method === 'POST'
        ? 'invite'
        : /^Bearer g1_[a-f0-9]{64}$/.test(auth)
          ? createHash('sha256').update(auth.slice(7)).digest('hex')
          : 'legacy';
    const relay = path === '/v1/relay' && /^Bearer r1_[a-f0-9]{64}$/.test(auth);
    const role = relay ? 'RELAY' : device === 'legacy' ? authorize(request, env) : 'PHONE';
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
      relay ? createHash('sha256').update(auth.slice(7)).digest('hex') : '',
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
