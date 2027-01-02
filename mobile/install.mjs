import { execFileSync, spawnSync } from 'node:child_process';
import { X509Certificate, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  renameSync,
  readFileSync,
  writeFileSync,
  mkdtempSync,
  rmSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { confirm, select, isCancel, text } from '@voidzero-dev/vite-plus-prompts';
import { home, ownsRelay, relayAgent as agent, relayLabel as label } from './parts.mjs';
import { pair } from './platform.mjs';

const root = import.meta.dirname;

const path = join(home, 'device.json');
function saved() {
  /** @type {{device?: string, devices?: string[], bundle?: string, team?: string}} */
  const prior = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  return { ...prior, devices: prior.devices ?? (prior.device ? [prior.device] : []) };
}
const apple = () => {
  if (process.platform !== 'darwin') {
    throw Error('Use a Mac with Xcode for this command.');
  }
};
/** @param {string} cmd @param {string[]} args */
const capture = (cmd, args) =>
  execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
/** @param {string} cmd @param {string[]} args */
const run = (cmd, args) => execFileSync(cmd, args, { stdio: 'inherit' });
/** @template T @param {T} value @returns {Exclude<T, symbol>} */
function answer(value) {
  if (typeof value === 'symbol' || isCancel(value)) {
    throw Error('Cancelled.');
  }
  return /** @type {Exclude<T, symbol>} */ (value);
}
/** @param {string} message */
export async function ask(message) {
  return process.stdin.isTTY && answer(await confirm({ initialValue: false, message }));
}
export async function chooseLocal() {
  return answer(
    await select({
      message: 'Where should Gleam run?',
      options: [
        { label: 'Existing Void platform', value: false },
        { label: 'This Mac · catalog and Codex together', value: true },
      ],
    }),
  );
}
export async function askOrigin() {
  return answer(await text({ message: 'Private HTTPS address forwarding to localhost:5746' }));
}

function devices() {
  const dir = mkdtempSync(join(tmpdir(), 'gleam-devices-'));
  try {
    const file = join(dir, 'devices.json');
    capture('xcrun', ['devicectl', 'list', 'devices', '--json-output', file]);
    /** @type {{result:{devices:import('./contracts.ts').Device[]}}} */
    const list = JSON.parse(readFileSync(file, 'utf8'));
    return list.result.devices
      .filter(
        (d) =>
          ['iPhone', 'iPad'].includes(d.hardwareProperties.deviceType) &&
          d.hardwareProperties.reality !== 'simulated' &&
          d.connectionProperties.pairingState === 'paired' &&
          d.connectionProperties.tunnelState !== 'unavailable',
      )
      .map((d) => ({
        hint: [
          d.hardwareProperties.deviceType,
          d.deviceProperties.osVersionNumber,
          d.hardwareProperties.udid.slice(-6),
        ].join(' · '),
        label: d.deviceProperties.name,
        value: d.hardwareProperties.udid,
      }));
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
/** @param {string} id */
function deviceName(id) {
  try {
    return devices().find((entry) => entry.value === id)?.label;
  } catch {
    // A name lookup should never block pairing by ID.
    return undefined;
  }
}
function teams() {
  const ids = capture('security', ['find-identity', '-v', '-p', 'codesigning']);
  const pem = capture('security', ['find-certificate', '-a', '-p', '-c', 'Apple Development']);
  const map = new Map();
  for (const data of pem.match(/-----BEGIN CERTIFICATE-----[^]*?-----END CERTIFICATE-----/g) ??
    []) {
    const cert = new X509Certificate(data);
    const team = cert.subject.match(/^OU=([A-Z0-9]{10})$/m)?.[1];
    if (team && ids.includes(cert.fingerprint.replaceAll(':', ''))) {
      map.set(team, {
        hint: team,
        label: cert.subject.match(/^O=(.+)$/m)?.[1] || team,
        value: team,
      });
    }
  }
  return [...map.values()];
}
/** @param {{team:string,device:string,bundle:string}} options @param {string} destination */
export function buildArgs({ bundle, device, team }, destination) {
  if (
    !/^[A-Z0-9]{10}$/.test(team) ||
    !/^[-A-Fa-f0-9]{16,48}$/.test(device) ||
    !/^([a-zA-Z0-9-]+\.)+[a-zA-Z0-9-]+$/.test(bundle)
  ) {
    throw Error('Invalid team, device or bundle identifier.');
  }
  return [
    '-project',
    join(root, '../ios/Gleam.xcodeproj'),
    '-scheme',
    'Gleam',
    '-configuration',
    'Release',
    '-derivedDataPath',
    destination,
    '-destination',
    'platform=iOS,id=' + device,
    '-allowProvisioningUpdates',
    '-allowProvisioningDeviceRegistration',
    'DEVELOPMENT_TEAM=' + team,
    'GLEAM_BUNDLE_ID=' + bundle,
    'CODE_SIGN_STYLE=Automatic',
    'build',
  ];
}
/** @param {import('./contracts.ts').Host} config @param {import('./contracts.ts').Options} v */
export async function install(config, v, update = false) {
  apple();
  const prior = saved();
  const device =
    v.device ||
    (!process.stdin.isTTY && prior.devices.length === 1
      ? prior.devices[0]
      : await pick(devices(), 'Choose an unlocked iPhone or iPad', 'device'));
  let team = v.team || process.env.DEVELOPMENT_TEAM || prior.team;
  if (!team) {
    let options = [];
    try {
      options = teams();
    } catch {
      /* Prompt for the team if the keychain is unavailable. */
    }
    team = options.length
      ? await pick(options, 'Choose a signing team', 'team')
      : process.stdin.isTTY
        ? answer(await text({ message: 'Apple team ID from Xcode → Settings → Accounts' }))
        : undefined;
  }
  if (!team) {
    throw Error('Sign in to Xcode and pass --team <id>.');
  }
  if (prior.team && prior.team !== team) {
    throw Error('Changing signing teams needs a separate GLEAM_CLI_HOME.');
  }
  const bundle =
    prior.bundle || v.bundle || 'dev.gleam.personal.g' + randomUUID().replaceAll('-', '');
  if (v.bundle && v.bundle !== bundle) {
    throw Error('This installation already has a bundle identifier.');
  }
  const destination = join(home, 'DerivedData');
  const args = buildArgs({ bundle, device, team }, destination);
  mkdirSync(home, { mode: 0o700, recursive: true });
  run('xcodebuild', args);
  const app = join(destination, 'Build/Products/Release-iphoneos/Gleam.app');
  if (
    capture('plutil', ['-extract', 'CFBundleIdentifier', 'raw', join(app, 'Info.plist')]).trim() !==
    bundle
  ) {
    throw Error('Unexpected signed bundle identifier.');
  }
  run('xcrun', ['devicectl', 'device', 'install', 'app', '--device', device, app]);
  // Updating the binary must never recreate a revoked pairing.
  if (!update) {
    const devices = [...new Set([...prior.devices, device])];
    writeFileSync(path + '.tmp', JSON.stringify({ bundle, devices, team }), { mode: 0o600 });
    renameSync(path + '.tmp', path);
    await pair(config, device, v.access, bundle, v.mode, deviceName(device));
  }
}
/** @param {{label:string,value:string,hint?:string}[]} options @param {string} message @param {string} flag */
async function pick(options, message, flag) {
  if (!process.stdin.isTTY || !options.length) {
    throw Error(message + '. Connect the device, enable Developer Mode or supply --' + flag + '.');
  }
  return answer(await select({ message, options }));
}
/** @param {import('./contracts.ts').Host} config @param {string|undefined} target @param {import('./contracts.ts').Options} v */
export function pairInstalled(config, target, v) {
  const prior = saved();
  if (!target) {
    throw Error('Specify a device identifier.');
  }
  return pair(config, target, v.access, prior.bundle || v.bundle, v.mode, deviceName(target));
}
/** @param {import('./contracts.ts').Host} config @param {import('./contracts.ts').Options} v */
export async function updateDevices(config, v) {
  apple();
  const known = saved().devices;
  if (v.device && !known.includes(v.device)) {
    throw Error('Add this device with gleam install ios --device <id> first.');
  }
  const targets = v.device ? [v.device] : known;
  const reachable = v.device ? undefined : new Set(devices().map((d) => d.value));
  const failures = [];
  for (const device of targets) {
    if (reachable && !reachable.has(device)) {
      console.log('Skipping offline device ending in ' + device.slice(-6));
      continue;
    }
    try {
      await install(config, { ...v, device }, true);
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) {
    throw new AggregateError(failures, failures.map(String).join('\n'));
  }
}
export function hasDevices() {
  return existsSync(path);
}
/** @param {string} action @param {string} [remote] @param {string} [workspace] */
export function service(action, remote, workspace) {
  apple();
  if (!['install', 'remove', 'status'].includes(action)) {
    throw Error('Use relay install, status or remove.');
  }
  if (!process.getuid) {
    throw Error('Missing macOS user.');
  }
  const domain = 'gui/' + process.getuid();
  if (action === 'status') {
    console.log(
      spawnSync('launchctl', ['print', domain + '/' + label]).status === 0
        ? 'Running'
        : 'Not loaded',
    );
    return;
  }
  if (existsSync(agent) && !ownsRelay()) {
    throw Error(
      'An existing relay is managed separately. Leave it in place or remove it with its original installer.',
    );
  }
  if (ownsRelay() && spawnSync('launchctl', ['print', domain + '/' + label]).status === 0) {
    run('launchctl', ['bootout', domain, agent]);
  }
  if (action === 'remove') {
    if (ownsRelay()) {
      rmSync(agent);
    }
    return;
  }
  const apps = resolve(
    workspace || process.env.GLEAM_APPS_HOME || join(homedir(), 'Projects/apps'),
  );
  mkdirSync(apps, { recursive: true });
  mkdirSync(home, { recursive: true });
  mkdirSync(join(agent, '..'), { recursive: true });
  const plist = {
    EnvironmentVariables: {
      GLEAM_APPS_HOME: apps,
      GLEAM_CLI_HOME: home,
      ...(remote ? { GLEAM_REMOTE: remote } : null),
      PATH: join(root, 'bin') + ':' + process.env.PATH,
    },
    KeepAlive: true,
    Label: label,
    ProgramArguments: [process.execPath, join(root, 'cli.mjs'), 'relay'],
    RunAtLoad: true,
    StandardErrorPath: join(home, 'relay.log'),
    ThrottleInterval: 15,
  };
  const bytes = execFileSync('plutil', ['-convert', 'xml1', '-o', '-', '-'], {
    input: JSON.stringify(plist),
  });
  writeFileSync(agent, bytes, { mode: 0o600 });
  run('launchctl', ['enable', domain + '/' + label]);
  run('launchctl', ['bootstrap', domain, agent]);
}
export function updateRelay() {
  if (ownsRelay()) {
    const { EnvironmentVariables } = JSON.parse(
      capture('plutil', ['-convert', 'json', '-o', '-', agent]),
    );
    service('install', EnvironmentVariables.GLEAM_REMOTE, EnvironmentVariables.GLEAM_APPS_HOME);
    return true;
  }
  return false;
}
/** @param {import('./contracts.ts').Host|null} config @param {string} [remote] */
export function doctor(config, remote) {
  console.log('Gleam ' + (process.env.GLEAM_VERSION || 'source') + ' · Node ' + process.version);
  console.log('Host: ' + (remote ? 'SSH · ' + remote : config?.origin || 'Run gleam setup'));
  /** @type {[string,string[]][]} */
  const checks = [
    ['codex', ['--version']],
    ['xcodebuild', ['-version']],
    ['cloudflared', ['--version']],
  ];
  for (const [cmd, args] of checks) {
    try {
      console.log(capture(cmd, args).split('\n')[0]);
    } catch {
      console.log(cmd + ' unavailable');
    }
  }
  console.log(
    'Signing: ' + (remote ? 'Managed separately' : saved().bundle || 'Run gleam install ios'),
  );
  if (process.platform === 'darwin') {
    try {
      console.log('Reachable iPhones and iPads: ' + devices().length);
    } catch {
      console.log('Check Xcode and device pairing.');
    }
  }
}
