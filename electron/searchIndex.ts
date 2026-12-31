import { DatabaseSync } from 'node:sqlite';
import type { Item, Thread } from '../agent/protocol.ts';
import { visualAt } from '../agent/visual.ts';
import { resolveReview } from '../codex/reviewFiles.ts';
import { reviewLinks } from '../codex/reviewLinks.ts';

export type Match = { itemId?: string; snippet?: string; thread: Thread };
export type SearchPage = { hits: Array<Match>; indexing: boolean; more: boolean };
export type SearchRequest = { archived: boolean; limit: number; query: string };
export type Message = Pick<Item, 'id' | 'text'> & { visuals?: Array<string> };

export async function indexVisuals(items: Array<Message>, roots: Array<string>) {
  for (const item of items) {
    for (const file of item.visuals ?? []) {
      try {
        const { searchText } = await visualAt(await resolveReview(roots, file));
        if (searchText) {
          item.text += '\n' + searchText;
        }
      } catch {
        // Deleted or unavailable visuals must never prevent indexing the reply.
      }
    }
  }
}

export function searchable(items: Array<Item>, roots: Array<string> = []) {
  return items
    .values()
    .filter(
      (item) =>
        item.text &&
        (item.type === 'user' ||
          (item.type === 'assistant' && (!item.phase || item.phase === 'final_answer'))),
    )
    .map(({ id, text, type }) => {
      const visuals =
        type === 'assistant' && text.includes('](')
          ? reviewLinks(text, roots)
              .slice(0, 24)
              .map((link) => link.path)
          : [];
      return visuals.length ? { id, text, visuals } : { id, text };
    })
    .toArray();
}

// FTS5 can stream by rowid without sorting every match. Reserve disjoint
// ranges for the archive and inbox, then order by Codex activity time.
// Each millisecond has room for over a million messages across chats.
const archiveStart = 1n << 62n;
const bucket = 1n << 20n;

// Only the current Codex catalog can make a cached document visible.
export class SearchIndex {
  private db: DatabaseSync;
  private catalog = new Map<string, { archived: boolean; thread: Thread; title: string }>();
  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA secure_delete=ON;
      PRAGMA temp_store=MEMORY;
      CREATE TABLE IF NOT EXISTS indexed(id TEXT PRIMARY KEY, stamp INTEGER, archived INTEGER);
      CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY, thread TEXT, item TEXT, body TEXT);
      CREATE INDEX IF NOT EXISTS by_thread ON messages(thread);
      CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(body, content=messages, content_rowid=id, tokenize='unicode61 remove_diacritics 2');
      INSERT INTO words(words,rank) VALUES('secure-delete',1);
      CREATE TRIGGER IF NOT EXISTS added AFTER INSERT ON messages BEGIN
        INSERT INTO words(rowid,body) VALUES(new.id,new.body);
      END;
      CREATE TRIGGER IF NOT EXISTS removed AFTER DELETE ON messages BEGIN
        INSERT INTO words(words,rowid,body) VALUES('delete',old.id,old.body);
      END;
    `);
    // Rebuild local message text once to include existing visuals.
    if (!this.db.prepare('PRAGMA user_version').get()?.user_version) {
      this.db.exec(
        'BEGIN; DELETE FROM messages; DELETE FROM indexed; PRAGMA user_version=1; COMMIT',
      );
    }
  }

  set(thread: Thread, archived: boolean) {
    this.catalog.set(thread.id, { archived, thread, title: thread.title.toLowerCase() });
    return !this.db
      .prepare('SELECT 1 FROM indexed WHERE id=? AND stamp=? AND archived=?')
      .get(thread.id, thread.updatedAt, Number(archived));
  }

  purge(keep: Set<string>) {
    for (const id of this.catalog.keys()) {
      if (!keep.has(id)) {
        this.catalog.delete(id);
      }
    }
    for (const { id } of this.db.prepare('SELECT id FROM indexed').all()) {
      if (!keep.has(String(id))) {
        this.remove(String(id));
      }
    }
  }

  remove(id: string) {
    this.catalog.delete(id);
    this.db.prepare('DELETE FROM messages WHERE thread=?').run(id);
    this.db.prepare('DELETE FROM indexed WHERE id=?').run(id);
  }

  replace(id: string, stamp: number, items: Array<Message>) {
    const entry = this.catalog.get(id);
    if (entry?.thread.updatedAt !== stamp) {
      return;
    }
    const db = this.db;
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM messages WHERE thread=?').run(id);
      const start = BigInt(stamp) * bucket + (entry.archived ? archiveStart : 0n);
      const last = db.prepare('SELECT max(id) AS last FROM messages WHERE id>=? AND id<?');
      last.setReadBigInts(true);
      const previous = last.get(start, start + bucket)?.last;
      let next = typeof previous === 'bigint' ? previous + 1n : start;
      if (next + BigInt(items.length) > start + bucket) {
        throw new Error('Too many simultaneous messages');
      }
      const add = db.prepare('INSERT INTO messages(id,thread,item,body) VALUES(?,?,?,?)');
      add.setReadBigInts(true);
      for (const item of items) {
        add.run(next++, id, item.id, item.text);
      }
      db.prepare('INSERT OR REPLACE INTO indexed VALUES(?,?,?)').run(
        id,
        stamp,
        Number(entry.archived),
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  find({ archived, limit, query }: SearchRequest) {
    const needle = query.trim().toLowerCase();
    const tokens = needle.match(/[\p{L}\p{N}]+/gu)?.slice(0, 12) ?? [];
    const hits = new Map<string, Match>();
    const titles = [];
    for (const entry of this.catalog.values()) {
      if (entry.archived !== archived) {
        continue;
      }
      const pos = entry.title.indexOf(needle);
      if (pos >= 0) {
        titles.push({ rank: entry.title === needle ? 0 : pos === 0 ? 1 : 2, thread: entry.thread });
      }
    }
    titles.sort((a, b) => a.rank - b.rank || b.thread.updatedAt - a.thread.updatedAt);
    for (const { thread } of titles.slice(0, limit + 1)) {
      hits.set(thread.id, { thread });
    }
    if (hits.size <= limit && tokens.length && needle.length >= 2) {
      const expression = tokens.map((token) => '"' + token + '"*').join(' AND ');
      const rows = this.db.prepare(`
        SELECT m.thread,m.item,snippet(words,0,char(1),char(2),'…',16) AS text FROM words JOIN messages m ON m.id=words.rowid
        WHERE words MATCH ? AND words.rowid >= ? AND words.rowid < ? ORDER BY words.rowid DESC
      `);
      for (const row of rows.iterate(
        expression,
        archived ? archiveStart : 0n,
        archived ? 9_223_372_036_854_775_807n : archiveStart,
      )) {
        const id = String(row.thread);
        const entry = this.catalog.get(id);
        if (!entry || entry.archived !== archived || hits.has(id)) {
          continue;
        }
        const text = String(row.text ?? '')
          .replaceAll(/\s+/g, ' ')
          .trim();
        const start = Math.max(0, text.indexOf('\u0001') - 38);
        hits.set(id, {
          itemId: String(row.item),
          snippet: (start ? '…' : '') + text.slice(start, start + 220),
          thread: entry.thread,
        });
        if (hits.size > limit) {
          break;
        }
      }
    }
    return { hits: [...hits.values()].slice(0, limit), more: hits.size > limit };
  }
  close() {
    this.db.close();
  }
}
