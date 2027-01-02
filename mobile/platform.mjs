import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  linkSync,
  unlinkSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { confirm, isCancel, text } from '@voidzero-dev/vite-plus-prompts';
import { accessFetch, accessHeaders } from './access.mjs';
import { snapshotManifest, validateRelease, validID } from './catalog.mjs';
import { wired } from './devices.mjs';
import { agentHome, currentAgent, Registry, scopedAction, selectMachine } from './registry.mjs';

const root = import.meta.dirname;
const projectPattern = /^[a-z0-9][a-z0-9-]{0,62}$/;
const random = () => randomBytes(32).toString('base64url');
/** @param {string|Buffer} data */
const sha = (data) => createHash('sha256').update(data).digest('hex');
/** @param {string} path */
const read = (path) => JSON.parse(readFileSync(path, 'utf8'));
const configFile = join(process.env.GLEAM_CLI_HOME || root, 'platform.local.json');

/** @param {string} raw */
export function origin(raw) {
  const url = new URL(raw.includes('://') ? raw : 'https://' + raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== '/'
  ) {
    throw Error('Use an HTTPS origin without a path or credentials.');
  }
  return url.origin;
}

/** @param {string} command @param {string[]} args @param {{cwd?:string,env?:NodeJS.ProcessEnv,input?:string}} options */
function run(command, args, { cwd = root, env, input } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    input,
    stdio: [input ? 'pipe' : 'inherit', 'inherit', 'inherit'],
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    throw Error('Command failed: ' + args.slice(0, 2).join(' '));
  }
}

/** @param {string[]} args @param {{bindings?:string,cwd?:string,input?:string,platform:string}} options */
function invoke(args, { bindings, cwd = root, input, platform }) {
  run(join(root, 'node_modules/.bin/void'), args, {
    cwd,
    env: { ...process.env, GLEAM_BINDINGS: bindings, VOID_API_URL: platform },
    input,
  });
}

/** @param {string} cwd @param {string} platform @param {string|undefined} project */
function checkExisting(cwd, platform, project) {
  const path = join(cwd, '.void/project.json');
  if (!existsSync(path)) {
    return;
  }
  const link = read(path);
  if (
    link.platform === 'cloudflare' ||
    (link.platformUrl && origin(link.platformUrl) !== platform) ||
    (project && link.slug && link.slug !== project)
  ) {
    throw Error('This directory already targets another project. Use a separate checkout.');
  }
}

function localHome() {
  return process.env.GLEAM_VOID_HOME || join(homedir(), '.gleam-mobile', 'void');
}

/** @param {Omit<import('./contracts.ts').Host,'directory'|'keys'>} config */
function profile(config, home = localHome()) {
  const directory = join(
    home,
    sha(JSON.stringify([config.platform, config.project, config.origin])),
  );
  const keys = read(join(directory, 'credentials.json'));
  if (config.machine) {
    if (
      !validID.test(config.machine) ||
      config.machine === 'primary' ||
      !/^m1_[a-f0-9]{64}$/.test(keys.MACHINE)
    ) {
      throw Error('Invalid machine profile.');
    }
    selectMachine(config.machine);
  }
  return { ...config, directory, keys };
}

/** @param {string} raw */
export function localSetup(raw) {
  const host = origin(raw);
  if (existsSync(configFile)) {
    const config = configured();
    if (!config?.local || config.origin !== host) {
      throw Error('This installation is already configured for another host.');
    }
    return config;
  }
  const config = { apps: {}, local: true, origin: host, platform: 'loopback', project: 'local' };
  const directory = join(localHome(), sha(JSON.stringify([config.platform, config.project, host])));
  mkdirSync(directory, { mode: 0o700, recursive: true });
  const credentials = join(directory, 'credentials.json');
  if (!existsSync(credentials)) {
    writeFileSync(
      credentials,
      JSON.stringify({
        key: randomBytes(32).toString('base64'),
        PHONE: randomBytes(32).toString('base64url'),
      }),
      { flag: 'wx', mode: 0o600 },
    );
  }
  writeFileSync(configFile, JSON.stringify(config), { flag: 'wx', mode: 0o600 });
  return configured();
}
// A join can stop between credential verification and profile activation.
// Publish only complete files, and never replace a different registration.
/** @param {string} path @param {string} contents */
function createPrivateFile(path, contents) {
  const temp = path + '.' + random();
  writeFileSync(temp, contents, { flag: 'wx', mode: 0o600 });
  try {
    try {
      linkSync(temp, path);
    } catch (error) {
      if (!Error.isError(error) || !('code' in error) || error.code !== 'EEXIST') {
        throw error;
      }
    }
    return readFileSync(path, 'utf8');
  } finally {
    unlinkSync(temp);
  }
}

// Only transfer this packet over a private pipe. The receiving machine cannot
// administer the catalog, mint machines or access another relay’s phone bindings.
/** @param {import('./contracts.ts').Host} config @param {string} machine */
export async function registerMachine(config, machine, manage = job) {
  if (
    !validID.test(machine) ||
    machine === 'primary' ||
    config.machine ||
    config.local ||
    !config.keys.PUBLISH
  ) {
    throw Error('Register a new machine from the original Void host.');
  }
  // Retain the credential privately so an interrupted SSH pipe can be retried
  // without silently rebinding a machine already paired to another device.
  const dir = join(config.directory, 'machines');
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const file = join(dir, machine + '.token');
  const token = createPrivateFile(file, 'm1_' + randomBytes(32).toString('hex'));
  if (!/^m1_[0-9a-f]{64}$/.test(token)) {
    throw Error('Invalid machine credential.');
  }
  const result = await manage(config, {
    action: 'scope',
    args: {
      id: machine,
      operation: 'machine',
      relay: sha(token),
    },
  });
  if (result.agent !== machine) {
    throw Error('Check the host version before registering a machine.');
  }
  return { machine, origin: config.origin, token };
}

/** @param {string} packet */
export async function joinMachine(packet, manage = job) {
  if (existsSync(configFile) || process.env.GLEAM_AGENT || process.env.GLEAM_REMOTE) {
    throw Error('Join from a machine without an existing relay configuration.');
  }
  let input;
  try {
    input = JSON.parse(packet);
  } catch {
    throw Error('Invalid machine registration.');
  }
  const { machine, token } = input ?? {};
  if (
    typeof machine !== 'string' ||
    !validID.test(machine) ||
    machine === 'primary' ||
    typeof token !== 'string' ||
    !/^m1_[0-9a-f]{64}$/.test(token) ||
    typeof input.origin !== 'string'
  ) {
    throw Error('Invalid machine registration.');
  }
  const host = origin(input.origin);
  const config = { apps: {}, machine, origin: host, platform: 'machine', project: machine };
  const directory = join(localHome(), sha(JSON.stringify([config.platform, machine, host])));
  const keys = { MACHINE: token };
  const result = await manage(
    { ...config, directory, keys },
    {
      action: 'device',
      args: { agent: machine, operation: 'verify' },
    },
  );
  if (result.agent !== machine) {
    throw Error('The host did not recognize this machine.');
  }
  mkdirSync(directory, { mode: 0o700, recursive: true });
  mkdirSync(join(configFile, '..'), { mode: 0o700, recursive: true });
  const credentials = JSON.stringify(keys);
  if (
    createPrivateFile(join(directory, 'credentials.json'), credentials) !== credentials ||
    createPrivateFile(configFile, JSON.stringify(config)) !== JSON.stringify(config)
  ) {
    throw Error('A different relay registration already exists.');
  }
}

export function configured() {
  return existsSync(configFile) ? profile(read(configFile)) : null;
}

/** @param {string|undefined} value @param {string} message @param {string} placeholder */
async function ask(value, message, placeholder) {
  if (value) {
    return value;
  }
  if (!process.stdin.isTTY) {
    throw Error(message + ' is required.');
  }
  const answer = await text({
    message,
    placeholder,
    validate: (value) => (!value?.trim() ? 'Enter a value.' : undefined),
  });
  if (isCancel(answer)) {
    throw Error('Setup cancelled.');
  }
  return answer.trim();
}

/** @param {{origin?:string,platform?:string,project?:string,app?:string[],yes?:boolean}} options */
export async function setup(options, { cwd = root, execute = invoke, home = localHome() } = {}) {
  const file = cwd === root ? configFile : join(cwd, 'platform.local.json');
  const current = existsSync(file) ? read(file) : null;
  if (current?.machine) {
    throw Error('Run host setup on the original Mac.');
  }
  const platform = origin(
    await ask(options.platform || current?.platform, 'Void platform URL', 'platform.example.com'),
  );
  const project = options.project || current?.project;
  const explicitHost = options.origin ? origin(options.origin) : current?.origin;
  if (project && !projectPattern.test(project)) {
    throw Error('Invalid project slug.');
  }
  if (process.env.VOID_API_URL && origin(process.env.VOID_API_URL) !== platform) {
    throw Error('VOID_API_URL points to another platform.');
  }
  if (
    current &&
    (platform !== current.platform ||
      explicitHost !== current.origin ||
      project !== current.project)
  ) {
    throw Error('This checkout is already configured for a different Gleam host.');
  }
  if (!project && (!process.stdin.isTTY || options.yes)) {
    throw Error('Supply an existing --project or run interactive setup.');
  }
  const apps = { ...current?.apps };
  for (const binding of options.app ?? []) {
    const [name, slug, ...extra] = binding.split('=');
    if (
      !validID.test(name) ||
      name === 'constructor' ||
      !projectPattern.test(slug || '') ||
      extra.length
    ) {
      throw Error('Use --app alias=project-slug.');
    }
    apps[name] = { project: slug };
  }
  checkExisting(cwd, platform, project);
  if (!options.yes && !process.stdin.isTTY) {
    throw Error('Use --yes to deploy Gleam.');
  }
  /** @param {string[]} args @param {string} [input] */
  const command = (args, input) => execute(args, { cwd, input, platform });
  command(['connect', platform]);
  command(['project', 'link', ...(project ? [project] : [])]);
  const link = read(join(cwd, '.void/project.json'));
  if (
    !projectPattern.test(link.slug || '') ||
    !link.projectId ||
    !link.platformUrl ||
    origin(link.platformUrl) !== platform ||
    (project && link.slug !== project)
  ) {
    throw Error('Void linked a different project. No secrets were sent.');
  }
  const host =
    explicitHost ||
    (link.applicationDomain && !link.applicationDomain.endsWith('.workers.dev')
      ? origin(link.slug + '.' + link.applicationDomain)
      : origin(await ask(undefined, 'Gleam app URL', 'gleam.apps.example.com')));
  if (host === platform) {
    throw Error('Use the app origin for --origin, separate from the platform API.');
  }
  if (!options.yes) {
    const answer = await confirm({
      initialValue: false,
      message: 'Set Gleam secrets and deploy ' + link.slug + ' at ' + host + '?',
    });
    if (isCancel(answer) || !answer) {
      throw Error('Setup cancelled.');
    }
  }
  const config = { apps, origin: host, platform, project: link.slug };
  const dir = join(home, sha(JSON.stringify([platform, link.slug, host])));
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const keyFile = join(dir, 'credentials.json');
  if (!existsSync(keyFile)) {
    if (current) {
      throw Error('Missing local credentials. Restore them before updating this host.');
    }

    writeFileSync(
      keyFile,
      JSON.stringify({
        key: randomBytes(32).toString('base64'),
        PHONE: random(),
        PUBLISH: random(),
        RELAY: random(),
      }),
      { flag: 'wx', mode: 0o600 },
    );
  }
  const { keys } = profile(config, home);
  for (const role of ['PHONE', 'PUBLISH', 'RELAY']) {
    command(['secret', 'put', 'GLEAM_' + role + '_TOKEN', '--project', link.slug], keys[role]);
  }
  // Use the pending bindings only for this build. A failed deployment leaves the
  // previous CLI destination intact and reuses the same credentials on retry.
  const pending = join(cwd, '.void', 'gleam-apps.json');
  writeFileSync(pending, JSON.stringify(apps), { mode: 0o600 });
  execute(['deploy', '--platform', 'void', '--project', link.slug], {
    bindings: pending,
    cwd,
    platform,
  });
  const temp = join(cwd, '.void', 'gleam-config.json');
  writeFileSync(temp, JSON.stringify(config, null, 2), { mode: 0o600 });
  renameSync(temp, file);
  return config;
}

/** @param {string} target @param {string|undefined} alias @param {import('./contracts.ts').Host} config */
export function deployApp(target, alias, config) {
  const project = alias && config.apps[alias]?.project;
  if (!project || project === config.project) {
    throw Error('Select a bound mini app with --upstream.');
  }
  const cwd = resolve(target);
  if (!existsSync(join(cwd, 'void.config.ts'))) {
    throw Error('Deploy a Void project directory.');
  }
  checkExisting(cwd, config.platform, project);
  invoke(['connect', config.platform], { cwd, platform: config.platform });
  invoke(['deploy', '--platform', 'void', '--project', project], {
    cwd,
    platform: config.platform,
  });
}

/** @param {import('./contracts.ts').Host} config @param {import('./contracts.ts').Job} job */
export async function job(config, { action, args }) {
  if (
    config.machine &&
    (!['snapshot', 'device'].includes(action) || args.agent !== config.machine)
  ) {
    throw Error('Run this command on the original Mac.');
  }
  /** @param {string} path @param {string} method @param {string|Buffer<ArrayBuffer>} body @param {Record<string,string>} [headers] */
  async function request(path, method, body, headers) {
    const response = await accessFetch(config.origin, '/v1/' + path, {
      body,
      headers: {
        ...headers,
        authorization: 'Bearer ' + (config.machine ? config.keys.MACHINE : config.keys.PUBLISH),
        'content-type': method === 'PUT' ? 'application/octet-stream' : 'application/json',
      },
      method,

      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) {
      throw Error(
        (await response.json().catch(() => null))?.error || 'Gleam returned ' + response.status,
      );
    }
    return response.json();
  }
  if (action === 'snapshot') {
    const { agent, files, icon, title } = args;
    if (
      !config.machine ||
      args.kind !== 'web' ||
      args.upstream ||
      args.cover ||
      args.artwork ||
      !files ||
      Object.keys(files).length !== 2 ||
      !files['gleam.json'] ||
      !files['index.html']
    ) {
      throw Error('Choose a standalone chat preview.');
    }
    validateRelease(args);
    const { source } = JSON.parse(Buffer.from(files['gleam.json'], 'base64').toString());
    const meta = { agent, icon, source, title };
    const { args: snapshot, end, manifest, start } = snapshotManifest(meta);
    if (args.id !== snapshot.id || files['gleam.json'] !== manifest) {
      throw Error('Choose the original chat preview.');
    }
    const html = files['index.html'];
    const digest = createHash('sha256').update(start).update(html).update(end).digest('hex');
    return request('snapshot/' + digest, 'PUT', html, {
      'x-gleam-snapshot': Buffer.from(JSON.stringify(meta)).toString('base64'),
    });
  }
  /** @type {Record<string,string>|undefined} */
  let assets;
  if (action === 'publish') {
    const { artwork, cover, files, ...metadata } = args;
    if (!files) {
      throw Error('Missing bundle.');
    }
    validateRelease(args, true);
    if (metadata.upstream && !config.apps[metadata.upstream]?.project) {
      throw Error('Bind this upstream with gleam setup --app alias=project.');
    }
    /** @type {Record<string,string>} */
    const uploaded = {};
    assets = uploaded;
    /** @param {string} kind @param {Buffer<ArrayBuffer>} data */
    const upload = async (kind, data) => {
      const digest = sha(data);
      await request('assets/' + kind + '/' + digest, 'PUT', data);
      uploaded[kind] = digest;
    };
    await upload('bundle', Buffer.from(JSON.stringify({ files })));
    if (cover) {
      await upload('cover', Buffer.from(cover, 'base64'));
    }
    if (artwork) {
      await upload('icon', artwork);
    }
    args = metadata;
  }
  return request(
    'manage',
    'POST',
    JSON.stringify({ action: scopedAction(action, args.agent), args, assets }),
  );
}

/** @param {import('./contracts.ts').Host} config @param {string} device */
export async function pair(
  config,
  device,
  transferAccess = false,
  bundle = 'tech.nakazawa.gleam',
  mode = /** @type {string|undefined} */ (undefined),
  name = /** @type {string|undefined} */ (undefined),
) {
  const userToken = transferAccess ? accessHeaders(config.origin)['cf-access-token'] : undefined;
  if (transferAccess && !userToken) {
    throw Error('Run gleam login first. Service credentials cannot be paired.');
  }
  if (!device || !/^[\w-]+$/.test(device)) {
    throw Error('Supply an iPhone or iPad identifier.');
  }
  const credentials = await wired(
    agentHome(config.directory),
    async (operation, id, mode) => {
      if (!config.local) {
        return job(config, {
          action: 'device',
          args: { agent: currentAgent(), id, mode, operation },
        });
      }
      const db = new Registry(config.directory).forAgent(currentAgent());
      try {
        return db.pairing(operation, { id, mode });
      } finally {
        db.close();
      }
    },
    device + ':' + bundle,
    mode,
    name,
  );
  run(
    'xcrun',
    [
      'devicectl',
      'device',
      'process',
      'launch',
      '--device',
      device,
      '--terminate-existing',
      bundle,
    ],
    {
      env: {
        ...process.env,
        DEVICECTL_CHILD_GLEAM_ACCESS: userToken,
        DEVICECTL_CHILD_GLEAM_AGENT: currentAgent(),
        DEVICECTL_CHILD_GLEAM_PHONE_KEY: credentials.key,
        DEVICECTL_CHILD_GLEAM_SERVER: config.origin,
        DEVICECTL_CHILD_GLEAM_TOKEN: credentials.token,
      },
    },
  );
}
