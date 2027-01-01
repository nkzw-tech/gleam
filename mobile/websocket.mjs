import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import WebSocket from 'ws';
import { accessHeaders, challenge } from './access.mjs';
import { currentAgent } from './registry.mjs';
import { watch } from './relay.mjs';
import { Routes } from './routes.mjs';

/** @param {import('./contracts.ts').Host} config @param {import('./routes.mjs').Routes} routes @param {Parameters<typeof watch>[2]} [open] */
export function connectRelay(config, routes, open) {
  return new Promise((resolve, reject) => {
    const url = new URL('/v1/relay', config.origin);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const primary = currentAgent() === 'primary';
    const token = primary
      ? config.keys.RELAY
      : config.machine
        ? config.keys.MACHINE
        : process.env.GLEAM_AGENT_TOKEN;
    if (!primary && !/^[rm]1_[0-9a-f]{64}$/.test(token ?? '')) {
      throw Error('Missing agent relay credential.');
    }
    const socket = new WebSocket(url.href, {
      followRedirects: false,
      handshakeTimeout: 10_000,
      headers: { ...accessHeaders(config.origin), Authorization: 'Bearer ' + token },
      maxPayload: 8 * 1024 * 1024,
    });
    const stdout = new PassThrough();
    const stdin = {
      get writable() {
        return socket.readyState === WebSocket.OPEN;
      },
      /** @param {string} line */
      write(line) {
        if (this.writable) {
          socket.send(line);
        }
      },
    };
    let needsLogin = false;
    let alive = true;
    const heartbeat = setInterval(() => {
      if (!alive) {
        return socket.terminate();
      }
      alive = false;
      if (stdin.writable) {
        socket.ping();
      }
    }, 30_000);
    socket.on('pong', () => {
      alive = true;
    });
    socket.on('open', () =>
      watch(
        { stdin, stdout },
        routes,
        open,
        primary ? Buffer.from(config.keys.key, 'base64') : null,
      ),
    );
    socket.on('message', (bytes) => {
      try {
        const frame = JSON.parse(Buffer.from(bytes).toString());
        if (!Array.isArray(frame) && !(frame.chat && frame.sealed)) {
          throw Error();
        }
        stdout.write(JSON.stringify(frame) + '\n');
      } catch {
        socket.close(1008);
      }
    });
    socket.on('unexpected-response', (_, response) => {
      needsLogin = challenge(response.statusCode, response.headers.location);
      response.destroy();
      socket.terminate();
    });
    socket.on('error', () => socket.terminate());
    socket.on('close', (code) => {
      clearInterval(heartbeat);
      stdout.end();
      if (code === 4001) {
        reject(Error('Another Mac connected as the relay.'));
      } else {
        resolve(needsLogin);
      }
    });
  });
}

/** @param {import('./contracts.ts').Host} config */
export async function relay(config) {
  const routes = new Routes(config.directory);
  try {
    let prompted = false;
    while (true) {
      const needsLogin = await connectRelay(config, routes);
      if (needsLogin) {
        if (!prompted) {
          console.error('Cloudflare Access requires sign-in. Run gleam login in another terminal.');
        }
      } else {
        console.error('Relay disconnected. Reconnecting…');
      }
      prompted = needsLogin;
      await delay(needsLogin ? 15_000 : 4000);
    }
  } finally {
    routes.close();
  }
}
