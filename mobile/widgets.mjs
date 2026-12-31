import { randomUUID } from 'node:crypto';
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = () => join(homedir(), 'Library', 'Application Support', 'Gleam', 'reviews');
const validKey = /^[a-zA-Z0-9-]{1,64}$/;
const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
const invalid = () => Error('Invalid widget');

/** @param {string} raw */
export function widgetPath(raw) {
  try {
    const path = raw.startsWith('file:') ? fileURLToPath(raw) : decodeURIComponent(raw);
    const file = path.startsWith('~/') ? join(homedir(), path.slice(2)) : path;
    if (
      dirname(file) === root() &&
      resolve(file) === file &&
      /\/[a-z0-9][a-z0-9-]{0,79}\.widget\.json$/i.test(file)
    ) {
      return file;
    }
  } catch {
    /* malformed link */
  }
}

/** @param {string} path @param {number} limit */
function read(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) {
      throw invalid();
    }
    return readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
}

/** @param {string} path @param {string} text */
function save(path, text) {
  const temp = path + '.' + randomUUID();
  try {
    writeFileSync(temp, text, { flag: 'wx', mode: 0o600 });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

// Remember only sources first resolved from assistant messages. A saved widget can
// outlive the relay session or disappear from the first page of the conversation.
/** @param {string} id @param {string | undefined} raw @param {(raw:string)=>string} handle @param {unknown} edits */
export function readWidget(id, raw, handle, edits) {
  if (!/^[a-f0-9]{64}$/.test(id) || !lstatSync(root()).isDirectory()) {
    throw invalid();
  }
  const dir = join(homedir(), '.gleam-mobile', 'widget-links');
  const registration = join(dir, id);
  const link = raw ?? read(registration, 2048);
  const file = widgetPath(link);
  if (!file || handle(link) !== id) {
    throw invalid();
  }
  const source = JSON.parse(read(file, 65_536));
  if (source?.schema !== 1 || !source.tile || typeof source.tile.title !== 'string') {
    throw invalid();
  }
  if (raw && !lstatSync(registration, { throwIfNoEntry: false })) {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    save(registration, raw);
  }
  const path = file.replace(/\.json$/i, '-state.json');
  /** @type {{values:Record<string,{kind:string,value:number}>, receipts:string[]}} */
  const state = lstatSync(path, { throwIfNoEntry: false })
    ? JSON.parse(read(path, 1024 * 1024))
    : { receipts: [], values: {} };
  const controls = source.tile.controls ?? [];
  if (
    !Array.isArray(controls) ||
    controls.length > 6 ||
    !Array.isArray(edits) ||
    edits.length > 128
  ) {
    throw invalid();
  }
  const keys = new Set();
  for (const c of controls) {
    if (
      typeof c?.key !== 'string' ||
      !validKey.test(c.key) ||
      keys.has(c.key) ||
      !['check', 'counter'].includes(c.kind) ||
      !Number.isSafeInteger(c.value) ||
      Math.abs(c.value) > 999_999 ||
      (c.kind === 'check' && ![0, 1].includes(c.value))
    ) {
      throw invalid();
    }
    keys.add(c.key);
    const last = Object.hasOwn(state.values, c.key) && state.values[c.key];
    if (last && last.kind === c.kind) {
      c.value = last.value;
    }
  }
  const seen = new Set(state.receipts);
  let skipped = 0;
  for (const edit of edits) {
    if (
      typeof edit?.id !== 'string' ||
      !uuid.test(edit.id) ||
      !Number.isInteger(edit.value) ||
      !(edit.kind === 'check' ? [0, 1] : [-1, 1]).includes(edit.value)
    ) {
      throw invalid();
    }
    if (seen.has(edit.id)) {
      continue;
    }
    const c = controls.find((c) => c.key === edit.key && c.kind === edit.kind);
    if (!c) {
      skipped++;
    } else {
      c.value =
        c.kind === 'check'
          ? edit.value
          : Math.max(-999_999, Math.min(999_999, c.value + edit.value));
      state.values[c.key] = { kind: c.kind, value: c.value };
    }
    seen.add(edit.id);
  }
  if (seen.size !== state.receipts.length) {
    state.receipts = [...seen];
    const text = JSON.stringify(state);
    if (Buffer.byteLength(text) > 1024 * 1024) {
      throw invalid();
    }
    save(path, text);
  }
  return { skipped, widget: JSON.stringify(source) };
}
