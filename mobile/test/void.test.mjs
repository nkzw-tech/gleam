import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID, createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { DatabaseSync } from 'node:sqlite';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket from 'ws';
import { previewVersion } from '../../agent/visual.ts';
import { appResponse, authorize } from '../cloud.mjs';
import { job, registerMachine, setup } from '../platform.mjs';

const source = join(import.meta.dirname, '..');
function folder(t) {
  const dir = mkdtempSync(join(tmpdir(), 'gleam-host-'));
  t.after(() => rmSync(dir, { force: true, recursive: true }));
  return dir;
}

void test('joining a machine selects the local provider profile and stores only the scoped credential', (t) => {
  const home = folder(t);
  const script = `
    import assert from 'node:assert/strict';
    import {readFileSync, statSync, unlinkSync} from 'node:fs';
    import {join} from 'node:path';
    import {configured, joinMachine, job} from './platform.mjs';
    import {currentAgent, personalRelay, agentHome} from './registry.mjs';
    const token = 'm1_' + '4'.repeat(64);
    const packet = JSON.stringify({machine:'studio',origin:'https://host.example.org',token});
    await assert.rejects(joinMachine(packet, async () => ({agent:'primary'})));
    assert.equal(configured(),null);
    await joinMachine(packet, async (config, {action,args}) => {
      assert.equal(config.keys.MACHINE, token);
      assert.equal(action,'device');
      assert.deepEqual(args,{agent:'studio',operation:'verify'});
      return {agent:'studio'};
    });
    const profile = configured();
    assert.deepEqual(profile.keys, { MACHINE:token });
    assert.equal(statSync(join(profile.directory, 'credentials.json')).mode & 0o777, 0o600);
    assert.ok(!readFileSync(join(process.env.GLEAM_CLI_HOME,'platform.local.json'),'utf8').includes(token));
    // Simulate a process exit after persisting credentials but before activating the profile.
    unlinkSync(join(process.env.GLEAM_CLI_HOME,'platform.local.json'));
    const verify=async()=>({agent:'studio'});
    await assert.rejects(joinMachine(packet.replace(token,'m1_'+'6'.repeat(64)),verify),/different relay/);
    assert.equal(configured(),null);
    await joinMachine(packet,verify);
    assert.deepEqual(configured().keys,profile.keys);
    assert.equal(currentAgent(),'studio');
    assert.ok(personalRelay());
    assert.equal(agentHome(profile.directory),join(profile.directory,'agents','studio'));
    await assert.rejects(joinMachine(packet), /existing relay/);
    await assert.rejects(job(profile,{action:'publish',args:{agent:'studio'}}), /original Mac/);
  `;
  execFileSync(process.execPath, ['--input-type=module', '--eval', script], {
    cwd: source,
    env: { GLEAM_CLI_HOME: home, HOME: home, PATH: process.env.PATH },
  });
});

void test('setup selects an existing Void platform and sends only service tokens via stdin', async (t) => {
  const cwd = folder(t);
  mkdirSync(join(cwd, '.void'));
  const options = {
    app: ['snow=snow-app'],
    origin: 'https://gleam.example.org',
    platform: 'platform.example.org',
    project: 'gleam',
    yes: true,
  };
  const saved = process.env.VOID_API_URL;
  delete process.env.VOID_API_URL;
  t.after(() => {
    if (saved) {
      process.env.VOID_API_URL = saved;
    }
  });
  let commands = [];
  const execute = (args, { bindings, input, platform }) => {
    commands.push({ args, input });
    assert.equal(platform, 'https://platform.example.org');
    if (args[0] === 'project') {
      writeFileSync(
        join(cwd, '.void/project.json'),
        JSON.stringify({ platformUrl: platform, projectId: 'id', slug: 'gleam' }),
      );
    }
    if (bindings) {
      assert.deepEqual(JSON.parse(readFileSync(bindings)), { snow: { project: 'snow-app' } });
    }
  };
  const home = join(cwd, 'home');
  const cfg = await setup(options, { cwd, execute, home });
  assert.deepEqual(
    commands.map((x) => x.args[0]),
    ['connect', 'project', 'secret', 'secret', 'secret', 'deploy'],
  );
  assert.deepEqual(commands.at(-1).args, ['deploy', '--platform', 'void', '--project', 'gleam']);
  const tokens = commands.filter((x) => x.input).map((x) => x.input);
  assert.equal(new Set(tokens).size, 3);
  for (const token of tokens) {
    assert(token.length >= 32);
    assert(!JSON.stringify(cfg).includes(token));
  }
  const { readdirSync } = await import('node:fs');
  const path = join(home, readdirSync(home)[0], 'credentials.json');
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert(!JSON.stringify(commands).includes(JSON.parse(readFileSync(path)).key));
  commands = [];
  await setup({ yes: true }, { cwd, execute, home });
  assert.deepEqual(
    commands.filter((x) => x.input).map((x) => x.input),
    tokens,
  );
  await assert.rejects(
    setup({ ...options, platform: 'http://other.example.org' }, { cwd, execute, home }),
    /HTTPS/,
  );
  await assert.rejects(
    setup({ ...options, origin: 'https://other.example.org' }, { cwd, execute, home }),
    /different Gleam/,
  );
});

const call = () => new Response(null, { status: 302 });
void test('missing credentials fail closed and app calls never follow redirects or opaque paths', async () => {
  assert.throws(
    () => authorize(new Request('https://example.org/v1/catalog'), {}),
    /not configured/,
  );

  await assert.rejects(appResponse(call, 'snow', '/api/forecast'), /redirect/);
  for (const path of [
    '//example.org/api',
    '/api/../secret',
    '/api/%2e%2e/foo',
    '/api/a%2fb',
    '/api/%252e',
    String.raw`/api/\x`,
  ]) {
    await assert.rejects(appResponse(call, 'snow', path), /Invalid/);
  }
});

async function dev(t, cwd, env) {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  server.close();
  symlinkSync(join(source, 'node_modules'), join(cwd, 'node_modules'), 'dir');
  for (const file of ['package.json', 'vite.config.ts', 'tsconfig.json']) {
    cpSync(join(source, file), join(cwd, file));
  }
  const child = spawn(
    join(source, 'node_modules/.bin/vp'),
    ['dev', '--host', '127.0.0.1', '--port', String(port), '--strictPort'],
    {
      cwd,
      env: {
        CI: '1',
        GLEAM_TEST_CACHE: join(cwd, '.cache'),
        HOME: cwd,
        PATH: process.env.PATH,
        TMPDIR: tmpdir(),
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  let logs = '';
  for (const pipe of [child.stdout, child.stderr]) {
    pipe.on('data', (bytes) => (logs += bytes));
  }
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill();
      await once(child, 'close');
    }
  });
  const url = 'http://127.0.0.1:' + port;
  for (let i = 0; i < 100 && child.exitCode === null; i++) {
    try {
      await fetch(url + '/v1/catalog');
      return url;
    } catch {
      await wait(100);
    }
  }
  throw Error(logs.slice(0, 1400));
}

void test(
  'two local Void workers serve a private catalog, app calls, receipts and chat',
  { timeout: 45_000 },
  async (t) => {
    const app = folder(t);
    mkdirSync(join(app, 'routes/api'), { recursive: true });
    writeFileSync(join(app, 'void.config.ts'), 'export default {callers:{gleam:"gleam"}};');
    writeFileSync(
      join(app, 'routes/api/forecast.ts'),
      `
 import {defineHandler,getAccessIdentity} from "void";
 export const allowApps=["gleam"];
 export const GET=defineHandler(c=>c.json({day:c.req.query("day"),email:getAccessIdentity(c.req.raw)?.email,token:c.req.header("authorization")??null}));
 `,
    );
    writeFileSync(
      join(app, 'routes/api/private.ts'),
      'import {defineHandler} from "void";export const GET=defineHandler(c=>c.text("private"));',
    );
    const upstream = await dev(t, app, {});
    const cwd = folder(t);
    for (const file of [
      'routes',
      'durable-objects',
      'catalog.mjs',
      'cloud.mjs',
      'phone.mjs',
      'env.ts',
      'void.config.ts',
      'void.lock.json',
    ]) {
      cpSync(join(source, file), join(cwd, file), { recursive: true });
    }
    const apps = { snow: { project: 'snow-app' } };
    writeFileSync(join(cwd, 'platform.local.json'), JSON.stringify({ apps }));
    const keys = {
      PHONE: randomBytes(32).toString('hex'),
      PUBLISH: randomBytes(32).toString('hex'),
      RELAY: randomBytes(32).toString('hex'),
    };
    writeFileSync(
      join(cwd, '.env'),
      Object.entries(keys)
        .map(([name, key]) => 'GLEAM_' + name + '_TOKEN=' + key)
        .join('\n'),
    );
    const origin = await dev(t, cwd, {
      VOID_APP_SNOW_URL: upstream,
      VOID_DEV_ACCESS_EMAIL: 'person@example.org',
      VOID_PROJECT: 'gleam',
    });
    const cfg = { apps, directory: cwd, keys, origin };
    const request = (path, body, key = keys.PHONE, headers = {}) =>
      fetch(origin + '/v1/' + path, {
        body: body ? JSON.stringify(body) : undefined,
        headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', ...headers },
        method: body ? 'POST' : 'GET',
      });
    assert.equal((await request('catalog', null, keys.PUBLISH)).status, 401);
    assert.equal((await request('manage', { action: 'list' })).status, 401);
    assert.equal((await request('relay')).status, 401);
    const token = 'g1_' + randomBytes(32).toString('hex');
    const id = createHash('sha256').update(token).digest('hex');
    const manage = (operation) =>
      job(cfg, { action: 'device', args: { id, mode: 'read', operation } });
    await manage('invite');
    const claim = randomBytes(72).toString('base64');
    assert.equal((await request('pair', { claim, id }, '')).status, 200);
    assert.equal((await manage('inspect')).claim, claim);
    assert.equal((await request('catalog', null, token)).status, 401);
    await manage('register');
    assert.equal((await request('catalog', null, token)).status, 200);
    assert.equal((await request('messages', {}, token)).status, 403);
    assert.equal((await request('manage', { action: 'list' }, token)).status, 403);
    await manage('unpair');
    assert.equal((await request('catalog', null, token)).status, 401);
    const icon = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+rZ9kAAAAASUVORK5CYII=',
      'base64',
    );
    const args = {
      artwork: icon,
      cover: icon.toString('base64'),
      files: { 'index.html': 'aGk=' },
      icon: 'mountain',
      id: 'sample',
      kind: 'web',
      pinned: true,
      subtitle: '',
      title: 'Forecast',
      upstream: 'snow',
    };
    const item = await job(cfg, { action: 'publish', args });
    const path = 'items/sample/' + item.revision + '/';
    assert.deepEqual(await (await request(path + 'bundle')).json(), { files: args.files });
    for (const asset of ['cover', 'icon']) {
      assert.deepEqual(Buffer.from(await (await request(path + asset)).arrayBuffer()), icon);
    }
    assert.equal((await (await request('catalog')).json()).items[0].artwork.length, 64);
    assert.deepEqual(await (await request(path + 'api/forecast?day=3')).json(), {
      day: '3',
      email: 'person@example.org',
      token: null,
    });
    assert.equal((await request(path + 'api/private')).status, 502);
    assert.equal((await request(path + 'archive', {})).status, 200);
    assert.equal((await request(path + 'api/forecast')).status, 410);
    assert.equal((await request(path + 'restore', {})).status, 200);
    const sealed = randomBytes(48).toString('base64');
    const submit = () => request('messages', { sealed });
    const receipt = (await (await submit()).json()).receipt;
    assert(receipt);
    assert.equal((await (await submit()).json()).receipt, receipt);
    assert.equal((await request('chat', { sealed })).status, 503);
    const socket = new WebSocket(origin + '/v1/relay', {
      headers: { authorization: 'Bearer ' + keys.RELAY },
    });
    t.after(() => socket.terminate());
    const receive = async () => JSON.parse((await once(socket, 'message'))[0]);
    assert.equal((await receive())[0].receipt, receipt);
    await manage('register');
    const machine = await registerMachine(cfg, 'mini');
    assert.deepEqual(await registerMachine(cfg, 'mini'), machine);
    await assert.rejects(
      registerMachine({ ...cfg, directory: folder(t) }, 'mini'),
      /already registered/,
    );
    const direct = { keys: { MACHINE: machine.token }, machine: 'mini', origin };
    const scoped = (operation, id) =>
      job(direct, {
        action: 'device',
        args: { agent: 'mini', id, mode: 'control', operation },
      });
    assert.equal((await scoped('verify')).agent, 'mini');
    const machineToken = 'g1_' + randomBytes(32).toString('hex');
    const machineId = createHash('sha256').update(machineToken).digest('hex');
    await assert.rejects(scoped('inspect', id), /Invitation expired/);
    await assert.rejects(scoped('cancel', id), /Invitation expired/);
    assert.equal((await manage('inspect')).claim, claim);
    await scoped('invite', machineId);
    assert.equal((await request('pair', { claim, id: machineId }, '')).status, 200);
    assert.equal((await scoped('inspect', machineId)).claim, claim);
    await scoped('cancel', machineId);
    await scoped('register', machineId);
    const directSocket = new WebSocket(origin + '/v1/relay', {
      headers: { authorization: 'Bearer ' + machine.token },
    });
    t.after(() => directSocket.terminate());
    assert.deepEqual(JSON.parse((await once(directSocket, 'message'))[0]), []);
    const denied = (action, args) => request('manage', { action, args }, machine.token);
    assert.equal((await denied('scope', { operation: 'agent' })).status, 403);
    assert.equal(
      (await denied('agent-v1/device', { agent: 'primary', id, operation: 'unpair' })).status,
      401,
    );
    assert.equal(
      (await denied('agent-v1/device', { agent: 'mini', id, operation: 'unpair' })).status,
      200,
    );
    assert.equal((await request('catalog', null, token)).status, 200);
    const machineCatalog = await request('catalog', null, machineToken, {
      'x-gleam-context-version': '1',
    });
    assert.equal((await machineCatalog.json()).context.agent, 'mini');
    assert.equal((await (await request('threads', null, machineToken)).json()).relayOnline, true);
    const previewSource = { id: '1'.repeat(64), version: '2'.repeat(64) };
    const snapshot = {
      agent: 'mini',
      files: {
        'gleam.json': Buffer.from(JSON.stringify({ source: previewSource })).toString('base64'),
        'index.html': Buffer.from('<h1>App</h1>').toString('base64'),
      },
      icon: 'sun',
      id: 'chat-' + previewSource.id.slice(0, 24),
      kind: 'web',
      pinned: false,
      subtitle: '',
      title: 'My preview',
    };
    const publishSnapshot = (args) => job(direct, { action: 'snapshot', args });
    const snapshotRequest = (agent, secret) =>
      fetch(origin + '/v1/snapshot/' + '3'.repeat(64), {
        body: snapshot.files['index.html'],
        headers: {
          authorization: 'Bearer ' + secret,
          'x-gleam-snapshot': Buffer.from(
            JSON.stringify({
              agent,
              icon: snapshot.icon,
              source: previewSource,
              title: snapshot.title,
            }),
          ).toString('base64'),
        },
        method: 'PUT',
      });
    assert.equal((await snapshotRequest('other', machine.token)).status, 401);
    assert.equal((await snapshotRequest('primary', machine.token)).status, 400);
    assert.equal((await snapshotRequest('mini', 'm1_' + '5'.repeat(64))).status, 401);
    assert.equal((await snapshotRequest('mini', machineToken)).status, 403);
    const preview = await publishSnapshot(snapshot);
    assert.equal(preview.id, snapshot.id);
    assert.equal((await publishSnapshot(snapshot)).revision, preview.revision);
    const previewPath = 'items/' + preview.id + '/' + preview.revision + '/bundle';
    assert.deepEqual(
      (await (await request(previewPath, null, machineToken)).json()).files,
      snapshot.files,
    );
    assert.equal((await request(previewPath)).status, 404);
    const update = await publishSnapshot({
      ...snapshot,
      files: {
        ...snapshot.files,
        'index.html': Buffer.from('<p>' + 'a'.repeat(500_001) + '</p>').toString('base64'),
      },
    });
    assert.equal(update.id, preview.id);
    assert.notEqual(update.revision, preview.revision);
    assert.deepEqual(update.installation, preview.installation);
    assert.equal(
      (
        await (
          await request('catalog', null, machineToken, { 'x-gleam-context-version': '1' })
        ).json()
      ).items.length,
      1,
    );
    await assert.rejects(publishSnapshot({ ...snapshot, id: 'sample' }));
    await assert.rejects(publishSnapshot({ ...snapshot, upstream: 'snow' }));
    await assert.rejects(publishSnapshot({ ...snapshot, agent: 'primary' }));
    await assert.rejects(
      publishSnapshot({ ...snapshot, files: { ...snapshot.files, 'index.js': 'aGk=' } }),
    );
    assert.equal((await denied('agent-v1/snapshot', { ...snapshot })).status, 403);
    // Exercise the installed profile boundary as well as the host API. Only
    // the destination relay can map this revision back to the original chat.
    const home = folder(t);
    const profile = join(
      home,
      createHash('sha256')
        .update(JSON.stringify(['machine', 'mini', origin]))
        .digest('hex'),
    );
    mkdirSync(profile);
    writeFileSync(
      join(home, 'platform.local.json'),
      JSON.stringify({ machine: 'mini', origin, platform: 'machine', project: 'mini' }),
    );
    writeFileSync(join(profile, 'credentials.json'), JSON.stringify(direct.keys));
    mkdirSync(join(home, 'visualizations'));
    const html = join(home, 'visualizations', 'example.html');
    writeFileSync(html, '<title>My route</title>');
    const thread = randomUUID();
    const revision = previewVersion(statSync(html));
    const install = () =>
      JSON.parse(
        execFileSync(
          process.execPath,
          ['cli.mjs', 'publish', html, '--from-chat', '--version', revision, '--thread', thread],
          {
            cwd: source,
            encoding: 'utf8',
            env: {
              CODEX_HOME: home,
              GLEAM_CLI_HOME: home,
              GLEAM_VOID_HOME: home,
              HOME: home,
              PATH: process.env.PATH,
            },
            stdio: 'pipe',
            timeout: 10_000,
          },
        ),
      );
    const installed = install();
    const db = new DatabaseSync(join(profile, 'agents', 'mini', 'relay.sqlite'), {
      readOnly: true,
    });
    try {
      assert.equal(
        db
          .prepare('SELECT thread FROM routes WHERE id=? AND revision=?')
          .get(installed.id, installed.revision).thread,
        thread,
      );
    } finally {
      db.close();
    }
    writeFileSync(html, '<title>Changed</title>');
    assert.throws(install, /latest standalone HTML/);
    const machineFrame = once(directSocket, 'message');
    const machineChat = request('chat', { sealed }, machineToken);
    const directFrame = JSON.parse((await machineFrame)[0]);
    directSocket.send(JSON.stringify({ chat: directFrame.chat, sealed }));
    assert.deepEqual(await (await machineChat).json(), { sealed });
    // Replacing one relay must fail its own pending request, leave the
    // primary relay usable, and route subsequent work to the new socket.
    const interrupted = once(directSocket, 'message');
    const oldRequest = request('chat', { sealed }, machineToken);
    await interrupted;
    const replacement = new WebSocket(origin + '/v1/relay', {
      headers: { authorization: 'Bearer ' + machine.token },
    });
    t.after(() => replacement.terminate());
    assert.deepEqual(JSON.parse((await once(replacement, 'message'))[0]), []);
    assert.equal((await oldRequest).status, 503);
    const received = once(replacement, 'message');
    const newRequest = request('chat', { sealed }, machineToken);
    const packet = JSON.parse((await received)[0]);
    replacement.send(JSON.stringify({ chat: packet.chat, sealed }));
    assert.deepEqual(await (await newRequest).json(), { sealed });
    await scoped('unpair', machineId);
    assert.equal((await request('catalog', null, machineToken)).status, 401);
    const relay = 'r1_' + randomBytes(32).toString('hex');
    const agent = 'studio';
    await job(cfg, {
      action: 'scope',
      args: {
        id: agent,
        identity: 'other',
        operation: 'agent',
        relay: createHash('sha256').update(relay).digest('hex'),
        space: 'work',
      },
    });
    const secondToken = 'g1_' + randomBytes(32).toString('hex');
    await job(cfg, {
      action: 'device',
      args: {
        agent,
        id: createHash('sha256').update(secondToken).digest('hex'),
        mode: 'control',
        operation: 'register',
      },
    });
    const second = new WebSocket(origin + '/v1/relay', {
      headers: { authorization: 'Bearer ' + relay },
    });
    t.after(() => second.terminate());
    assert.deepEqual(JSON.parse((await once(second, 'message'))[0]), []);
    assert.equal(
      (await request(path + 'bundle', null, secondToken, { 'x-gleam-agent': 'primary' })).status,
      404,
    );
    const otherFrame = once(second, 'message');
    const otherChat = request('chat', { sealed }, secondToken);
    const other = JSON.parse((await otherFrame)[0]);
    second.send(JSON.stringify({ chat: other.chat, sealed }));
    assert.deepEqual(await (await otherChat).json(), { sealed });
    const next = receive();
    socket.send(JSON.stringify({ receipt, state: 'started' }));
    assert.deepEqual(await next, []);
    assert.deepEqual(await (await request('messages/' + receipt)).json(), {
      state: 'started',
    });
    const message = receive();
    const chat = request('chat', { sealed });
    const frame = await message;
    assert.equal(frame.sealed, sealed);
    socket.send(JSON.stringify({ chat: frame.chat, sealed }));
    assert.deepEqual(await (await chat).json(), { sealed });

    // The first update must be readable before the relay finishes the listen.
    const listening = receive();
    const live = request('chat', { sealed, stream: true });
    const ticket = await listening;
    assert.equal(ticket.stream, true);
    const last = randomBytes(48).toString('base64');
    socket.send(JSON.stringify({ chat: ticket.chat, more: true, sealed }));
    const response = await live;
    assert.equal(response.headers.get('content-type'), 'application/x-ndjson');
    // HTTP chunks may split a line. Require the first complete update before sending the last.
    const lines = createInterface({ input: Readable.fromWeb(response.body) })[
      Symbol.asyncIterator
    ]();
    assert.deepEqual(JSON.parse((await lines.next()).value), { sealed });
    socket.send(JSON.stringify({ chat: ticket.chat, sealed: last }));
    assert.deepEqual(JSON.parse((await lines.next()).value), { sealed: last });
    assert.ok((await lines.next()).done);
    const pending = receive();
    const sent = await (await request('messages', { sealed: last })).json();
    assert.equal((await pending)[0].receipt, sent.receipt);
    socket.terminate();
  },
);
