#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import {
  agentHome,
  hostAction,
  scopedAction,
  currentAgent,
  Registry,
  maxBundleBytes,
  maxFeedbackBytes,
} from './registry.mjs';

const help = `gleam setup [--mac] [--ios] [--host] [--skills]
gleam install mac
gleam doctor
gleam install ios [--mode read|control] [--device <id>] [--team <id>] [--bundle <id>]
gleam update [--device <id>]
gleam skills
gleam relay [install|status|remove] [--remote <ssh-host>]
gleam setup --local --origin <private HTTPS gateway>
gleam data <app> [--version <current> < change.json]
gleam setup [--platform <url> --origin <url> --project <slug> --yes] [--app <alias=slug>]
gleam login
gleam pair [device] [--access]
gleam devices [<id> --mode read|control]
gleam unpair <id>
gleam relay
gleam publish <file or folder> --id <slug> --title <title> [--kind web|native|mockup|report]
              [--subtitle <text>] [--icon <SF Symbol>] [--cover <image> | --screenshot]
              [--pinned] [--upstream <app.localhost or Void alias>] [--deploy] [--artwork <png>] [--thread <id>] [--seed <decisions.json>]
gleam list
gleam inbox [--thread <id>]
gleam feedback <id> [--revision <revision>] [--receipt <receipt>] [--draft]
               [--out <path> [--replace]]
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

/** @param {string} target @param {import('./contracts.ts').Options} values */
export async function pack(target, values) {
  const path = resolve(target);
  const isDir = lstatSync(path).isDirectory();
  const single = isDir ? Buffer.alloc(0) : file(path);
  const kind =
    values.kind ||
    (isDir
      ? 'web'
      : extname(path) === '.js'
        ? 'native'
        : single.includes('nkzw-mockup-server')
          ? 'mockup'
          : 'report');
  const id = values.id || basename(path, extname(path));
  const title = values.title || id;
  if (isDir !== (kind === 'web')) {
    throw Error('Provide a build directory for web or one standalone file for other kinds.');
  }
  if (kind === 'mockup' && !single.includes('nkzw-mockup-server')) {
    throw Error('Rebuild with an Apollo version that supports local mockup saves.');
  }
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
  if (values.screenshot && (values.cover || !['mockup', 'report'].includes(kind))) {
    throw Error('Use --screenshot for standalone HTML or --cover for an existing image.');
  }
  const cover = values.screenshot
    ? await screenshot(path)
    : values.cover
      ? file(values.cover, maxFeedbackBytes)
      : null;
  const seed = values.seed
    ? JSON.parse(file(values.seed, maxFeedbackBytes).toString('utf8'))
    : undefined;
  return {
    cover: cover?.toString('base64'),
    dataScope: 'private',
    files,
    icon: values.icon || iconFor[kind],
    id,
    kind,
    manifestVersion: 1,
    pinned: !!values.pinned,
    seed,
    subtitle: values.subtitle || '',
    thread: values.thread || process.env.GLEAM_CLAUDE_THREAD_ID || process.env.CODEX_THREAD_ID,
    title,
    upstream: values.upstream,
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
      case 'inbox':
        return db.inbox(args.thread);
      case 'feedback':
        return db.feedback(args);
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
      draft: boolean,
      help: boolean,
      host: boolean,
      icon: string,
      id: string,
      ios: boolean,
      kind: string,
      local: boolean,
      mac: boolean,
      mode: string,
      origin: string,
      out: string,
      pairing: string,
      pinned: boolean,
      platform: string,
      project: string,
      receipt: string,
      remote: string,
      replace: boolean,
      revision: string,
      screenshot: boolean,
      seed: string,
      skills: boolean,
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
            ? 'permissions'
            : 'list'
          : v.pairing;
    if ((op === 'remove' && !target && !v.id) || (op === 'permissions' && !v.mode)) {
      throw Error('Provide a device ID and the requested permission.');
    }
    console.log(
      JSON.stringify(await pairing(directory, url, manage, op || 'list', target || v.id, v.mode)),
    );
    return;
  }
  if (['login', 'relay', 'pair', 'install'].includes(action)) {
    if (action === 'relay' && target && currentAgent() !== 'primary') {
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
    !['publish', 'feedback', 'list', 'inbox'].includes(action) ||
    !!target !== ['publish', 'feedback'].includes(action) ||
    (v.out && action !== 'feedback')
  ) {
    throw Error(help);
  }
  const args =
    action === 'publish'
      ? await pack(target, v)
      : { draft: v.draft, id: target, receipt: v.receipt, revision: v.revision, thread: v.thread };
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
    ? await platform.job(cloud, { action, args })
    : host
      ? await remote(host, { action, args })
      : run({ action, args });
  if (
    'kind' in args &&
    (host || selected || process.env.GLEAM_RUNNER_ROOT) &&
    ['mockup', 'report'].includes(args.kind)
  ) {
    const { Routes } = await import('./routes.mjs');
    const routes = new Routes(cloud?.directory);
    try {
      if (
        !args.thread ||
        args.thread !== (process.env.GLEAM_CLAUDE_THREAD_ID || process.env.CODEX_THREAD_ID) ||
        !routes.register(result, args.thread)
      ) {
        console.error('This review has no linked chat. Submitted feedback stays in the inbox.');
      }
    } finally {
      routes.close();
    }
  }
  if (!v.out) {
    return console.log(JSON.stringify(result, null, 2));
  }
  if (!result) {
    throw Error('No matching feedback.');
  }
  const text = JSON.stringify(result, null, 2) + '\n';
  const destination = resolve(v.out);
  if (v.replace) {
    const temp = destination + '.' + randomUUID();
    writeFileSync(temp, text, { flag: 'wx' });
    renameSync(temp, destination);
  } else {
    writeFileSync(destination, text, { flag: 'wx' });
  }
  console.log('Saved ' + destination);
}
if (import.meta.main) {
  try {
    await main();
  } catch (error) {
    console.error(Error.isError(error) ? error.message : String(error));
    process.exitCode = 1;
  }
}
