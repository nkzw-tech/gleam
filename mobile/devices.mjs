import { createHash, createDecipheriv, randomBytes } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Entry } from '@napi-rs/keyring';
import { isCancel, select } from '@voidzero-dev/vite-plus-prompts';
import { encode, renderANSI } from 'uqr';

/** @param {string|Buffer} value */
const hash = (value) => createHash('sha256').update(value).digest('hex');
/** @param {string} home */
const root = (home) => join(home, 'devices');
/** @param {string} id */
const entry = (id) => new Entry('tech.nakazawa.gleam.device', id);
const cache = new Map();
/** @param {string} home */
export function devices(home) {
  const dir = root(home);
  if (!existsSync(dir)) {
    return [];
  }
  return readdirSync(dir)
    .filter((id) => /^[a-f0-9]{64}$/.test(id))
    .map((id) => {
      const { added, mode, name, source } = JSON.parse(readFileSync(join(dir, id), 'utf8'));
      return { added, id, mode, name, source };
    });
}
/** @param {string} home */
export function active(home) {
  return devices(home).flatMap(({ id, mode }) => {
    if (mode === 'revoked') {
      return [];
    }
    const secret = cache.get(id) ?? entry(id).getPassword();
    if (!secret) {
      return [];
    }
    cache.set(id, secret);
    return [{ id, key: Buffer.from(secret, 'base64'), readOnly: mode !== 'control' }];
  });
}
/** @param {string} code @param {string} claim @param {string} origin */
export function decodeClaim(code, claim, origin) {
  const bytes = Buffer.from(claim, 'base64');
  const key = createHash('sha256')
    .update('gleam-invite-v1:' + code)
    .digest();
  const box = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  box.setAAD(Buffer.from('gleam-pair-v1:' + origin));
  box.setAuthTag(bytes.subarray(-16));
  const message = Buffer.concat([box.update(bytes.subarray(12, -16)), box.final()]);
  // A new invitation advertises support for an optional device family.
  // Old clients still send exactly the two original 32-byte fields.
  const family = message.subarray(64).toString('utf8');
  if (message.length < 64 || !['', 'iPad', 'iPhone'].includes(family)) {
    throw Error('Invalid pairing request.');
  }
  return {
    check: hash(message).slice(0, 8),
    family,
    key: message.subarray(0, 32).toString('base64'),
    token: 'g1_' + message.subarray(32, 64).toString('hex'),
  };
}
/** @typedef {(operation:string,id:string,mode?:string)=>Promise<any>} Manage */
/** @param {string} home @param {Manage} manage @param {{key:string,token:string}} credentials @param {string} mode @param {string} name @param {string} [source] */
export async function register(home, manage, { key, token }, mode, name, source) {
  const id = hash(token);
  const dir = root(home);
  mkdirSync(dir, { mode: 0o700, recursive: true });
  if (!['read', 'control'].includes(mode)) {
    throw Error('Choose read or control.');
  }
  const path = join(dir, id);
  const tmp = path + '.tmp';
  const names = new Set(devices(home).map((device) => device.name));
  const base = name.trim().slice(0, 80);
  let candidate = base;
  for (let i = 2; names.has(candidate); i++) {
    const suffix = ' ' + i;
    candidate = base.slice(0, 80 - suffix.length) + suffix;
  }
  const metadata = { added: Date.now(), mode, name: candidate, source };
  entry(id).setPassword(key);
  try {
    writeFileSync(tmp, JSON.stringify(metadata), { mode: 0o600 });
    await manage('register', id, mode);
    renameSync(tmp, path);
  } catch (error) {
    entry(id).deletePassword();
    throw error;
  }
}
/** @param {string} home @param {Manage} manage @param {string} id */
export async function revoke(home, manage, id) {
  const item = devices(home).find((d) => d.id === id);
  if (!item) {
    throw Error('Unknown device.');
  }
  // Stop accepting commands locally even when the catalog is offline.
  const path = join(root(home), id);
  writeFileSync(path + '.tmp', JSON.stringify({ ...item, mode: 'revoked' }), { mode: 0o600 });
  renameSync(path + '.tmp', path);
  cache.delete(id);
  await manage('unpair', id);
  unlinkSync(path);
  entry(id).deletePassword();
}
/** @param {string} home @param {string} origin @param {Manage} manage @param {string} action @param {string} [value] @param {string} [mode] @param {string} [name] */
export async function pairing(home, origin, manage, action, value, mode, name) {
  const file = join(home, 'invitation.json');
  if (action === 'list') {
    return { devices: devices(home) };
  }
  if (action === 'rename') {
    const device = devices(home).find((d) => d.id === value);
    const next = name?.trim();
    if (!device || !next || next.length > 80 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(next)) {
      throw Error('Choose a paired device and a name of up to 80 characters.');
    }
    const path = join(root(home), device.id);
    writeFileSync(path + '.tmp', JSON.stringify({ ...device, name: next }), { mode: 0o600 });
    renameSync(path + '.tmp', path);
    return { devices: devices(home) };
  }
  if (action === 'permissions' && value && mode) {
    const device = devices(home).find((d) => d.id === value);
    if (!device || device.mode === 'revoked' || !['control', 'read'].includes(mode)) {
      throw Error('Choose a paired device and access level.');
    }
    const path = join(root(home), value);
    const update = () => {
      writeFileSync(path + '.tmp', JSON.stringify({ ...device, mode }), { mode: 0o600 });
      renameSync(path + '.tmp', path);
    };
    if (mode === 'read') {
      update();
    }
    await manage('register', value, mode);
    if (mode === 'control') {
      update();
    }
    return { devices: devices(home) };
  }
  if (action === 'remove' && value) {
    await revoke(home, manage, value);
    return { devices: devices(home) };
  }
  if (action === 'start') {
    mkdirSync(home, { mode: 0o700, recursive: true });
    const code = randomBytes(16).toString('hex');
    const link = 'gleam://pair?host=' + encodeURIComponent(origin) + '&family=1#' + code;
    const expires = Date.now() + 120_000;
    await manage('invite', hash(code));
    const tmp = file + '.' + randomBytes(8).toString('hex');
    writeFileSync(tmp, JSON.stringify({ code, expires, origin }), { mode: 0o600 });
    renameSync(tmp, file);
    return { expires, link, qr: encode(link, { border: 4, ecc: 'Q' }).data };
  }
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  const { code, expires } = saved;
  if (saved.origin !== origin || expires <= Date.now()) {
    if (expires <= Date.now()) {
      unlinkSync(file);
    }
    throw Error('Invitation expired. Create a new one.');
  }
  const id = hash(code);
  if (action === 'cancel') {
    unlinkSync(file);
    await manage('cancel', id);
    return {};
  }
  const { claim } = await manage('inspect', id);
  if (!claim) {
    return { expires };
  }
  if (
    expires <= Date.now() ||
    !existsSync(file) ||
    JSON.parse(readFileSync(file, 'utf8')).code !== code
  ) {
    throw Error('Invitation expired.');
  }
  const credentials = decodeClaim(code, claim, origin);
  const check = credentials.check;
  if (action === 'poll') {
    return { check, expires };
  }
  if (action !== 'approve' || value !== check || !mode) {
    throw Error('Compare the codes again.');
  }
  unlinkSync(file);
  await manage('cancel', id);
  await register(home, manage, credentials, mode, credentials.family || 'Device · ' + check);
  return { devices: devices(home) };
}
/** @param {string} home @param {string} origin @param {Manage} manage */
export async function interactive(home, origin, manage) {
  if (!process.stdin.isTTY) {
    throw Error('Run gleam pair in a terminal.');
  }
  const { expires, link } = await pairing(home, origin, manage, 'start');
  if (!link || !expires) {
    throw Error('Unable to start pairing.');
  }
  console.log(renderANSI(link, { border: 4, ecc: 'M' }));
  console.log('Scan with Camera or paste this link into Gleam within two minutes.\n' + link);
  try {
    while (Date.now() < expires) {
      await delay(1500);
      const { check } = await pairing(home, origin, manage, 'poll');
      if (!check) {
        continue;
      }
      const mode = await select({
        message: 'Compare ' + check + ' on your device. Allow access?',
        options: [
          { label: 'Read only', value: 'read' },
          {
            hint: 'Can start turns and approve requests',
            label: 'Allow control',
            value: 'control',
          },
          { label: 'Cancel', value: 'cancel' },
        ],
      });
      if (isCancel(mode) || mode === 'cancel') {
        return;
      }
      await pairing(home, origin, manage, 'approve', check, mode);
      console.log('Device paired.');
      return;
    }
    throw Error('Invitation expired.');
  } finally {
    if (existsSync(join(home, 'invitation.json'))) {
      await pairing(home, origin, manage, 'cancel').catch(() => {});
    }
  }
}

// The trusted Xcode channel installs a per-device credential. Reinstalling the
// same bundle must not invalidate offline messages sealed before the upgrade.
/** @param {string} home @param {Manage} manage @param {string} device @param {string} [requested] @param {string} [name] */
export async function wired(home, manage, device, requested, name) {
  const source = hash(device);
  const prior = devices(home).find((d) => d.source === source);
  if (prior) {
    if (prior.mode === 'revoked') {
      throw Error('Finish disconnecting this device before reinstalling.');
    }
    const key = entry(prior.id).getPassword();
    if (!key) {
      throw Error('The device key is missing. Disconnect and pair again.');
    }
    return { key, token: 'g1_' + hash('gleam-wired-v1:' + key) };
  }
  const mode =
    requested ??
    (process.stdin.isTTY
      ? await select({
          message: 'Allow this device to control agents on this Mac?',
          options: [
            { label: 'Read only', value: 'read' },
            {
              hint: 'Can start turns and approve requests',
              label: 'Allow control',
              value: 'control',
            },
          ],
        })
      : 'read');
  if (isCancel(mode)) {
    throw Error('Cancelled.');
  }
  const key = randomBytes(32).toString('base64');
  const credentials = { key, token: 'g1_' + hash('gleam-wired-v1:' + key) };
  await register(
    home,
    manage,
    credentials,
    mode,
    name?.trim() || 'Device · ' + source.slice(0, 8),
    source,
  );
  return credentials;
}
