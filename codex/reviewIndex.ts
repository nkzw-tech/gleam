import { createHash } from 'node:crypto';
import { chmodSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { IndexedReview } from '../agent/protocol.ts';
import { codexEffect, toolItem, type ToolScope } from '../agent/tools.ts';
import type { Page, WireTurn } from './protocol.ts';
import { reviewProgress } from './reviewFiles.ts';
import { reviewLinks, type Link } from './reviewLinks.ts';

type Candidate = Link & { itemId: string };
type Checkpoint = { head: string; stamp: number };
type ReadPage = (thread: string, cursor?: string) => Promise<Page<WireTurn>>;

// Turn summaries omit dynamic tool calls, including gleam_present. Read
// small pages on the history connection, keeping images out of the response.
export async function readReviewPage<T>(
  threadId: string,
  cursor: string | undefined,
  request: (params: {
    cursor?: string;
    deferImages: true;
    itemsView: 'full';
    limit: number;
    sortDirection: 'desc';
    threadId: string;
  }) => Promise<T>,
) {
  const read = (limit: number) =>
    request({
      cursor,
      deferImages: true,
      itemsView: 'full',
      limit,
      sortDirection: 'desc',
      threadId,
    });
  try {
    return await read(8);
  } catch (error) {
    if (!(error instanceof Error) || !/max payload size exceeded/i.test(error.message)) {
      throw error;
    }
    return read(1);
  }
}

// Both local processes can observe the same completion. Store only links,
// checkpoints and routing IDs, never prompts, replies, decisions or tool output.
export class ReviewIndex {
  static open(path: string, roots: Array<string>, changed: (id: string) => void) {
    try {
      return new ReviewIndex(path, roots, changed);
    } catch {
      // A read-only profile should not disable chat or live review discovery.
      return new ReviewIndex(':memory:', roots, changed);
    }
  }

  private db: DatabaseSync;
  private roots: Array<string>;
  private changed: (id: string) => void;
  private queue = new Map<string, number>();
  private reading = false;
  private closed = false;

  constructor(path: string, roots: Array<string>, changed: (id: string) => void) {
    this.roots = roots;
    this.changed = changed;
    this.db = new DatabaseSync(path);
    if (path !== ':memory:' && process.platform !== 'win32') {
      chmodSync(path, 0o600);
    }
    this.db.exec(`
      PRAGMA busy_timeout=100;
      CREATE TABLE IF NOT EXISTS checkpoints(thread TEXT PRIMARY KEY, stamp INTEGER NOT NULL, head TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS reviews(
        thread TEXT, path TEXT, label TEXT, itemId TEXT, revision TEXT, remaining INTEGER,
        PRIMARY KEY(thread,path)
      );
      CREATE INDEX IF NOT EXISTS review_path ON reviews(path);
      CREATE TABLE IF NOT EXISTS phone_inputs(
        thread TEXT, client TEXT, app TEXT, app_revision TEXT, review TEXT, revision TEXT,
        PRIMARY KEY(thread,client)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS dismissed(thread TEXT, path TEXT, revision TEXT, PRIMARY KEY(thread,path));
    `);
  }

  // Codex timestamps have second precision. A second turn in that second
  // still needs a history check, even if its final item event is lost.
  invalidate(id: string) {
    this.db.prepare('UPDATE checkpoints SET stamp=0 WHERE thread=?').run(id);
  }

  forget(id: string) {
    this.queue.delete(id);
    this.db.prepare('DELETE FROM phone_inputs WHERE thread=?').run(id);
    this.db.prepare('DELETE FROM reviews WHERE thread=?').run(id);
    this.db.prepare('DELETE FROM checkpoints WHERE thread=?').run(id);
    this.db.prepare('DELETE FROM dismissed WHERE thread=?').run(id);
  }

  close() {
    this.closed = true;
    this.queue.clear();
    this.db.close();
  }

  list(id: string): Array<IndexedReview> {
    if (this.closed) {
      return [];
    }
    return this.db
      .prepare(`SELECT r.path, r.label, r.itemId, r.revision,
      CASE WHEN d.revision = r.revision THEN 0 ELSE r.remaining END AS remaining
      FROM reviews r LEFT JOIN dismissed d USING(thread,path)
      WHERE r.thread=? ORDER BY r.rowid DESC`)
      .all(id) as Array<IndexedReview>;
  }

  // The desktop can own the Codex writer when the phone enqueues a message.
  // Save the exact authenticated routing metadata before dispatch, even if
  // Codex starts the turn immediately or after the relay has disconnected.
  sharePhoneInput(
    thread: string,
    client: string,
    { app, submission }: Pick<ToolScope, 'app' | 'submission'>,
  ) {
    if (!app && !submission) {
      return;
    }
    if (
      !/^gleam-[a-f0-9]{64}$/.test(client) ||
      (submission && client !== 'gleam-' + submission.receipt)
    ) {
      throw Error('Invalid phone message.');
    }
    this.db
      .prepare('INSERT OR IGNORE INTO phone_inputs VALUES(?, ?, ?, ?, ?, ?)')
      .run(
        thread,
        client,
        app?.id ?? null,
        app?.revision ?? null,
        submission?.id ?? null,
        submission?.revision ?? null,
      );
  }

  phoneScope(thread: string, client: string): ToolScope {
    const scope: ToolScope = { device: 'iphone' };
    if (this.closed || !/^gleam-[a-f0-9]{64}$/.test(client)) {
      return scope;
    }
    try {
      const row = this.db
        .prepare('SELECT * FROM phone_inputs WHERE thread=? AND client=?')
        .get(thread, client);
      if (row?.app) {
        scope.app = {
          id: String(row.app),
          revision: row.app_revision ? String(row.app_revision) : undefined,
        };
      }
      if (row?.review && row.revision) {
        scope.submission = {
          id: String(row.review),
          receipt: client.slice('gleam-'.length),
          revision: String(row.revision),
        };
      }
      scope.reviews = this.tokens(thread);
    } catch {
      // A busy profile must not drop the tool call or borrow another message's context.
    }
    return scope;
  }

  // The relay has no renderer token. Bind its token to this thread and exact revision.
  private openReviews(id: string) {
    return this.list(id)
      .filter((r) => r.remaining !== 0 && dirname(r.path) === this.roots[0])
      .map((r) => ({
        ...r,
        token: createHash('sha256')
          .update(JSON.stringify([id, r.path, r.revision]))
          .digest('hex'),
      }));
  }

  tokens(id: string) {
    return this.openReviews(id).map(({ path, token }) => ({ name: basename(path), token }));
  }

  async resolveToken(id: string, token: string) {
    const review = this.openReviews(id).find((r) => r.token === token);
    if (!review) {
      return;
    }
    await this.inspect(id, review);
    if (this.openReviews(id).some((r) => r.token === token)) {
      this.dismiss(id, review.path, review.revision, false);
    }
  }

  dismiss(id: string, path: string, revision: string, reopen: boolean) {
    if (reopen) {
      this.db
        .prepare('DELETE FROM dismissed WHERE thread=? AND path=? AND revision=?')
        .run(id, path, revision);
    } else {
      this.db.prepare('INSERT OR REPLACE INTO dismissed VALUES (?,?,?)').run(id, path, revision);
    }
    this.changed(id);
  }

  // The desktop viewer already reads the decisions file while it is open.
  // Reflect that read in every thread that references this revision.
  progress(path: string, { remaining, revision }: Pick<IndexedReview, 'revision' | 'remaining'>) {
    if (this.closed) {
      return;
    }
    const rows = this.db
      .prepare(
        `UPDATE reviews SET remaining=? WHERE path=? AND revision=? AND remaining IS NOT ? RETURNING thread`,
      )
      .all(remaining, path, revision, remaining);
    for (const row of rows) {
      this.changed(String(row.thread));
    }
  }

  private async inspect(id: string, link: Candidate) {
    const { itemId, label, path } = link;
    const previous = this.db
      .prepare('SELECT revision FROM reviews WHERE thread=? AND path=?')
      .get(id, path);
    let progress;
    try {
      progress = await reviewProgress(this.roots, path, previous?.revision as string | undefined);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (
        code !== 'INVALID_REVIEW' &&
        code !== 'ENOENT' &&
        code !== 'ENOTDIR' &&
        code !== 'ELOOP'
      ) {
        throw error;
      }
    }
    if (this.closed) {
      return;
    }
    if (!progress?.mockup) {
      if (previous) {
        this.progress(path, { remaining: 0, revision: String(previous.revision) });
      }
      return;
    }
    const { remaining, revision } = progress;
    const result = this.db
      .prepare(`INSERT INTO reviews VALUES (?,?,?,?,?,?)
      ON CONFLICT(thread,path) DO UPDATE SET
        revision=excluded.revision, remaining=excluded.remaining,
        label=excluded.label, itemId=excluded.itemId
      WHERE (reviews.revision IS NOT excluded.revision OR reviews.remaining IS NOT excluded.remaining
        OR reviews.itemId IS NOT excluded.itemId OR reviews.label IS NOT excluded.label)
        AND reviews.revision IS ?`)
      .run(id, path, label, itemId, revision, remaining, previous?.revision ?? null);
    if (result.changes) {
      this.changed(id);
    }
  }

  async record(id: string, itemId: string, text: string) {
    if (this.closed || !text.includes('.htm')) {
      return;
    }
    for (const link of reviewLinks(text, this.roots)) {
      await this.inspect(id, { ...link, itemId });
    }
  }

  async refreshAll() {
    for (const row of this.db.prepare('SELECT DISTINCT thread FROM reviews').all()) {
      if (this.closed) {
        return;
      }
      await this.refresh(String(row.thread));
    }
  }

  async refresh(id: string) {
    for (const review of this.list(id)) {
      if (this.closed) {
        return;
      }
      await this.inspect(id, review);
    }
  }

  // Never advance the cursor from a live notification. Earlier turns may still
  // be missing after a disconnect. Only a contiguous history walk can commit it.
  private async catchUp(id: string, stamp: number, read: ReadPage) {
    const checkpoint = this.db
      .prepare('SELECT head,stamp FROM checkpoints WHERE thread=?')
      .get(id) as Checkpoint | undefined;
    if (stamp && checkpoint?.stamp === stamp) {
      return;
    }
    let cursor: string | undefined;
    let head: string | undefined;
    const seen = new Set<string>();
    const links = new Map<string, Candidate>();
    history: do {
      const page = await read(id, cursor);
      if (this.closed) {
        return;
      }
      if (!page.data.length && !cursor && checkpoint?.head) {
        return;
      }
      for (const turn of page.data) {
        if (turn.status === 'inProgress') {
          return;
        }
        head ??= turn.id;
        if (turn.id === checkpoint?.head) {
          break history;
        }
        for (const item of turn.items.toReversed()) {
          const data = codexEffect(item);
          const text = data
            ? toolItem(item.id, turn.id, data).text
            : item.type === 'agentMessage'
              ? item.text
              : undefined;
          if (!text?.includes('.htm')) {
            continue;
          }
          for (const link of reviewLinks(text, this.roots)) {
            if (!links.has(link.path)) {
              links.set(link.path, { ...link, itemId: item.id });
            }
          }
        }
      }
      cursor = page.nextCursor ?? undefined;
      if (cursor && seen.has(cursor)) {
        return;
      }
      if (cursor) {
        seen.add(cursor);
      }
    } while (cursor);
    for (const link of [...links.values()].reverse()) {
      await this.inspect(id, link);
    }
    if (this.closed) {
      return;
    }
    // A slower reader cannot overwrite the other process's newer checkpoint.
    this.db
      .prepare(`INSERT INTO checkpoints VALUES (?,?,?)
      ON CONFLICT(thread) DO UPDATE SET stamp=excluded.stamp,head=excluded.head
      WHERE checkpoints.head IS ? AND checkpoints.stamp IS ?`)
      .run(id, stamp, head ?? '', checkpoint?.head ?? null, checkpoint?.stamp ?? null);
  }

  async reconcile(threads: Array<{ id: string; updated: number }>, read: ReadPage) {
    if (this.closed) {
      return;
    }
    for (const { id, updated } of threads) {
      this.queue.set(id, updated);
    }
    if (this.reading) {
      return;
    }
    this.reading = true;
    try {
      for (const [id, stamp] of this.queue) {
        this.queue.delete(id);
        try {
          await this.catchUp(id, stamp, read);
        } catch {
          // Retry on the next directory update without blocking other threads.
        }
      }
    } finally {
      this.reading = false;
    }
  }
}
