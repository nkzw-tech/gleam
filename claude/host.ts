import { lstatSync, mkdirSync, unlinkSync } from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { Blockers } from '../codex/blockers.ts';
import { claudeSocket } from '../mobile/claude-channel.mjs';
import { discoverModels } from './models.ts';
import { discoverUsage } from './probe.ts';
import { ClaudeService } from './service.ts';
import { permissionMode } from './worker.ts';

const [data, binary] = process.argv.slice(2);
const root = join(data, 'Claude');
process.umask(0o077);
mkdirSync(root, { mode: 0o700, recursive: true });
const folder = lstatSync(root);
if (!folder.isDirectory() || folder.uid !== process.getuid?.() || folder.mode & 0o077) {
  throw Error('Claude Code requires a private Gleam profile.');
}
// This process owns the socket until exit. A competing launch cannot unlink
// a live endpoint. SQLite releases the lease even if the host was killed.
const lease = new DatabaseSync(join(root, 'host.sqlite'));
lease.exec('BEGIN EXCLUSIVE');
const path = claudeSocket(data);
if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) {
  unlinkSync(path);
}
const clients = new Set<Socket>();
const service = new ClaudeService(new DatabaseSync(join(root, 'state.sqlite')), {
  binary,
  blockers: new Blockers(join(data, 'blockers.sqlite')),
  emit(event) {
    const line = JSON.stringify({ event }) + '\n';
    for (const client of clients) {
      client.write(line);
    }
  },
  instructions: process.env.GLEAM_CLAUDE_INSTRUCTIONS ?? '',
  permissionMode: process.env.GLEAM_RUNNER_ROOT ? 'manual' : permissionMode(root),
  reviewRoot: process.env.GLEAM_RUNNER_ROOT ? undefined : join(data, 'reviews'),
  skillRoot: join(import.meta.dirname, 'claude-plugin'),
});
const workspace = process.env.GLEAM_RUNNER_ROOT;
let models: ReturnType<typeof discoverModels> | undefined;
let idle = Date.now();
let pending = 0;
const server = createServer((socket) => {
  clients.add(socket);
  const lines = createInterface({ input: socket });
  socket.on('error', () => socket.destroy());
  lines.on('error', () => socket.destroy());
  socket.once('close', () => {
    clients.delete(socket);
    idle = Date.now();
  });
  lines.on('line', (line) => {
    try {
      const { id, method, params } = JSON.parse(line);
      if (!Number.isSafeInteger(id) || typeof method !== 'string' || !params) {
        throw Error();
      }
      if (workspace) {
        // Paths are always container-local. Never interpret a Mac file reference here.
        if (params.images?.length || (method === 'claudeHistory' && params.enabled)) {
          socket.write(
            JSON.stringify({ error: 'This action needs a local workspace.', id }) + '\n',
          );
          return;
        }
        if (method === 'send' || method === 'create') {
          params.cwd = workspace;
          params.folders = [workspace];
        }
      }
      if (workspace && method === 'usage') {
        void discoverUsage(binary).then((result) =>
          socket.write(JSON.stringify({ id, result }) + '\n'),
        );
        return;
      }
      if (method === 'phoneModels' || (workspace && method === 'models')) {
        models ??= discoverModels(binary);
        void models.then((result) => socket.write(JSON.stringify({ id, result }) + '\n'));
        return;
      }
      pending++;
      void service
        .call(method as Parameters<ClaudeService['call']>[0], params)
        .then(
          (result) => socket.write(JSON.stringify({ id, result }) + '\n'),
          (error) =>
            socket.write(
              JSON.stringify({
                error: error instanceof Error ? error.message : 'Claude Code request failed.',
                id,
              }) + '\n',
            ),
        )
        .finally(() => {
          pending--;
        });
    } catch {
      socket.destroy();
    }
  });
});
server.listen(path);
function stop() {
  clearInterval(timer);
  server.close();
  for (const client of clients) {
    client.destroy();
  }
  service.close();
  lease.close();
}
const timer = setInterval(() => {
  const exiting =
    !workspace &&
    !clients.size &&
    !pending &&
    Date.now() - idle >= (process.env.GLEAM_TEST === '1' ? 3000 : 60_000);
  if (!service.prune(exiting ? 0 : 300_000) && exiting) {
    stop();
  }
}, 1000);
process.once('SIGTERM', stop);
