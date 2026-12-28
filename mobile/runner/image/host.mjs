import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, symlinkSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { serve } from './mobile/local.mjs';
import { connect } from './mobile/relay.mjs';

process.umask(0o077);
const home = process.env.HOME;
const { key, PHONE, repo, token } = await json(process.stdin);
const cwd = join(home, 'project');
const directory = join(home, '.gleam-mobile');
const codex = join(home, '.codex');
const control = join(codex, 'app-server-control');
const socket = join(control, 'app-server-control.sock');
Object.assign(process.env, {
  CODEX_HOME: codex,
  GLEAM_APPS_HOME: join(home, 'apps'),
  GLEAM_HOME: directory,
  GLEAM_RUNNER_ROOT: cwd,
});
for (const dir of [control, directory, process.env.GLEAM_APPS_HOME]) {
  mkdirSync(dir, { recursive: true });
}

if (repo && !existsSync(cwd)) {
  if (!/^[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) {
    throw Error('Expected GitHub owner/repo');
  }
  const stage = join(home, '.initial-clone');
  rmSync(stage, { force: true, recursive: true });
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  if (token) {
    Object.assign(env, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0:
        'Authorization: Basic ' + Buffer.from('x-access-token:' + token).toString('base64'),
    });
  }
  const clone = spawn('git', ['clone', '--', 'https://github.com/' + repo + '.git', stage], {
    env,
    stdio: 'ignore',
  });
  if ((await once(clone, 'exit'))[0] !== 0) {
    throw Error('Cannot clone repository');
  }
  renameSync(stage, cwd);
}
mkdirSync(cwd, { recursive: true });
if (!existsSync(join(codex, 'skills'))) {
  symlinkSync(join(import.meta.dirname, 'skills'), join(codex, 'skills'), 'dir');
}
const config = join(codex, 'config.toml');
if (!existsSync(config)) {
  writeFileSync(
    config,
    'cli_auth_credentials_store = "file"\n[projects."' + cwd + '"]\ntrust_level = "trusted"\n',
    { flag: 'wx' },
  );
}
process.chdir(cwd);
// Restored snapshots can contain a stale link to an old daemon socket.
rmSync(socket, { force: true });
const daemon = spawn('codex', ['app-server', '--listen', 'unix://' + socket], {
  cwd,
  stdio: 'ignore',
});
daemon.once('exit', () => process.exit(1));
process.on('exit', () => daemon.kill());
for (let i = 0; !existsSync(socket); i++) {
  if (i >= 200) {
    throw Error('Codex failed to start');
  }
  await wait(50);
}
const setup = await connect(socket, null);
try {
  const projects = await setup.rpc('project/list', { limit: 100 });
  if (!projects.data.some((project) => project.roots.some((root) => root.path === cwd))) {
    await setup.rpc('project/create', {
      idempotencyKey: 'gleam-cloud-workspace',
      name: (repo?.split('/')[1] ?? 'Workspace') + ' · Cloud',
      roots: [{ path: cwd }],
    });
  }
} finally {
  setup.close();
}
await serve({ directory, keys: { key, PHONE }, listenHost: process.env.GLEAM_BIND });
const http = createServer((req, res) => res.writeHead(404).end());
const clients = new WebSocketServer({ path: '/codex', perMessageDeflate: false, server: http });
clients.on('connection', (client) => {
  client.pause();
  const upstream = new WebSocket('ws+unix://' + socket + ':/', { handshakeTimeout: 5000 });
  const close = () => {
    client.terminate();
    upstream.terminate();
  };
  for (const ws of [client, upstream]) {
    ws.on('close', close);
    ws.on('error', close);
  }
  upstream.on('open', () => client.resume());
  client.on('message', (data) => upstream.send(data, { binary: false }));
  upstream.on('message', (data) => client.send(data, { binary: false }));
});
const bind = process.env.GLEAM_BIND || '127.0.0.1';
http.listen(5750, bind);
await once(http, 'listening');
createServer((req, res) => res.writeHead(req.url === '/ready' ? 204 : 404).end()).listen(
  5751,
  bind,
);
