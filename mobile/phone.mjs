import { RequestError } from './catalog.mjs';

// Both transports speak the same versioned protocol. Credentials stay at the edge.
/** @template T @param {import('./catalog.mjs').Catalog} db @param {{method?:string,url?:string,headers:Record<string,string|string[]|undefined>}} req @param {import('./contracts.ts').PhoneHandlers<T>} options */
export async function phone(
  db,
  req,
  { asset, chat, iconFor, json, proxy, send, stream },
  device = 'legacy',
) {
  if (device === 'invite' && req.method === 'POST' && req.url === '/v1/pair') {
    const { claim, id } = await json();
    return send(200, db.claim(id ?? '', claim));
  }
  const mode =
    device === 'legacy' ? 'control' : db.authorizeDevice(device, req.method || '', req.url || '');
  if (!req.url) {
    throw new RequestError('Missing path.');
  }
  if (req.method === 'GET' && req.url === '/v1/catalog') {
    if (db.agent !== 'primary' && req.headers['x-gleam-context-version'] !== '1') {
      throw new RequestError('Update Gleam before pairing this device.', 426);
    }
    const catalog = { ...db.catalog(), context: db.context };
    for (const item of catalog.items) {
      Object.assign(item, { artwork: iconFor(item)?.digest });
    }
    return send(200, mode === 'read' ? { ...catalog, readOnly: true } : catalog);
  }
  if (req.method === 'GET' && req.url === '/v1/archive') {
    return send(200, db.catalog(true));
  }
  if (req.method === 'POST' && req.url === '/v1/chat') {
    const payload = await json();
    if (
      typeof payload?.sealed !== 'string' ||
      payload.sealed.length > 131_072 ||
      !/^[A-Za-z0-9+/]{40,}={0,2}$/.test(payload.sealed)
    ) {
      throw new RequestError('Invalid chat request.');
    }
    try {
      if (payload.stream === true && stream) {
        return await stream(payload.sealed);
      }
      return send(200, { sealed: await chat(payload.sealed) });
    } catch {
      throw new RequestError('Mac unavailable.', 503);
    }
  }
  if (req.method === 'GET' && req.url === '/v1/threads') {
    return send(200, db.directory(undefined, device));
  }
  if (req.method === 'POST' && req.url === '/v1/messages') {
    return send(200, db.message(await json()));
  }
  const direct = /^\/v1\/messages\/([a-f0-9]{64})$/.exec(req.url);
  if (req.method === 'GET' && direct) {
    return send(200, db.messageState(direct[1]));
  }
  const match =
    /^\/v1\/items\/([a-z0-9_-]+)\/([a-f0-9]{64})\/(archive|restore|bundle|cover|icon|feedback|delivery\/[a-f0-9]{64}|api\/.*)$/.exec(
      req.url,
    );
  if (!match) {
    throw new RequestError('Not found.', 404);
  }
  const [, id, revision, resource] = match;
  const item = db.item(id, revision);
  if (req.method === 'POST' && (resource === 'archive' || resource === 'restore')) {
    return send(200, db.archive(id, revision, resource === 'archive'));
  }
  if (resource.startsWith('api/') && db.archived(id)) {
    throw new RequestError('Archived app.', 410);
  }
  if (req.method === 'GET') {
    if (resource.startsWith('delivery/')) {
      return send(200, db.delivery(item, resource.slice(9)));
    }
    if (resource === 'bundle') {
      return asset(item, 'bundle');
    }
    if (resource === 'icon') {
      const icon = iconFor(item);
      if (!icon) {
        throw new RequestError('No app icon.', 404);
      }
      return send(200, icon.bytes, 'image/png');
    }
    if (resource === 'cover' && !item.hasCover) {
      throw new RequestError('No cover.', 404);
    }
    if (resource === 'cover') {
      return asset(item, 'cover');
    }
    if (resource.startsWith('api/')) {
      return await proxy(item, '/' + resource);
    }
  }
  if (resource === 'feedback' && ['mockup', 'report'].includes(item.kind)) {
    if (req.method === 'GET') {
      const data = db.draft(item);
      return send(data ? 200 : 204, data || '');
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      const key = req.headers['idempotency-key'];
      const target = req.headers['x-gleam-target'];
      if (Array.isArray(key) || Array.isArray(target)) {
        throw new RequestError('Invalid feedback headers.');
      }
      return send(200, db.save(item, await json(), req.method === 'POST', key, target));
    }
  }
  throw new RequestError('Method not allowed.', 405);
}
