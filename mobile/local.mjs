import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { currentAgent, Registry } from './registry.mjs';
import { watch } from './relay.mjs';
import { Routes } from './routes.mjs';
import { createGleamServer } from './server.mjs';

/** @param {import('./contracts.ts').Host & { listenHost?: string }} config */
export async function serve(config) {
  const db = new Registry(config.directory);
  const server = createGleamServer({
    db,
    token: config.keys.PHONE,
    upstreamPort: Number(process.env.GLEAM_MYFLARE_PORT || 5747),
  });
  // Only the original process owns the listener. Each watcher has a separate chat socket.
  if (currentAgent() === 'primary') {
    server.listen(5746, config.listenHost ?? '127.0.0.1');
    await once(server, 'listening');
  } else {
    db.forAgent(currentAgent());
  }
  const channel = spawn(process.execPath, [join(import.meta.dirname, 'watch.mjs')], {
    env: { ...process.env, GLEAM_HOME: config.directory },
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  watch(
    channel,
    new Routes(config.directory),
    undefined,
    currentAgent() === 'primary' ? Buffer.from(config.keys.key, 'base64') : null,
    config.local,
  );
  channel.once('exit', () => {
    server.close();
    db.close();
    process.exitCode = 1;
  });
}
