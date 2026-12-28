import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Catalog } from './catalog.mjs';
export * from './catalog.mjs';

export function currentAgent() {
  const id = process.env.GLEAM_AGENT ?? 'primary';
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id)) {
    throw Error('Invalid agent.');
  }
  return id;
}
/** @param {string} home */
export function agentHome(home) {
  const id = currentAgent();
  return id === 'primary' ? home : join(home, 'agents', id);
}
export class Registry extends Catalog {
  constructor(dir = process.env.GLEAM_HOME || join(homedir(), '.gleam-mobile')) {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const db = new DatabaseSync(join(dir, 'catalog.sqlite'));
    db.exec(
      'PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;',
    );
    super(db);
  }
}
