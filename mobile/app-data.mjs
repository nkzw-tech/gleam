import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, unlinkSync, lstatSync } from 'node:fs';
// Live requests are kept only in the CLI process. The relay visits its private
// socket while the paired phone has this exact app conversation open.
import { createServer, request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
/** @param {string} value */
const hash = (value) => createHash('sha256').update(value).digest('hex');
const slug = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const threadID = /^[a-f0-9-]{36}$/;
/** @param {string|undefined} dir */
function folder(dir) {
  const home = dir || process.env.GLEAM_RELAY_HOME || join(homedir(), '.gleam-mobile');
  // Darwin's sockaddr_un fits 103 bytes, including the filename.
  return Buffer.byteLength(home) < 65
    ? home
    : join(homedir(), '.gleam-mobile', hash(home).slice(0, 16));
}
/** @param {string} app @param {string} thread */
const prefix = (app, thread) => 'live-' + hash(app + ':' + thread).slice(0, 16) + '-';

/** @param {string|undefined} dir @param {string} app @param {string|undefined} thread @param {string|undefined} version @param {string|undefined} change */
export async function liveRequest(dir, app, thread, version, change) {
  if (!app || !slug.test(app) || !thread || !threadID.test(thread)) {
    throw Error('Run gleam data <app> inside that app’s Codex conversation.');
  }
  if (
    change !== undefined &&
    (!version || !/^[a-f0-9]{64}$/.test(version) || Buffer.byteLength(change) > 60_000)
  ) {
    throw Error('Provide the current --version and at most 60 KB of JSON on stdin.');
  }
  if (change !== undefined) {
    JSON.parse(change);
  }
  const home = folder(dir);
  mkdirSync(home, { mode: 0o700, recursive: true });
  const stat = lstatSync(home);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o077) {
    throw Error('Gleam needs a private relay directory (0700).');
  }
  const id = randomUUID();
  const path = join(home, prefix(app, thread) + id.slice(0, 8) + '.sock');
  /** @type {PromiseWithResolvers<{error?:string, value?:string, version?:string}>} */
  const { promise: result, resolve: finish } = Promise.withResolvers();
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.method === 'GET') {
      res.end(JSON.stringify({ change, id, version }));
      return;
    }
    let data = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => {
      data += chunk;
      if (data.length > 90_000) {
        req.destroy();
      }
    });
    req.on('end', () => {
      try {
        const reply = JSON.parse(data);
        if (reply.id !== id) {
          throw Error();
        }
        res.end('{}');
        finish(reply);
      } catch {
        res.writeHead(400).end();
      }
    });
  });
  server.listen(path);
  await once(server, 'listening');
  const timeout = setTimeout(
    () =>
      finish({
        error: 'No confirmation. Keep the app chat open and read the current data before retrying.',
      }),
    35_000,
  );
  try {
    const reply = await result;
    if (reply.error || !reply.value) {
      throw Error(reply.error);
    }
    return { data: JSON.parse(reply.value), version: reply.version };
  } finally {
    clearTimeout(timeout);
    server.close();
  }
}

/** @param {import('./routes.mjs').Routes} routes @param {Record<string,any>} input */
export async function exchange(routes, input) {
  const { app, reply, thread } = input;
  if (!slug.test(app) || routes.appChats()[app] !== thread) {
    return {};
  }
  const home = folder(routes.home);
  if (!existsSync(home)) {
    return {};
  }
  const start = prefix(app, thread);
  const file = readdirSync(home).find(
    (name) =>
      name.startsWith(start) &&
      name.endsWith('.sock') &&
      (!reply || name === start + reply.id.slice(0, 8) + '.sock'),
  );
  if (!file) {
    return {};
  }
  return new Promise((resolve) => {
    const req = request(
      { agent: false, method: reply ? 'POST' : 'GET', socketPath: join(home, file), timeout: 1200 },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          let response;
          try {
            response = reply ? {} : { job: JSON.parse(body) };
          } catch {
            response = {};
          }
          resolve(response);
        });
      },
    );
    req.on('timeout', () => req.destroy());
    req.on('error', (error) => {
      if ('code' in error && error.code === 'ECONNREFUSED') {
        try {
          if (lstatSync(join(home, file)).isSocket()) {
            unlinkSync(join(home, file));
          }
        } catch {
          /* Already closed. */
        }
      }
      resolve({});
    });
    req.end(reply ? JSON.stringify(reply) : undefined);
  });
}

/** @param {string|undefined} dir @param {string} app @param {string|undefined} version */
export async function dataCommand(dir, app, version) {
  let change;
  if (version) {
    change = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      change += chunk;
      if (change.length > 60_000) {
        throw Error('Change is too large.');
      }
    }
  }
  console.log(
    JSON.stringify(
      await liveRequest(dir, app, process.env.CODEX_THREAD_ID, version, change),
      null,
      2,
    ),
  );
}
