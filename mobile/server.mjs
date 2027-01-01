import { createHash, timingSafeEqual } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { URL } from 'node:url';
import { relayOnline, proxyChat } from './chat-channel.mjs';
import { phone } from './phone.mjs';
import { Registry, RequestError, maxRequestBytes, imageType, privateHeaders } from './registry.mjs';

/** @param {import('node:http').ServerResponse} res @param {number} status @param {unknown} body */
function send(res, status, body, contentType = 'application/json; charset=utf-8') {
  res.writeHead(status, { ...privateHeaders, 'content-type': contentType });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

/** @param {import('node:http').IncomingMessage} req */
async function json(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
    throw new RequestError('Expected JSON.', 415);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > maxRequestBytes) {
      throw new RequestError('Feedback too large.', 413);
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw new RequestError('Invalid JSON.');
  }
}

/** @param {import('./contracts.ts').Item} item @param {string} path @param {import('node:http').ServerResponse} res @param {number} port */
async function proxy(item, path, res, port) {
  if (item.kind !== 'web' || !item.upstream) {
    throw new RequestError('No API for this item.', 404);
  }
  const url = new URL(path, 'http://localhost');
  if (
    !url.pathname.startsWith('/api/') ||
    /[\\#]/.test(path) ||
    /%(?:2e|2f|5c|00)/i.test(url.pathname)
  ) {
    throw new RequestError('Invalid API path.');
  }
  // Always connect to the local Myflare gateway. Never forward any phone credentials or follow redirects.
  const response = await new Promise((resolve, reject) => {
    const upstream = request(
      {
        headers: { accept: 'application/json', host: item.upstream },
        host: '127.0.0.1',
        method: 'GET',
        path: url.pathname + url.search,
        port,
        signal: AbortSignal.timeout(20_000),
      },
      resolve,
    );
    upstream.on('error', reject);
    upstream.end();
  }).catch(() => {
    throw new RequestError('Myflare is unavailable.', 502);
  });
  if (response.statusCode >= 300 && response.statusCode < 400) {
    response.resume();
    throw new RequestError('Unexpected upstream redirect.', 502);
  }
  const headers = {
    ...privateHeaders,
    ...(response.headers['x-happo-stale'] ? { 'x-happo-stale': 'true' } : null),
    'content-type': response.headers['content-type'] || 'application/octet-stream',
  };

  res.writeHead(response.statusCode, headers);
  await pipeline(response, res);
}

// App artwork can change independently of a release. Send only its digest
// during normal catalog refreshes. The phone caches the original square PNG.
/** @param {Pick<import('./contracts.ts').Item,'id'|'kind'>} item @param {import('node:url').URL} icons */
function iconFor(item, icons) {
  if (item.kind !== 'web' && item.kind !== 'native') {
    return;
  }
  const path = new URL(item.id + '.png', icons);
  const info = statSync(path, { throwIfNoEntry: false });
  if (!info?.isFile() || info.size > 256 * 1024) {
    return;
  }
  const bytes = readFileSync(path);
  if (
    bytes.length < 24 ||
    bytes.readUInt32BE(0) !== 0x89_50_4e_47 ||
    bytes.readUInt32BE(16) !== bytes.readUInt32BE(20) ||
    bytes.readUInt32BE(16) > 1024
  ) {
    return;
  }
  return { bytes, digest: createHash('sha256').update(bytes).digest('hex') };
}

/** @param {{chat?:typeof proxyChat,db:Registry,icons?:URL,token?:string,upstreamPort?:number}} options */
export function createGleamServer({
  chat = proxyChat,
  db,
  icons = new URL('./icons/', import.meta.url),
  token,
  upstreamPort = 5747,
}) {
  if (!token || token.length < 32 || /\s/.test(token)) {
    throw Error('Set GLEAM_TOKEN or GLEAM_TOKEN_FILE with at least 32 non-whitespace characters.');
  }
  const expected = Buffer.from('Bearer ' + token);
  return createServer(async (req, res) => {
    try {
      const auth = Buffer.from(req.headers.authorization || '');
      let device = 'legacy';
      if (req.method === 'POST' && req.url === '/v1/pair') {
        device = 'invite';
      } else if (/^Bearer g1_[a-f0-9]{64}$/.test(auth.toString())) {
        device = createHash('sha256').update(auth.subarray(7)).digest('hex');
      } else if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
        throw new RequestError('Unauthorized.', 401);
      }
      const scoped = db.forDevice(device);
      const online =
        req.url === '/v1/threads' &&
        req.method === 'GET' &&
        req.headers['x-gleam-context-version'] === '1' &&
        chat === proxyChat
          ? await relayOnline(scoped.agent)
          : undefined;
      return await phone(
        scoped,
        req,
        {
          asset(item, kind) {
            if (kind === 'bundle') {
              return send(res, 200, scoped.bundle(item));
            }
            const bytes = scoped.cover(item);
            return send(res, 200, bytes, imageType(bytes));
          },
          chat: (sealed) => chat(sealed, scoped.agent),
          iconFor: (item) =>
            scoped.agent === 'primary' && item.installation.space === scoped.space
              ? iconFor(item, icons)
              : undefined,
          json: () => json(req),
          proxy: (item, path) => proxy(item, path, res, upstreamPort),
          send: (status, body, type) =>
            send(
              res,
              status,
              online === undefined || typeof body !== 'object'
                ? body
                : { ...body, relayOnline: online },
              type,
            ),
          async stream(sealed) {
            res.writeHead(200, { ...privateHeaders, 'content-type': 'application/x-ndjson' });
            const last = await chat(sealed, scoped.agent, (frame) => {
              if (!res.destroyed) {
                res.write(JSON.stringify({ sealed: frame }) + '\n');
              }
            });
            res.end(JSON.stringify({ sealed: last }) + '\n');
          },
        },
        device,
      );
    } catch (error) {
      if (res.headersSent || res.destroyed) {
        return res.destroy();
      }
      if (error instanceof RequestError) {
        return send(res, error.status, { error: error.message });
      }
      console.error(
        'Gleam failed to handle request:',
        Error.isError(error) ? error.name : 'Unknown error',
      );
      send(res, 500, { error: 'Server error.' });
    }
  });
}

if (import.meta.main) {
  process.umask(0o077);
  const token = process.env.GLEAM_TOKEN_FILE
    ? readFileSync(process.env.GLEAM_TOKEN_FILE, 'utf8').trim()
    : process.env.GLEAM_TOKEN;
  const db = new Registry();
  const server = createGleamServer({
    db,
    token,
    upstreamPort: Number(process.env.GLEAM_MYFLARE_PORT || 5747),
  });
  server.listen(Number(process.env.GLEAM_PORT || process.env.PORT || 5746), '127.0.0.1', () => {
    const address = server.address();
    if (address && typeof address !== 'string') {
      console.log('Gleam listening on 127.0.0.1:' + address.port);
    }
  });
  const close = () => server.close(() => db.close());
  process.once('SIGTERM', close);
  process.once('SIGINT', close);
}
