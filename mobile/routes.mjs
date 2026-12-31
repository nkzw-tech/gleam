// Reviews use local routes. Direct messages require a separately paired key.
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { transitionDelivery } from '../codex/delivery.ts';
import { validID, agentHome, currentAgent } from './registry.mjs';

/** @typedef {import('../codex/delivery.ts').DeliveryState} DeliveryState */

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
      CREATE TABLE IF NOT EXISTS turn_inputs (
        client_id TEXT PRIMARY KEY, thread TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, revision TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS fast_models (
        thread TEXT PRIMARY KEY, model TEXT NOT NULL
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
  // thread/list omits service tier. Keep the last confirmed priority model.
  fastModels() {
    return new Map(
      this.db
        .prepare('SELECT thread,model FROM fast_models')
        .all()
        .map((row) => [String(row.thread), String(row.model)]),
    );
  }
  /** @param {string} thread @param {string} model @param {boolean} fast */
  speed(thread, model, fast) {
    if (fast) {
      this.db.prepare('INSERT OR REPLACE INTO fast_models VALUES (?,?)').run(thread, model);
    } else {
      this.db.prepare('DELETE FROM fast_models WHERE thread=?').run(thread);
    }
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
  // Keep immutable metadata for Codex's queue without storing the prompt or feedback.
  /** @param {string} thread @param {string} clientId @param {'app'|'feedback'} kind @param {string} id @param {string} revision */
  registerInput(thread, clientId, kind, id, revision) {
    this.db
      .prepare('INSERT OR IGNORE INTO turn_inputs VALUES(?,?,?,?,?)')
      .run(clientId, thread, kind, id, revision);
  }
  /** @param {string} thread @param {string} [clientId] */
  turnContext(thread, clientId) {
    const row = clientId
      ? this.db
          .prepare('SELECT * FROM turn_inputs WHERE thread=? AND client_id=?')
          .get(thread, clientId)
      : undefined;
    const app = this.db.prepare('SELECT app FROM app_chats WHERE thread=?').get(thread)?.app;
    return {
      app: app
        ? {
            id: String(app),
            revision: row?.kind === 'app' && row.id === app ? String(row.revision) : undefined,
          }
        : undefined,
      submission:
        row?.kind === 'feedback' && clientId
          ? {
              id: String(row.id),
              receipt: clientId.slice('gleam-'.length),
              revision: String(row.revision),
            }
          : undefined,
    };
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
  /** @param {string} receipt @returns {DeliveryState} */
  state(receipt) {
    const value = this.db
      .prepare('SELECT state FROM deliveries WHERE receipt=?')
      .get(receipt)?.state;
    // Older relays recorded all RPC refusals as rejected, including outages.
    if (value === 'invalid') {
      return 'rejected';
    }
    if (value === 'started' || value === 'queued' || value === 'sending') {
      return value;
    }
    return 'ready';
  }
  /** @param {string} receipt @param {DeliveryState} state @param {DeliveryState} [expected] */
  record(receipt, state, expected) {
    // A phone steer or another relay can confirm the same receipt while the
    // original write is still awaiting its reply. Never regress a receipt.
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.state(receipt);
      const next = expected && current !== expected ? current : transitionDelivery(current, state);
      if (current !== next) {
        this.db
          .prepare('INSERT OR REPLACE INTO deliveries VALUES(?,?)')
          .run(receipt, next === 'rejected' ? 'invalid' : next);
      }
      this.db.exec('COMMIT');
      return next !== current;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  recentRejections() {
    return this.db
      .prepare("SELECT receipt FROM deliveries WHERE state='invalid' ORDER BY rowid DESC LIMIT 128")
      .all()
      .map(({ receipt }) => receipt);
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
