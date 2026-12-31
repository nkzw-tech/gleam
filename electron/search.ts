import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import type { AgentAPI, Thread } from '../agent/protocol.ts';
import { searchable, type Message, type SearchPage, type SearchRequest } from './searchIndex.ts';
import type { Task } from './searchWorker.ts';

type ReadHistory = <M extends 'list' | 'history'>(
  method: M,
  params: AgentAPI[M]['params'],
) => Promise<AgentAPI[M]['result']>;

export class ThreadSearch {
  private worker?: Worker;
  private seq = 0;
  private pending = new Map<
    number,
    { reject: (e: Error) => void; resolve: (v: unknown) => void }
  >();
  private queue = new Map<string, Thread>();
  private activeUntil = 0;
  private syncing = false;
  private ready = false;
  private nextScan = 0;
  private retryAfter = 0;
  private dirty = new Set<string>();
  private stopped = false;
  private generation = 0;
  private readonly roots: Array<string>;
  private readonly call: ReadHistory;
  constructor(call: ReadHistory, data: string, home: string, dir: string) {
    this.call = call;
    this.roots = [join(data, 'reviews'), home];
    let worker: Worker;
    try {
      const folder = join(data, 'Search');
      mkdirSync(folder, { mode: 0o700, recursive: true });
      const scope = createHash('sha256').update(home).digest('hex').slice(0, 24);
      worker = new Worker(join(dir, 'search.mjs'), {
        workerData: { file: join(folder, scope + '-v1.sqlite'), roots: this.roots },
      });
    } catch {
      process.emitWarning('Could not open the local chat index. Using Codex search.');
      return;
    }
    this.worker = worker;
    worker.on('message', ({ seq, value }) => {
      this.pending.get(seq)?.resolve(value);
      this.pending.delete(seq);
    });
    worker.on('error', () =>
      process.emitWarning('Local chat search unavailable. Using Codex search.'),
    );
    worker.on('exit', () => {
      this.worker = undefined;
      for (const job of this.pending.values()) {
        job.reject(new Error('Search stopped'));
      }
      this.pending.clear();
    });
  }
  private run<T = void>(task: Task) {
    return new Promise<T>((resolve, reject) => {
      if (!this.worker) {
        reject(new Error('Search unavailable'));
        return;
      }
      const seq = ++this.seq;
      this.pending.set(seq, { reject, resolve: (value) => resolve(value as T) });
      this.worker.postMessage({ seq, task });
    });
  }
  close() {
    this.stopped = true;
    void this.worker?.terminate();
  }
  disconnected() {
    this.retryAfter = Date.now() + 30_000;
    this.nextScan = 0;
  }
  refresh(id: string, remove = false) {
    if (!this.worker || this.stopped) {
      return;
    }
    this.dirty.add(id);
    if (remove) {
      this.generation++;
      this.queue.delete(id);
      void this.run({ id, kind: 'delete' }).catch(() => {});
    }
  }
  private async scan(generation: number) {
    const keep = new Set<string>();
    for (const archived of [false, true]) {
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await this.call('list', { archived, cursor, limit: 100 });
        if (this.stopped || generation !== this.generation) {
          return;
        }
        const changed = new Set(
          await this.run<Array<string>>({ archived, kind: 'list', threads: page.threads }),
        );
        for (const thread of page.threads) {
          keep.add(thread.id);
          if (changed.has(thread.id) || this.dirty.has(thread.id)) {
            this.queue.set(thread.id, thread);
            this.dirty.delete(thread.id);
          }
        }
        cursor = page.cursor ?? undefined;
        if (cursor && seen.has(cursor)) {
          throw new Error('Duplicate search cursor');
        }
        if (cursor) {
          seen.add(cursor);
          await pause(15);
        }
      } while (cursor && !this.stopped);
    }
    if (this.stopped || generation !== this.generation) {
      return;
    }
    for (const id of this.queue.keys()) {
      if (!keep.has(id)) {
        this.queue.delete(id);
      }
    }
    await this.run({ keep: [...keep], kind: 'purge' });
    this.ready = true;
    this.nextScan = Date.now() + 180_000;
  }
  private async sync() {
    if (this.stopped || !this.worker) {
      return;
    }
    this.syncing = true;
    const generation = this.generation;
    try {
      if (!this.ready || Date.now() >= this.nextScan) {
        await this.scan(generation);
      } else {
        for (const id of this.dirty) {
          if (this.stopped || Date.now() >= this.activeUntil) {
            break;
          }
          this.dirty.delete(id);
          for (const archived of [false, true]) {
            const { threads } = await this.call('list', { archived, limit: 100, threadId: id });
            if (this.stopped || generation !== this.generation) {
              return;
            }
            const thread = threads.find((t) => t.id === id);
            if (thread) {
              await this.run({ archived, kind: 'list', threads: [thread] });
              this.queue.delete(id);
              await this.index(thread);
              break;
            }
          }
        }
      }
      while (this.queue.size && !this.stopped && Date.now() < this.activeUntil) {
        const thread = this.queue.values().next().value!;
        this.queue.delete(thread.id);
        try {
          await this.index(thread);
        } catch {
          // An incomplete stamp remains eligible for the next catalog scan.
          if (Date.now() < this.retryAfter) {
            break;
          }
        }
      }
    } catch {
      // Codex can disconnect during a scan. Never purge an incomplete catalog.
      this.disconnected();
    } finally {
      this.syncing = false;
    }
  }
  private async index(thread: Thread) {
    let cursor: string | undefined;
    const seen = new Set<string>();
    const items: Array<Message> = [];
    do {
      await pause(35);
      if (this.stopped || this.dirty.has(thread.id)) {
        return;
      }
      const page = await this.call('history', { cursor, summary: true, threadId: thread.id });
      items.push(...searchable(page.items, this.roots).reverse());
      cursor = page.cursor;
      if (cursor && seen.has(cursor)) {
        throw new Error('Repeated history cursor');
      }
      if (cursor) {
        seen.add(cursor);
      }
    } while (cursor);
    if (!this.dirty.has(thread.id)) {
      await this.run({
        id: thread.id,
        items: items.reverse(),
        kind: 'write',
        stamp: thread.updatedAt,
      });
    }
  }
  async find(request: SearchRequest): Promise<SearchPage> {
    if (!this.worker) {
      const page = await this.call('list', {
        archived: request.archived,
        limit: 100,
        search: request.query,
      });
      return {
        hits: page.threads.map((thread) => ({ thread })),
        indexing: false,
        more: false,
      };
    }
    // The renderer refreshes results while the field has a live query. Stop
    // between threads shortly after it closes. Never schedule idle scans.
    const now = Date.now();
    this.activeUntil = now + 1800;
    if (
      !this.syncing &&
      now >= this.retryAfter &&
      (now >= this.nextScan || this.dirty.size || this.queue.size)
    ) {
      void this.sync();
    }
    if (!this.ready) {
      return { hits: [], indexing: this.syncing, more: false };
    }
    const result = await this.run<Omit<SearchPage, 'indexing'>>({ kind: 'find', request });
    return { ...result, indexing: this.syncing };
  }
}
