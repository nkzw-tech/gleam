// The SSH watcher and catalog share a private Unix socket. Only ciphertext and
// random transport IDs cross it. Requests expire in memory, never in SQLite.
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';

// A full platform profile path plus a socket name can exceed Darwin's 103 bytes.
function home() {
  const base = join(homedir(), '.gleam-mobile');
  const dir = process.env.GLEAM_HOME || base;
  if (Buffer.byteLength(dir) < 80) {
    return dir;
  }
  const path = join(base, createHash('sha256').update(dir).digest('hex').slice(0, 16));
  mkdirSync(path, { mode: 0o700, recursive: true });
  return path;
}
function prefix(agent = 'primary') {
  return agent === 'primary'
    ? 'chat-'
    : 'chat-' + createHash('sha256').update(agent).digest('hex').slice(0, 12) + '-';
}
/** @param {(message:{chat:string,sealed:string})=>void} send */
export function chatChannel(send, agent = 'primary') {
  const path = join(home(), prefix(agent) + process.pid + '.sock');
  const pending = new Map();
  const server = createServer(async (req, res) => {
    if (req.method !== 'POST' || pending.size >= 10) {
      res.writeHead(503).end();
      return;
    }
    let sealed = '';
    for await (const part of req) {
      sealed += part;
      if (sealed.length > 131_072) {
        res.writeHead(413).end();
        return;
      }
    }
    const chat = randomUUID();
    const timer = setTimeout(() => res.writeHead(504).end(), 13_000);
    pending.set(chat, res);
    res.once('close', () => {
      clearTimeout(timer);
      pending.delete(chat);
    });
    send({ chat, sealed });
  });
  server.on('error', () => console.error('Chat channel unavailable.'));
  server.listen(path);
  return {
    close() {
      server.close();
      server.closeAllConnections();
    },
    /** @param {{chat:string,sealed:string}} options */
    reply({ chat, sealed }) {
      const res = pending.get(chat);
      if (res) {
        res.writeHead(sealed ? 200 : 502).end(sealed || '');
      }
    },
  };
}

/** @param {string} sealed */
export async function proxyChat(sealed, agent = 'primary') {
  const files = readdirSync(home(), { withFileTypes: true }).filter(
    (f) =>
      f.isSocket() &&
      f.name.startsWith(prefix(agent)) &&
      /^\d+\.sock$/.test(f.name.slice(prefix(agent).length)),
  );
  for (const file of files) {
    const socketPath = join(home(), file.name);
    try {
      return await new Promise((resolve, reject) => {
        const req = request(
          { agent: false, method: 'POST', path: '/', socketPath, timeout: 14_000 },
          (res) => {
            if (res.statusCode !== 200) {
              res.resume();
              reject(Error('Offline'));
              return;
            }
            let data = '';
            res.on('data', (chunk) => {
              data += chunk;
            });
            res.once('error', reject);
            res.once('end', () => resolve(data));
          },
        );
        req.once('timeout', () => req.destroy(Error('Timeout')));
        req.once('error', reject);
        req.end(sealed);
      });
    } catch (error) {
      if (!Error.isError(error) || !('code' in error)) {
        throw error;
      }
      if (error.code === 'ECONNREFUSED') {
        try {
          unlinkSync(socketPath);
        } catch {
          /* Already removed. */
        }
      } else if (error.code !== 'ENOENT') {
        throw error;
      }
    }
  }
  throw Error('Offline');
}
