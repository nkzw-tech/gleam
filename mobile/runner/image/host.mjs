import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, symlinkSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { json } from 'node:stream/consumers';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket, { WebSocketServer } from 'ws';
import { claudeSocket } from './mobile/claude-channel.mjs';
import { serve } from './mobile/local.mjs';
import { connect } from './mobile/relay.mjs';

process.umask(0o077);
const home = process.env.HOME;
const { anthropic, key, PHONE, phoneAgent, repo, token } = await json(process.stdin);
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
// Only the Claude process receives the inference key. The phone relay
// attaches to its private socket and outlives desktop connections.
const claudePath = claudeSocket(directory);
if (anthropic) {
  rmSync(claudePath, { force: true });
  const claude = spawn(
    process.execPath,
    [join(import.meta.dirname, 'claude.mjs'), directory, 'claude'],
    {
      cwd,
      env: {
        ...process.env,
        ANTHROPIC_API_KEY: anthropic,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
        GLEAM_CLAUDE_INSTRUCTIONS:
          'You are running inside a private Gleam cloud runner. Use the Gleam skill and the gleam CLI for publishing apps, reports and design reviews. Do not link to local files on the user’s Mac.',
      },
      stdio: 'ignore',
    },
  );
  claude.once('exit', () => process.exit(1));
  process.on('exit', () => claude.kill());
  for (let i = 0; !existsSync(claudePath); i++) {
    if (i >= 200) {
      throw Error('Claude host failed to start');
    }
    await wait(50);
  }
  process.env.GLEAM_RUNNER_CLAUDE = directory;
  if (phoneAgent === 'claude') {
    process.env.GLEAM_PHONE_AGENT = 'claude';
  }
}
await serve({ directory, keys: { key, PHONE }, listenHost: process.env.GLEAM_BIND });
const http = createServer((req, res) => res.writeHead(404).end());
const clients = new WebSocketServer({ noServer: true, perMessageDeflate: false });
http.on('upgrade', (request, stream, head) => {
  const path = request.url?.split('?')[0];
  if (request.headers.origin || (path !== '/codex' && !(anthropic && path === '/claude'))) {
    stream.destroy();
    return;
  }
  clients.handleUpgrade(request, stream, head, (client) =>
    clients.emit('connection', client, path),
  );
});
clients.on('connection', (client, path) => {
  if (path === '/claude') {
    const upstream = createConnection(claudePath);
    const lines = createInterface({ input: upstream });
    const close = () => {
      upstream.destroy();
      client.terminate();
    };
    client.on('error', close);
    client.on('close', () => upstream.destroy());
    upstream.on('close', () => client.terminate());
    upstream.on('error', close);
    lines.on('error', close);
    lines.on('line', (line) => client.send(line + '\n'));
    client.on('message', (data) => upstream.write(data));
    return;
  }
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
