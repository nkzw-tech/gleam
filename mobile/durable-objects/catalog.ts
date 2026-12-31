import { Buffer } from 'node:buffer';
import { DurableObject } from 'cloudflare:workers';
import { defineDurableObject } from 'void/durable';
import { Catalog, RequestError, maxFeedbackBytes } from '../catalog.mjs';
import { privateHeaders } from '../catalog.mjs';
import { database, failure, json, send } from '../cloud.mjs';
import { phone } from '../phone.mjs';

class CatalogObject extends DurableObject {
  private db = new Catalog(database(this.ctx.storage));
  private waiting = new Map<string, (value: string | null, more?: boolean) => void>();

  private notify(db: Catalog) {
    const socket = this.ctx.getWebSockets(db.agent)[0];
    if (socket) {
      socket.send(JSON.stringify(db.pending()) + '\n');
    }
  }

  private attachRelay(db: Catalog) {
    const [client, server] = Object.values(new WebSocketPair());
    for (const socket of this.ctx.getWebSockets(db.agent)) {
      socket.close(4001, 'Relay replaced');
    }
    this.ctx.acceptWebSocket(server, [db.agent]);
    server.send(JSON.stringify(db.pending()) + '\n');
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket: WebSocket, message: string | ArrayBuffer) {
    if (typeof message !== 'string' || message.length > 8 * 1024 * 1024) {
      return socket.close(1009);
    }
    try {
      const [agent] = this.ctx.getTags(socket);
      if (!agent) {
        return socket.close(1008);
      }
      const db = this.db.forAgent(agent);
      const data = JSON.parse(message);
      if (typeof data.chat === 'string') {
        this.waiting.get(agent + ':' + data.chat)?.(
          typeof data.sealed === 'string' ? data.sealed : null,
          data.more === true,
        );
      } else if (typeof data.directory === 'string') {
        db.directory(data.directory);
      } else if (
        /^[a-f0-9]{64}$/.test(data.receipt) &&
        ['queued', 'started'].includes(data.state)
      ) {
        db.acknowledge(data.receipt, data.state);
        if (data.state === 'started') {
          this.notify(db);
        }
      } else {
        socket.close(1008);
      }
    } catch {
      socket.close(1008);
    }
  }

  private chat(db: Catalog, sealed: string, emit?: (value: string) => void) {
    const socket = this.ctx.getWebSockets(db.agent)[0];
    if (!socket) {
      throw new Error('Offline');
    }
    const chat = crypto.randomUUID();
    return new Promise<string>((resolve, reject) => {
      const timeout = setTimeout(() => finish(null), 12_000);
      const finish = (value: string | null, more = false) => {
        if (emit && value && more) {
          emit(value);
          return;
        }
        clearTimeout(timeout);
        this.waiting.delete(db.agent + ':' + chat);
        if (value) {
          resolve(value);
        } else {
          reject(new Error('Offline'));
        }
      };
      this.waiting.set(db.agent + ':' + chat, finish);
      socket.send(JSON.stringify({ chat, sealed, stream: !!emit }) + '\n');
    });
  }

  private iconFor(item: { id: string; kind: string }) {
    if (item.kind !== 'web' && item.kind !== 'native') {
      return;
    }
    const digest = this.ctx.storage.kv.get<string>('icon:' + item.id);
    if (digest) {
      return { bytes: digest, digest };
    }
  }

  async fetch(request: Request) {
    try {
      const url = new URL(request.url);
      const method = request.method;
      const role = request.headers.get('x-gleam-role');
      if (role === 'RELAY') {
        const digest = request.headers.get('x-gleam-relay');
        if (!digest) {
          return this.attachRelay(this.db);
        }
        const agent = this.db.db.prepare('SELECT id FROM agents WHERE relay=?').get(digest);
        if (!agent) {
          throw new RequestError('Unauthorized.', 401);
        }
        return this.attachRelay(this.db.forAgent(agent.id));
      }
      if (role === 'PUBLISH') {
        const { action, args, assets } = await json(request, maxFeedbackBytes + 65_536);
        const db = this.db.forAgent(args?.agent ?? 'primary');
        if (action === 'scope') {
          return send(200, db.manageScope(args));
        }
        if (action === 'device') {
          return send(200, db.pairing(args.operation, args));
        }
        switch (action) {
          case 'publish': {
            const item = db.publish(args, assets);
            if (assets.icon) {
              this.ctx.storage.kv.put('icon:' + db.key(item.id), assets.icon);
            }
            return send(200, item);
          }
          case 'list':
            return send(200, db.catalog());
          case 'inbox':
            return send(200, db.inbox(args.thread));
          case 'feedback':
            return send(200, db.feedback(args) ?? null);
          default:
            throw new RequestError('Unknown action.');
        }
      }
      const device = request.headers.get('x-gleam-device') ?? 'legacy';
      const db = this.db.forDevice(device);
      const req = {
        headers: Object.fromEntries(request.headers),
        method,
        url: url.pathname + url.search,
      };
      const result = await phone(
        db,
        req,
        {
          asset: (item: { id: string; revision: string }, kind: string) =>
            send(200, {
              asset: kind,
              digest: kind === 'bundle' ? db.bundle(item) : Buffer.from(db.cover(item)).toString(),
            }),
          chat: (sealed: string) => this.chat(db, sealed),
          iconFor: (item: { id: string; kind: string }) =>
            this.iconFor({ ...item, id: db.key(item.id) }),
          json: () => json(request),
          proxy: (item: { kind: string; upstream?: string }, path: string) => {
            if (item.kind !== 'web' || !item.upstream) {
              throw new RequestError('No API for this app.', 404);
            }
            return send(200, { alias: item.upstream, path });
          },
          send: (status: number, body: unknown, type?: string) =>
            type === 'image/png'
              ? send(200, { asset: 'icon', digest: body })
              : send(status, body, type),
          stream: (sealed: string) => {
            const encoder = new TextEncoder();
            let closed = false;
            const body = new ReadableStream<Uint8Array>({
              cancel() {
                closed = true;
              },
              start: (controller) => {
                const emit = (frame: string) => {
                  if (!closed) {
                    controller.enqueue(encoder.encode(JSON.stringify({ sealed: frame }) + '\n'));
                  }
                };
                void this.chat(db, sealed, emit)
                  .then((last) => {
                    emit(last);
                    if (!closed) {
                      controller.close();
                    }
                  })
                  .catch((error) => {
                    if (!closed) {
                      controller.error(error);
                    }
                  });
              },
            });
            return new Response(body, {
              headers: { ...privateHeaders, 'content-type': 'application/x-ndjson' },
            });
          },
        },
        request.headers.get('x-gleam-device') ?? 'legacy',
      );
      if (
        method === 'POST' &&
        (url.pathname.endsWith('/feedback') || url.pathname === '/v1/messages')
      ) {
        this.notify(db);
      }
      return result;
    } catch (error) {
      return failure(error);
    }
  }
}
export const Host = defineDurableObject({ class: CatalogObject, name: 'catalog' });
export default Host;
