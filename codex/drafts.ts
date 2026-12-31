import { randomUUID } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export type PromptDraft = { retired?: boolean; revision: string; text: string };
export type DraftChange = PromptDraft & { base: string };
const token = /^[a-f0-9-]{36}$/i;

// One writer transaction across the Mac client and relay. Empty rows are
// durable deletion markers. A disconnected client cannot recreate an old head.
export class PromptDrafts {
  private db: DatabaseSync;
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') {
      chmodSync(path, 0o600);
    }
    this.db.exec(`PRAGMA busy_timeout=2000;
      PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS prompts(thread TEXT PRIMARY KEY, revision TEXT NOT NULL, text TEXT NOT NULL) STRICT;
      CREATE TABLE IF NOT EXISTS retired(thread TEXT, revision TEXT, PRIMARY KEY(thread,revision)) STRICT;`);
  }
  clear(thread: string) {
    const current = this.read(thread);
    if (current.revision) {
      this.sync(thread, undefined, [current.revision]);
    }
  }
  close() {
    this.db.close();
  }
  private read(thread: string): PromptDraft {
    const row = this.db.prepare('SELECT revision,text FROM prompts WHERE thread=?').get(thread);
    return row
      ? { revision: String(row.revision), text: String(row.text) }
      : { revision: '', text: '' };
  }
  sync(thread: string, change?: DraftChange, consume?: Array<string>): PromptDraft {
    if (typeof thread !== 'string' || !thread || thread.length > 256) {
      throw Error('Invalid conversation');
    }
    if (!change && !consume) {
      return this.read(thread);
    }
    if (
      change &&
      (!token.test(change.revision) ||
        typeof change.text !== 'string' ||
        Buffer.byteLength(change.text) > 32_768)
    ) {
      throw Error('Invalid draft');
    }
    if (
      consume &&
      (!Array.isArray(consume) || consume.length > 2 || consume.some((id) => !token.test(id)))
    ) {
      throw Error('Invalid draft receipt');
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const current = this.read(thread);
      let next = current;
      if (consume) {
        // A send can overtake the last in-flight save.
        for (const id of consume) {
          this.db.prepare('INSERT OR IGNORE INTO retired VALUES(?,?)').run(thread, id);
        }
        if (consume.includes(current.revision)) {
          next = { revision: randomUUID(), text: '' };
        }
      } else if (
        change &&
        this.db
          .prepare('SELECT 1 FROM retired WHERE thread=? AND revision=?')
          .get(thread, change.revision)
      ) {
        this.db.exec('COMMIT');
        return { ...current, retired: true };
      } else if (change && current.revision === change.base && change.revision !== change.base) {
        if (current.revision) {
          this.db
            .prepare('INSERT OR IGNORE INTO retired VALUES(?,?)')
            .run(thread, current.revision);
        }
        next = { revision: change.revision, text: change.text };
      }
      if (next !== current) {
        this.db
          .prepare('INSERT OR REPLACE INTO prompts VALUES(?,?,?)')
          .run(thread, next.revision, next.text);
      }
      this.db.exec('COMMIT');
      return next;
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
}
