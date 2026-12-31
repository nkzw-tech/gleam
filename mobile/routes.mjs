// Reviews use local routes. Direct messages require a separately paired key.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { validID, agentHome, currentAgent } from './registry.mjs';

const threadId = /^(?:claude:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const hash = /^[0-9a-f]{64}$/;
export class Routes {
  constructor(dir = process.env.GLEAM_RELAY_HOME || join(homedir(), '.gleam-mobile')) {
    dir = agentHome(dir);
    this.agent = currentAgent();
    this.home = dir;
    mkdirSync(dir, { mode: 0o700, recursive: true });
    this.db = new DatabaseSync(join(dir, 'relay.sqlite'));
    this.db.exec(`PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS routes (
        id TEXT, revision TEXT, thread TEXT NOT NULL, PRIMARY KEY(id, revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS new_chats (
        receipt TEXT PRIMARY KEY, thread TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS app_chats (
        app TEXT PRIMARY KEY, thread TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS deliveries (
        receipt TEXT PRIMARY KEY, state TEXT NOT NULL
      ) STRICT;`);
  }
  /** @param {Pick<import("./contracts.ts").Item,"id"|"kind"|"revision">} options @param {string} thread */
  register({ id, kind, revision }, thread) {
    if (
      !['report', 'mockup'].includes(kind) ||
      !validID.test(id) ||
      !hash.test(revision) ||
      !threadId.test(thread)
    ) {
      return false;
    }
    this.db.prepare('INSERT OR IGNORE INTO routes VALUES(?,?,?)').run(id, revision, thread);
    return true;
  }
  /** @param {import("./contracts.ts").Delivery} options */
  allows({ id, receipt, revision, thread }) {
    return (
      validID.test(id) &&
      hash.test(revision) &&
      threadId.test(thread) &&
      hash.test(receipt) &&
      this.db.prepare('SELECT thread FROM routes WHERE id=? AND revision=?').get(id, revision)
        ?.thread === thread
    );
  }
  origins() {
    return Object.fromEntries(
      this.db
        .prepare('SELECT * FROM routes')
        .all()
        .map(({ id, revision, thread }) => [id + ':' + revision, thread]),
    );
  }
  chats() {
    return Object.fromEntries(
      this.db
        .prepare('SELECT * FROM new_chats ORDER BY rowid DESC LIMIT 256')
        .all()
        .map(({ receipt, thread }) => [receipt, thread]),
    );
  }
  /** @param {string} receipt */
  created(receipt) {
    return this.db.prepare('SELECT thread FROM new_chats WHERE receipt=?').get(receipt)?.thread;
  }
  appChats() {
    return Object.fromEntries(
      this.db
        .prepare('SELECT * FROM app_chats')
        .all()
        .map(({ app, thread }) => [app, thread]),
    );
  }
  /** @param {string} receipt @param {string} thread @param {string} [app] */
  bind(receipt, thread, app) {
    if (!hash.test(receipt) || !threadId.test(thread)) {
      throw Error('Invalid conversation.');
    }
    if (app !== undefined && !validID.test(app)) {
      throw Error('Invalid app.');
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO new_chats VALUES(?,?)').run(receipt, thread);
      if (app) {
        this.db.prepare('INSERT OR REPLACE INTO app_chats VALUES(?,?)').run(app, thread);
      }
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  /** @param {string} receipt */
  state(receipt) {
    return this.db.prepare('SELECT state FROM deliveries WHERE receipt=?').get(receipt)?.state;
  }
  /** @param {string} receipt @param {string} state */
  record(receipt, state) {
    this.db.prepare('INSERT OR REPLACE INTO deliveries VALUES(?,?)').run(receipt, state);
  }
  recentStarts() {
    return this.db
      .prepare("SELECT receipt FROM deliveries WHERE state='started' ORDER BY rowid DESC LIMIT 128")
      .all()
      .map(({ receipt }) => receipt);
  }
  close() {
    this.db.close();
  }
}
