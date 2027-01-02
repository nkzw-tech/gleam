#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { machineId } from '../agent/machines.ts';
import {
  agentHome,
  hostAction,
  scopedAction,
  currentAgent,
  Registry,
  maxBundleBytes,
  maxRequestBytes,
} from './registry.mjs';
import { validAppThread } from './routes.mjs';

const help = `gleam setup [--mac] [--ios] [--host] [--skills]
gleam workspace pair|add
gleam install mac
gleam doctor
gleam install ios [--mode read|control] [--device <id>] [--team <id>] [--bundle <id>]
gleam update [--device <id>]
gleam skills
gleam relay register <machine> | ssh <machine> gleam relay join
gleam relay [install|status|remove] [--remote <ssh-host>]
gleam setup --local --origin <private HTTPS gateway>
gleam data <app> [--version <current> < change.json]
gleam setup [--platform <url> --origin <url> --project <slug> --yes] [--app <alias=slug>]
gleam login [--origin <url>]
gleam pair [device] [--access]
gleam devices [<id> --mode read|control]
gleam devices <id> --name <name>
gleam unpair <id>
gleam relay
gleam publish <file or folder> [--id <slug>] [--title <title>] [--kind web|native]
              [--subtitle <text>] [--icon <SF Symbol>] [--cover <image> | --screenshot]
              [--pinned] [--upstream <app.localhost or Void alias>] [--deploy] [--artwork <png>] [--thread <id>]
gleam list
Use --remote <ssh-host> for SSH or --local for the local catalog. Use --host to configure hosting and start the relay at login.`;

/** @type {Record<string,string>} */
const iconFor = {
  mockup: 'rectangle.on.rectangle',
  native: 'sparkles',
  report: 'chart.bar.fill',
  web: 'square.grid.2x2.fill',
};
/** @param {string} path */
function file(path, limit = maxBundleBytes) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.size > limit) {
    throw Error('Expected a regular file within the size limit: ' + path);
  }
  return readFileSync(path);
}

/** @param {string} path */
async function screenshot(path) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      deviceScaleFactor: 1.5,
      reducedMotion: 'reduce',
      viewport: { height: 510, width: 900 },
    });
    await page.route('**/*', (route) =>
      route.request().url().startsWith('file:') ? route.continue() : route.abort(),
    );
    await page.goto(pathToFileURL(path).href);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    return await page.screenshot({ animations: 'disabled', quality: 88, type: 'jpeg' });
  } finally {
    await browser.close();
  }
}

// The authenticated workspace worker already opened and verified the preview.
// No remote path is ever passed to local file or screenshot APIs.
/** @param {string} version */
async function readSnapshot(version) {
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > maxBundleBytes * 3) {
      throw Error('Snapshot too large.');
    }
    chunks.push(chunk);
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (
    !data ||
    typeof data.name !== 'string' ||
    data.name.includes('\0') ||
    !/^([^/\\]{1,255})\.html?$/i.test(data.name) ||
    typeof data.sourceID !== 'string' ||
    !/^[a-f0-9]{64}$/.test(data.sourceID) ||
    !version ||
    !/^[a-f0-9]{64}$/.test(version) ||
    data.version !== version ||
    typeof data.html !== 'string' ||
    !data.html ||
    Buffer.byteLength(data.html) > maxBundleBytes
  ) {
    throw Error('Reopen the latest preview before adding it to Apps.');
  }
  return {
    bytes: Buffer.from(data.html),
    name: String(data.name),
    source: { id: String(data.sourceID), version },
  };
}
/** @param {string} target @param {import('./contracts.ts').Options} values @param {Awaited<ReturnType<typeof readSnapshot>>} [remote] */
export async function pack(target, values, remote) {
  const agentThread = process.env.GLEAM_CLAUDE_THREAD_ID || process.env.CODEX_THREAD_ID;
  const thread = values.thread || agentThread;
  const path = remote ? remote.name : resolve(target);
  const preview =
    values['from-chat'] || (thread && /\.html?$/i.test(path))
      ? await import('./phone-links.mjs')
      : null;
  const fromChat = values['from-chat'] || preview?.previewRoot(path);
  if (fromChat && (!validAppThread(thread ?? '') || !!machineId(thread) !== !!remote)) {
    throw Error('Choose a conversation before adding an app.');
  }
  const snapshot =
    remote ??
    (fromChat && thread && preview
      ? await preview.appSnapshot(values['from-chat'] ? target : path, thread, values.version)
      : null);
  const isDir = !snapshot && lstatSync(path).isDirectory();
  const single = snapshot?.bytes ?? (isDir ? Buffer.alloc(0) : file(path));
  const html = !!snapshot || (!isDir && /^\.html?$/i.test(extname(path)));
  const kind = isDir || html ? 'web' : 'native';
  if ((!isDir && !html && extname(path) !== '.js') || (values.kind && values.kind !== kind)) {
    throw Error(
      'Publish a web build directory, a standalone HTML file or a native JavaScript bundle.',
    );
  }
  const id =
    values.id ||
    (snapshot ? 'chat-' + snapshot.source.id.slice(0, 24) : basename(path, extname(path)));
  const heading =
    html &&
    single
      .subarray(0, 16_384)
      .toString()
      .match(/<title[^>]*>([^<>]+)<\/title>/i)?.[1]
      ?.trim();
  const title = values.title || (heading || basename(path, extname(path))).slice(0, 120);
  const files = Object.create(null);
  if (isDir) {
    const assets = join(path, '.cloudflare/output/v1/workers/default/assets');
    const root = realpathSync(existsSync(assets) ? assets : path);
    if (!existsSync(join(root, 'index.html')) || existsSync(join(root, 'package.json'))) {
      throw Error('Select public assets containing index.html or build the Void project first.');
    }
    let size = 0;
    /** @param {string} dir @param {string} prefix */
    function visit(dir, prefix) {
      for (const item of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
        a.name.localeCompare(b.name),
      )) {
        if (
          item.name.startsWith('.') ||
          item.name.endsWith('.map') ||
          item.name === 'node_modules'
        ) {
          continue;
        }
        const name = prefix + item.name;
        const full = join(dir, item.name);
        if (item.isDirectory()) {
          visit(full, name + '/');
        } else {
          const bytes = file(full, maxBundleBytes - size);
          size += bytes.length;
          files[name] = bytes.toString('base64');
        }
      }
    }
    visit(root, '');
    if (files['gleam.json']) {
      const manifest = JSON.parse(Buffer.from(files['gleam.json'], 'base64').toString());
      if (
        (manifest.manifestVersion ?? 1) !== 1 ||
        (manifest.dataScope ?? 'private') !== 'private'
      ) {
        throw Error('Unsupported app manifest.');
      }
    }
  } else {
    files[kind === 'native' ? 'index.js' : 'index.html'] = single.toString('base64');
  }
  if (snapshot) {
    files['gleam.json'] = Buffer.from(JSON.stringify({ source: snapshot.source })).toString(
      'base64',
    );
  }
  if (values.screenshot && (values.cover || !html)) {
    throw Error('Use --screenshot for standalone HTML or --cover for an existing image.');
  }
  const cover = values.screenshot
    ? await screenshot(path)
    : values.cover
      ? file(values.cover, maxRequestBytes)
      : null;
  return {
    args: {
      cover: cover?.toString('base64'),
      dataScope: 'private',
      files,
      icon:
        values.icon ||
        iconFor[html ? (single.includes('nkzw-mockup-server') ? 'mockup' : 'report') : kind],
      id,
      kind,
      manifestVersion: 1,
      pinned: !!values.pinned,
      subtitle: values.subtitle || '',
      title,
      upstream: values.upstream,
    },
    // Hosted agents publish standalone HTML directly from their container.
    sourceThread: snapshot
      ? thread
      : html && process.env.GLEAM_RUNNER_ROOT
        ? agentThread
        : undefined,
  };
}

/** @param {import('./contracts.ts').Job} options */
function run({ action, args }) {
  action = hostAction(action);
  const db = new Registry().forAgent(args.agent ?? 'primary');
  try {
    if (action === 'scope') {
      return db.manageScope(args);
    }
    if (action === 'device') {
      return db.pairing(args.operation || '', args);
    }
    switch (action) {
      case 'publish':
        return db.publish(args);
      case 'list':
        return db.catalog();
      default:
        throw Error(help);
    }
  } finally {
    db.close();
  }
}

/** @param {string} host @param {import('./contracts.ts').Job} job */
function remote(host, job) {
  if (!/^[\w][\w.@-]*$/.test(host)) {
    throw Error('Use a trusted SSH hostname.');
  }
  return new Promise((ok, fail) => {
    const child = spawn(
      'ssh',
      [
        '-o',
        'BatchMode=yes',
        '-o',
        'ConnectTimeout=10',
        host,
        'env PATH=/opt/homebrew/bin:$PATH node ~/Projects/gleam/mobile/cli.mjs --stdio',
      ],
      { stdio: ['pipe', 'pipe', 'inherit'] },
    );
    /** @type {Buffer[]} */
    const out = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.on('error', fail);
    child.on('close', (code) => {
      if (code !== 0) {
        return fail(Error('SSH operation failed (' + code + ').'));
      }
      try {
        ok(JSON.parse(Buffer.concat(out).toString('utf8')));
      } catch {
        fail(Error('Invalid response from Gleam host.'));
      }
    });
    child.stdin.on('error', fail);
    child.stdin.end(JSON.stringify({ ...job, action: scopedAction(job.action, job.args.agent) }));
  });
}

async function main() {
  process.umask(0o077);
  if (process.argv[2] === 'workspace') {
    const entry = existsSync(join(import.meta.dirname, 'workspaceHost.mjs'))
      ? './workspaceHost.mjs'
      : '../dist/workspaceHost.mjs';
    await import(entry);
    return;
  }
  if (process.argv[2] === '--stdio') {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(chunk);
    }
    console.log(JSON.stringify(run(JSON.parse(Buffer.concat(chunks).toString('utf8')))));
    return;
  }
  const { choices, desktopOnly, mac, managed, offerTool, skills } = await import('./parts.mjs');
  const argsForCLI = await choices(process.argv.slice(2));
  if (desktopOnly(argsForCLI)) {
    return mac(false, !argsForCLI.includes('--yes'));
  }
  const string = /** @type {const} */ ({ type: 'string' });
  const boolean = /** @type {const} */ ({ type: 'boolean' });
  const {
    positionals: [action, target, ...extra],
    values: v,
  } = parseArgs({
    allowPositionals: true,
    args: argsForCLI,
    options: {
      access: boolean,
      app: { multiple: true, type: 'string' },
      artwork: string,
      bundle: string,
      cover: string,
      deploy: boolean,
      device: string,
      'from-chat': boolean,
      help: boolean,
      host: boolean,
      icon: string,
      id: string,
      ios: boolean,
      kind: string,
      local: boolean,
      mac: boolean,
      mode: string,
      name: string,
      origin: string,
      pairing: string,
      pinned: boolean,
      platform: string,
      project: string,
      remote: string,
      screenshot: boolean,
      skills: boolean,
      snapshot: boolean,
      subtitle: string,
      team: string,
      thread: string,
      title: string,
      upstream: string,
      version: { type: 'string' },
      yes: boolean,
    },
  });
  if (!action || v.help) {
    return console.log(help);
  }
  if (action === 'data') {
    return (await import('./app-data.mjs')).dataCommand(
      agentHome(
        (await import('./platform.mjs')).configured()?.directory ??
          process.env.GLEAM_RELAY_HOME ??
          join(homedir(), '.gleam-mobile'),
      ),
      target,
      v.version,
    );
  }
  const platform = await import('./platform.mjs');
  const installer = await import('./install.mjs');
  if (action === 'skills') {
    return skills();
  }
  if (action === 'doctor') {
    return installer.doctor(platform.configured(), v.remote || process.env.GLEAM_REMOTE);
  }
  const parts = v.mac || v.host || v.ios || v.skills;
  if (parts && (action !== 'setup' || target)) {
    throw Error(help);
  }
  if (action === 'setup' && !target) {
    const hostOptions = v.platform || v.origin || v.local || v.project || v.app;
    if (parts && !v.host && !v.ios && hostOptions) {
      throw Error('Select --host to configure hosting.');
    }
    if (v.mac) {
      await mac(false, !v.yes);
    }
    if (v.skills) {
      skills();
    }
    if (parts && !v.host && !v.ios) {
      return;
    }
    const prior = platform.configured();
    if (v.ios && !v.host && !hostOptions) {
      if (prior) {
        return installer.install(prior, v);
      }
      if (
        v.yes ||
        !(await installer.ask('The device needs a host. Set one up and run the relay at login?'))
      ) {
        throw Error('Configure a host with gleam setup --host first.');
      }
      v.host = true;
    }
    if (v.host && !v.mac && !v.yes) {
      await offerTool('codex');
    }
    const local =
      v.local ||
      prior?.local ||
      (!prior && !v.platform && !v.yes && process.stdin.isTTY && (await installer.chooseLocal()));
    if (local) {
      if (v.platform || v.app) {
        throw Error('Choose a local gateway or a Void platform.');
      }
      const address =
        v.origin ||
        prior?.origin ||
        (!v.yes && process.stdin.isTTY && (await installer.askOrigin()));
      if (typeof address !== 'string' || !address) {
        throw Error('Provide --origin with your private HTTPS gateway.');
      }
      platform.localSetup(address);
    } else {
      await platform.setup(v);
    }
    const config = platform.configured();
    if (!config) {
      throw Error('Setup did not produce a host configuration.');
    }
    console.log('Configured ' + config.origin);
    if (!local && !v.yes && (await installer.ask('Sign in to Cloudflare Access for this app?'))) {
      await offerTool('cloudflared');
      (await import('./access.mjs')).login(config.origin);
    }
    if (!parts && !v.yes && (await installer.ask('Link the Gleam and Apollo skills in Codex?'))) {
      skills();
    }
    if (
      v.host ||
      (!parts &&
        !v.yes &&
        (await installer.ask(
          'Run the Mac relay at login and allow paired messages to reach Codex?',
        )))
    ) {
      installer.service('install');
    }
    if (
      v.ios ||
      (!parts && !v.yes && (await installer.ask('Build and install Gleam on an iPhone or iPad?')))
    ) {
      await installer.install(config, v);
    }
    return;
  }
  if (action === 'update') {
    if (target || v.remote || v.local) {
      throw Error('Use gleam update without a target.');
    }
    const desktop = managed('mac');
    const links = managed('skills');
    if (desktop) {
      await mac(true);
    }
    if (links) {
      skills();
    }
    const config = platform.configured();
    if (
      config &&
      !config.local &&
      !config.machine &&
      !v.yes &&
      (await installer.ask(
        'Refresh Gleam secrets and redeploy ' + config.project + ' at ' + config.origin + '?',
      ))
    ) {
      await platform.setup({ yes: true });
    }
    const relay = installer.updateRelay();
    if (installer.hasDevices()) {
      if (!config) {
        throw Error('Run gleam setup --host first.');
      }
      return installer.updateDevices(config, v);
    }
    if (!desktop && !links && !relay && !config) {
      throw Error('Run gleam setup first.');
    }
    return;
  }
  if (v.local && v.remote) {
    throw Error('Choose --local or --remote.');
  }
  const host = v.local ? undefined : v.remote || process.env.GLEAM_REMOTE;
  const selected = host || v.local ? null : platform.configured();
  const cloud = selected?.local ? null : selected;
  if (selected?.local) {
    process.env.GLEAM_HOME = selected.directory;
    process.env.GLEAM_RELAY_HOME = selected.directory;
  }
  if (action === 'relay' && target === 'register') {
    if (
      !cloud ||
      !extra[0] ||
      extra.length !== 1 ||
      process.stdout.isTTY ||
      currentAgent() !== 'primary'
    ) {
      throw Error('Pipe gleam relay register <machine> to gleam relay join on the other Mac.');
    }
    const packet = await platform.registerMachine(cloud, extra[0]);
    process.stdout.write(JSON.stringify(packet) + '\n');
    return;
  }
  if (action === 'relay' && target === 'join') {
    if (selected || host || v.local || extra.length || process.stdin.isTTY) {
      throw Error('Pipe a machine registration to an unconfigured relay.');
    }
    let packet = '';
    for await (const chunk of process.stdin) {
      packet += chunk;
      if (packet.length > 4096) {
        throw Error('Invalid machine registration.');
      }
    }
    await platform.joinMachine(packet);
    console.log('Run gleam relay install and gleam pair on this Mac.');
    return;
  }
  if (action === 'devices' || action === 'unpair' || (action === 'pair' && !target)) {
    const { interactive, pairing } = await import('./devices.mjs');
    const directory = agentHome(selected?.directory || join(homedir(), '.gleam-mobile'));
    if (!host && !selected) {
      throw Error('Configure a host before pairing.');
    }
    let origin = selected?.origin || v.origin || process.env.GLEAM_SERVER;
    if (!origin && host && action === 'pair') {
      if (!/^[\w][\w.@-]*$/.test(host)) {
        throw Error('Invalid SSH host.');
      }
      const status = JSON.parse(
        execFileSync('ssh', ['-o', 'BatchMode=yes', host, 'tailscale status --json'], {
          encoding: 'utf8',
          timeout: 10_000,
        }),
      );
      origin = 'https://' + status.Self.DNSName.replace(/\.$/, '') + ':8443';
    }
    /** @type {import('./devices.mjs').Manage} */
    const manage = async (operation, id, mode) => {
      const job = { action: 'device', args: { agent: currentAgent(), id, mode, operation } };
      return cloud ? platform.job(cloud, job) : host ? remote(host, job) : run(job);
    };
    const url = origin ? platform.origin(origin) : '';
    if (action === 'devices' && !target && !v.pairing && process.stdout.isTTY) {
      const { devices = [] } = await pairing(directory, url, manage, 'list');
      console.log(
        devices.map((d) => d.name + ' · ' + d.mode + '\n' + d.id).join('\n') ||
          'No individually paired devices.',
      );
      return;
    }
    if (action === 'pair' && !v.pairing) {
      return interactive(directory, url, manage);
    }
    const op =
      action === 'unpair'
        ? 'remove'
        : action === 'devices'
          ? target
            ? v.name !== undefined
              ? 'rename'
              : 'permissions'
            : 'list'
          : v.pairing;
    if ((op === 'remove' && !target && !v.id) || (op === 'permissions' && !v.mode)) {
      throw Error('Provide a device ID and the requested permission.');
    }
    console.log(
      JSON.stringify(
        await pairing(directory, url, manage, op || 'list', target || v.id, v.mode, v.name),
      ),
    );
    return;
  }
  if (['login', 'relay', 'pair', 'install'].includes(action)) {
    if (action === 'relay' && target && currentAgent() !== 'primary' && !selected?.machine) {
      throw Error('Run secondary agents in the foreground.');
    }
    if (action === 'relay' && target && target !== 'install') {
      return installer.service(target);
    }
    if (action === 'relay' && host) {
      if (!/^[\w][\w.@-]*$/.test(host)) {
        throw Error('Use a trusted SSH hostname.');
      }
      if (target) {
        return installer.service(target, host);
      }
      return (await import('./relay.mjs')).sshRelay(host);
    }
    if (action === 'login' && !selected && v.origin) {
      return (await import('./access.mjs')).login(platform.origin(v.origin));
    }
    if (!selected) {
      throw Error('Run gleam setup first and unset GLEAM_REMOTE.');
    }
    if (action === 'install' && target !== 'ios') {
      throw Error('Use gleam install mac or gleam install ios.');
    }
    if (action === 'install') {
      return installer.install(selected, v);
    }
    if (action === 'login') {
      return (await import('./access.mjs')).login(selected.origin);
    }
    if (action === 'pair') {
      return installer.pairInstalled(selected, target, v);
    }
    if (target) {
      return installer.service(target);
    }
    if (selected.local) {
      return (await import('./local.mjs')).serve(selected);
    }
    return (await import('./websocket.mjs')).relay(selected);
  }
  if (v.deploy && (!cloud || action !== 'publish' || !target || !v.upstream || extra.length)) {
    throw Error('Use publish <Void app> --upstream <alias> --deploy with a configured platform.');
  }
  if (v.deploy && cloud) {
    platform.deployApp(target, v.upstream, cloud);
  }
  if (
    extra.length ||
    !['publish', 'list'].includes(action) ||
    (v.snapshot
      ? !!target ||
        action !== 'publish' ||
        !v['from-chat'] ||
        !v.thread ||
        !v.version ||
        v.screenshot ||
        v.cover ||
        v.artwork ||
        v.upstream ||
        v.id ||
        process.stdin.isTTY
      : !!target !== (action === 'publish'))
  ) {
    throw Error(help);
  }
  const { args, sourceThread } =
    action === 'publish'
      ? await pack(target ?? '', v, v.snapshot ? await readSnapshot(v.version ?? '') : undefined)
      : { args: {}, sourceThread: undefined };
  if (v.artwork) {
    if (!cloud || !('kind' in args) || !['web', 'native'].includes(args.kind)) {
      throw Error('Choose a Void-hosted app for --artwork.');
    }
    const bytes = file(v.artwork, 256 * 1024);
    if (
      bytes.length < 24 ||
      bytes.readUInt32BE(0) !== 0x89_50_4e_47 ||
      bytes.readUInt32BE(16) !== bytes.readUInt32BE(20) ||
      bytes.readUInt32BE(16) > 1024
    ) {
      throw Error('Use a square PNG up to 1024 pixels.');
    }
    Object.assign(args, { artwork: bytes });
  }
  Object.assign(args, { agent: currentAgent() });
  const result = cloud
    ? await platform.job(cloud, {
        action: cloud.machine && action === 'publish' && sourceThread ? 'snapshot' : action,
        args,
      })
    : host
      ? await remote(host, { action, args })
      : run({ action, args });
  // Only the paired relay needs to know which conversation owns the app.
  if (sourceThread) {
    const { Routes } = await import('./routes.mjs');
    const routes = new Routes(selected?.directory);
    try {
      if (!routes.register(result, sourceThread)) {
        throw Error('Could not link the app to its conversation.');
      }
    } finally {
      routes.close();
    }
  }
  console.log(JSON.stringify(result, null, 2));
}
if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(Error.isError(error) ? error.message : String(error));
    process.exitCode = 1;
  }
}
