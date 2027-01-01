import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { AgentAPI, AgentEvent, Thread, Send } from '../agent/protocol.ts';
import type { Blockers } from '../codex/blockers.ts';
import { previewTitle } from '../codex/protocol.ts';
import { ClaudeHistory } from './history.ts';
import { ClaudeWorker } from './worker.ts';

type Entry = Pick<
  Thread,
  'cwd' | 'id' | 'projectId' | 'model' | 'effort' | 'updatedAt' | 'readState' | 'title'
> & {
  archived?: boolean;
  draft?: boolean;
  folders?: Array<string>;
  owned?: boolean;
  pendingTitle?: boolean;
};
type Live = { base: Thread; last: number; worker: ClaudeWorker };
type Operations = Pick<
  AgentAPI,
  | 'archive'
  | 'assign'
  | 'branch'
  | 'claudeHistory'
  | 'create'
  | 'delete'
  | 'history'
  | 'inspect'
  | 'interrupt'
  | 'list'
  | 'mark'
  | 'prefetch'
  | 'read'
  | 'rename'
  | 'requests'
  | 'restore'
  | 'resume'
  | 'send'
  | 'steer'
> & {
  phoneRead: {
    params: { cursor?: string; paged?: boolean; threadId: string };
    result: Thread & { nextCursor?: string | null; requests: AgentAPI['requests']['result'] };
  };
  phoneSend: {
    params: Pick<Send, 'app' | 'reviews' | 'images' | 'model' | 'effort' | 'text' | 'threadId'> & {
      receipt: string;
    };
    result: { turnId: string };
  };
  respond: { params: AgentAPI['respond']['params'] & { threadId?: string }; result: void };
};
type Command = { [K in keyof Operations]: [K, Operations[K]['params']] }[keyof Operations];
const readState = (unread: boolean): NonNullable<Thread['readState']> => ({
  firstUnread: unread ? { type: 'threadStart' } : null,
  revision: randomUUID(),
});
const unavailable = 'This Claude Code chat is unavailable.';

export class ClaudeService {
  private readonly db: DatabaseSync;
  private readonly history: ClaudeHistory;
  private readonly options: {
    binary: string;
    blockers?: Blockers;
    emit: (event: AgentEvent) => void;
    instructions: string;
    permissionMode?: 'manual' | 'bypassPermissions';
    reviewRoot?: string;
    skillRoot: string;
  };
  private readonly entries = new Map<string, Entry>();
  private readonly live = new Map<string, Live>();
  private readonly busy = new Map<string, keyof Operations>();
  private readonly syncingTitles = new Map<string, Promise<void>>();
  private imported = false;
  constructor(db: DatabaseSync, options: ClaudeService['options']) {
    this.db = db;
    this.options = options;
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    this.history = new ClaudeHistory(options.binary, env);
    db.exec(`CREATE TABLE IF NOT EXISTS chats(id TEXT PRIMARY KEY, metadata TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(receipt TEXT PRIMARY KEY, chat TEXT NOT NULL, turn TEXT NOT NULL, accepted INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS by_chat ON receipts(chat);
    CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, enabled INTEGER NOT NULL)`);
    this.imported = !!db.prepare("SELECT enabled FROM settings WHERE key='history'").get()?.enabled;
    for (const row of db.prepare('SELECT metadata FROM chats').all()) {
      const entry: Entry = JSON.parse(String(row.metadata));
      this.entries.set(entry.id, entry);
    }
  }
  private save(entry: Entry) {
    this.db
      .prepare('INSERT OR REPLACE INTO chats VALUES(?,?)')
      .run(entry.id, JSON.stringify(entry));
    this.entries.set(entry.id, entry);
  }
  private register(thread: Thread, owned: boolean, projectId?: string): Entry {
    const { cwd, id, model, title, updatedAt } = thread;
    const entry = {
      cwd,
      id,
      model: model ?? 'claude:sonnet',
      owned,
      projectId,
      readState: readState(false),
      title,
      updatedAt,
    };
    this.save(entry);
    return entry;
  }
  private visible(entry: Entry) {
    return entry.owned || this.imported || this.live.has(entry.id);
  }
  private async get(id: string) {
    const entry = this.entries.get(id);
    if (entry && this.visible(entry)) {
      return entry;
    }
    if (!this.imported) {
      throw Error(unavailable);
    }
    return this.register(await this.history.read(id), false);
  }
  private describe(entry: Entry): Thread {
    const { cwd, effort, id, model, projectId, readState, title, updatedAt } = entry;
    const worker = this.live.get(id)?.worker;
    const state = worker?.status();
    const request = state?.active ? worker?.snapshot().requests[0] : undefined;
    const blocked = state?.active ? undefined : this.options.blockers?.visible(id);
    return {
      active: !!state?.active,
      blocker: request?.text || request?.questions[0]?.text || blocked?.blocker,
      blockerID: request?.id ?? (blocked?.blocker ? blocked.blockerID : undefined),
      cwd,
      effort,
      id,
      items: [],
      model,
      projectId,
      readState,
      title,
      turnId: state?.turnId,
      updatedAt,
    };
  }
  private async list(p: AgentAPI['list']['params']) {
    const archived = !!p.archived;
    if (p.parentId) {
      const agents =
        this.live
          .get(p.parentId)
          ?.worker.snapshot()
          .items.flatMap((item) => item.agents ?? []) ?? [];
      const threads = await Promise.all(
        [...new Set(agents.map((a) => a.id))].map((id) => this.read(id)),
      );
      return { cursor: null, threads };
    }
    const rows = new Map<string, Thread>();
    if (this.imported && !(p.threadId && this.live.has(p.threadId))) {
      for (const chat of await this.history.list(archived, p.threadId ? [p.threadId] : undefined)) {
        const entry = this.entries.get(chat.id);
        if (entry && !entry.draft && !this.live.has(chat.id)) {
          entry.archived = archived;
          if (!entry.owned && !entry.pendingTitle) {
            entry.title = chat.title;
          }
          entry.updatedAt = Math.max(entry.updatedAt, chat.updatedAt);
        }
        rows.set(chat.id, { ...chat, model: 'claude:sonnet' });
      }
    }
    for (const entry of this.entries.values()) {
      if (
        this.visible(entry) &&
        !!entry.archived === archived &&
        (entry.owned || rows.has(entry.id) || this.live.has(entry.id))
      ) {
        rows.set(entry.id, this.describe(entry));
      }
    }
    const threads = [...rows.values()]
      .filter(
        (t) =>
          (!p.threadId || t.id === p.threadId) &&
          (!p.search || t.title.toLowerCase().includes(p.search.toLowerCase())),
      )
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { cursor: null, threads };
  }
  private async read(id: string): Promise<Thread> {
    const parent = id.split(':').slice(0, 2).join(':');
    const entry = await this.get(parent);
    const live = this.live.get(parent);
    if (parent !== id) {
      const agent = live?.worker
        .snapshot()
        .items.flatMap((item) => item.agents ?? [])
        .find((a) => a.id === id);
      if (!agent || !live) {
        throw Error(unavailable);
      }
      return {
        ...this.describe(entry),
        ...live.worker.snapshot(id),
        agentName: agent.name,
        id,
        parentId: parent,
        title: agent.name,
      };
    }
    const base = live?.base ?? (entry.draft ? this.describe(entry) : await this.history.read(id));
    const items = live ? [...base.items, ...live.worker.snapshot().items] : base.items;
    return { ...this.describe(entry), items };
  }
  private setTitle(entry: Entry, title: string, pending: boolean) {
    entry.title = title;
    entry.pendingTitle = pending;
    this.save(entry);
    this.options.emit({ threadId: entry.id, title, type: 'title' });
  }
  // Claude may not have created its transcript yet. Coalesce edits until the turn ends.
  private syncTitle(entry: Entry) {
    const { id, title } = entry;
    const sync = this.history
      .rename(id, title)
      .then(() => {
        if (this.db.isOpen && this.entries.get(id) === entry && entry.title === title) {
          entry.pendingTitle = false;
          this.save(entry);
        }
      })
      .catch(() => {
        // Keep the local title and retry after the next turn.
      })
      .finally(() => this.syncingTitles.delete(id));
    this.syncingTitles.set(id, sync);
  }
  private async writable(entry: Entry) {
    if (this.live.get(entry.id)?.worker.status().active) {
      throw Error('Claude Code is already working.');
    }
    const sync = this.syncingTitles.get(entry.id);
    if (sync) {
      await sync;
    }
    if (!entry.draft && !this.live.has(entry.id) && (await this.history.isRunning(entry.id))) {
      throw Error('Close the other Claude Code session before continuing here.');
    }
  }
  private event(entry: Entry, event: AgentEvent) {
    if (event.type === 'started' && event.threadId === entry.id) {
      this.options.blockers?.report(entry.id, event.turnId);
    } else if (event.type === 'blocker' && event.threadId === entry.id && event.blockerID) {
      this.options.blockers?.report(entry.id, event.blockerID, event.reason);
    }
    if (event.type === 'completed' && event.threadId === entry.id) {
      const live = this.live.get(entry.id);
      if (live) {
        live.last = Date.now();
      }
      entry.updatedAt = Date.now();
      entry.readState = {
        firstUnread: { turnId: event.turnId, type: 'turn' },
        revision: randomUUID(),
      };
      this.save(entry);
      if (entry.pendingTitle) {
        this.syncTitle(entry);
      }
      this.options.emit({ readState: entry.readState, threadId: entry.id, type: 'readState' });
    }
    this.options.emit(event);
  }
  private async send(entry: Entry, params: Send, receipt?: string) {
    const { id } = entry;
    if (entry.archived) {
      throw Error(unavailable);
    }
    if (receipt) {
      const prior = this.db.prepare('SELECT * FROM receipts WHERE receipt=?').get(receipt);
      if (prior) {
        if (prior.chat !== id || !prior.accepted) {
          throw Error('Check the chat before sending again.');
        }
        return { turnId: prior.turn };
      }
    }
    await this.writable(entry);
    const model = params.model ?? entry.model;
    const folders = params.folders ?? entry.folders;
    let live = this.live.get(id);
    if (live && JSON.stringify(folders) !== JSON.stringify(entry.folders)) {
      live.worker.close();
      live = undefined;
    }
    if (!live) {
      const base = await this.read(id);
      const worker = new ClaudeWorker({
        ...this.options,
        cwd: entry.cwd,
        emit: (event) => this.event(entry, event),
        onExit: () => {
          if (this.live.get(id)?.worker === worker) {
            this.live.delete(id);
          }
        },
        resume: !entry.draft,
        threadId: id,
      });
      live = { base, last: Date.now(), worker };
      this.live.set(id, live);
    }
    const turnId = randomUUID();
    if (receipt) {
      this.db.prepare('INSERT INTO receipts VALUES(?,?,?,0)').run(receipt, id, turnId);
    }
    try {
      const suggest = entry.draft && !entry.pendingTitle && entry.title === 'New chat';
      await live.worker.send(
        { ...params, cwd: entry.cwd, folders, model },
        turnId,
        suggest
          ? (title) => {
              if (entry.pendingTitle || this.entries.get(id) !== entry) {
                return false;
              }
              this.setTitle(entry, title, true);
              return true;
            }
          : undefined,
      );
    } catch (error) {
      if (receipt) {
        this.db.prepare('DELETE FROM receipts WHERE receipt=?').run(receipt);
      }
      live.worker.close();
      throw error;
    }
    if (receipt) {
      this.db.prepare('UPDATE receipts SET accepted=1 WHERE receipt=?').run(receipt);
    }
    if (entry.draft && !entry.pendingTitle && entry.title === 'New chat') {
      entry.title = previewTitle(params.text) || 'New chat';
      this.options.emit({ threadId: id, title: entry.title, type: 'title' });
    }
    Object.assign(entry, {
      draft: false,
      effort: params.effort,
      folders,
      model,
      updatedAt: Date.now(),
    });
    this.save(entry);
    return { turnId };
  }
  async call<K extends keyof Operations>(
    method: K,
    p: Operations[K]['params'],
  ): Promise<Operations[K]['result']>;
  async call(...[method, p]: Command) {
    switch (method) {
      case 'claudeHistory': {
        if (typeof p.enabled === 'boolean') {
          this.db
            .prepare("INSERT OR REPLACE INTO settings VALUES('history',?)")
            .run(Number(p.enabled));
          this.imported = p.enabled;
          this.prune(0);
        }
        return this.imported;
      }
      case 'create': {
        const cwd = p.cwd || homedir();
        if (!isAbsolute(cwd) || !(await stat(cwd)).isDirectory()) {
          throw Error('Choose a project folder.');
        }
        const entry = {
          cwd,
          draft: true,
          folders: p.folders,
          id: 'claude:' + randomUUID(),
          model: p.model,
          owned: true,
          projectId: p.projectId,
          readState: readState(false),
          title: 'New chat',
          updatedAt: Date.now(),
        };
        this.save(entry);
        return this.describe(entry);
      }
      case 'list':
        return this.list(p);
      case 'inspect': {
        const parent = p.threadId.split(':').slice(0, 2).join(':');
        const entry = await this.get(parent);
        if (entry.archived) {
          return;
        }
        const live = this.live.get(parent)?.worker.inspect(p);
        if (live || parent !== p.threadId || entry.draft) {
          return live;
        }
        return this.history.inspect(p);
      }
      case 'prefetch':
        return;
      case 'read':
      case 'resume':
        return this.read(p.threadId);
      case 'history': {
        const { items } = await this.read(p.threadId);
        return { items: p.promptsOnly ? items.filter((item) => item.type === 'user') : items };
      }
      case 'phoneRead': {
        const id = p.threadId;
        const thread = await this.read(id);
        // Older relays still expect the full session. Page before adding delivery
        // receipts and serializing the reply for clients that support it.
        const end =
          p.paged && p.cursor
            ? thread.items.findIndex((row) => row.id === p.cursor)
            : thread.items.length;
        if (end < 0) {
          throw Error('Invalid cursor');
        }
        const start = p.paged ? Math.max(0, end - 40) : 0;
        const items = p.paged ? thread.items.slice(start, end) : thread.items;
        const receipts = new Map(
          this.db
            .prepare(
              'SELECT turn,receipt FROM receipts WHERE chat=? AND accepted=1 AND turn IN (SELECT value FROM json_each(?))',
            )
            .all(
              id,
              JSON.stringify(
                items.filter((item) => item.type === 'user').map((item) => item.turnId),
              ),
            )
            .map((row) => [row.turn, row.receipt]),
        );
        return {
          ...thread,
          ...(p.paged && { nextCursor: start ? items[0].id : null }),
          items: items.map((item) =>
            item.type === 'user' ? { ...item, receipt: receipts.get(item.turnId) } : item,
          ),
          requests: p.cursor ? [] : (this.live.get(id)?.worker.snapshot().requests ?? []),
        };
      }
      case 'requests':
        return [...this.live.values()].flatMap((l) => l.worker.snapshot().requests);
      case 'respond': {
        for (const [key, { worker }] of this.live) {
          if (
            (!p.threadId || p.threadId === key) &&
            worker.snapshot().requests.some((req) => req.id === p.id)
          ) {
            return worker.respond(p);
          }
        }
        throw Error('This request is no longer pending.');
      }
      case 'interrupt': {
        const worker = this.live.get(p.threadId)?.worker;
        if (!worker?.status().active || (p.turnId && worker.status().turnId !== p.turnId)) {
          throw Error('This turn has ended.');
        }
        return worker.interrupt();
      }
      case 'steer':
        throw Error('Queue this message until Claude Code finishes.');
    }
    const id = p.threadId;
    if (typeof id !== 'string' || !id.startsWith('claude:')) {
      throw Error(unavailable);
    }
    if (method === 'rename') {
      const title = p.title.trim();
      if (!title) {
        throw Error('Enter a title for this chat.');
      }
      const entry = this.entries.get(id);
      const operation = this.busy.get(id);
      if (
        entry &&
        this.visible(entry) &&
        (operation === 'send' ||
          operation === 'phoneSend' ||
          this.live.get(id)?.worker.status().active)
      ) {
        return this.setTitle(entry, title, true);
      }
    }
    if (this.busy.has(id)) {
      throw Error('This chat is already being updated.');
    }
    this.busy.set(id, method);
    try {
      const entry = await this.get(id);
      switch (method) {
        case 'send':
          return await this.send(entry, p);
        case 'phoneSend': {
          if (!p.receipt) {
            throw Error('Missing message receipt.');
          }
          return await this.send(
            entry,
            {
              app: p.app,
              device: 'iphone',
              effort: p.model ? p.effort : entry.effort,
              images: p.images,
              model: p.model ?? entry.model,
              reviews: p.reviews,
              text: p.text,
              threadId: id,
            },
            p.receipt,
          );
        }
        case 'mark': {
          if (entry.readState && p.expectedRevision !== entry.readState.revision) {
            return entry.readState;
          }
          const state = readState(p.unread);
          entry.readState = state;
          this.save(entry);
          this.options.emit({ readState: state, threadId: id, type: 'readState' });
          return state;
        }
        case 'assign':
          entry.projectId = p.projectId ?? undefined;
          this.save(entry);
          this.options.emit({ projectId: entry.projectId, threadId: id, type: 'move' });
          return;
        case 'branch': {
          await this.writable(entry);
          const fork = await this.history.branch(id, p.lastTurnId);
          const next = this.register(
            fork,
            true,
            p.projectId === undefined ? entry.projectId : (p.projectId ?? undefined),
          );
          Object.assign(next, { effort: entry.effort, folders: entry.folders, model: entry.model });
          this.save(next);
          return { ...this.describe(next), items: fork.items };
        }
        case 'rename': {
          if (!entry.draft) {
            await this.writable(entry);
            await this.history.rename(id, p.title);
          }
          return this.setTitle(entry, p.title.trim(), !!entry.draft);
        }
        case 'archive':
        case 'restore':
        case 'delete': {
          await this.writable(entry);
          this.live.get(id)?.worker.close();
          if (!entry.draft) {
            await this.history[method](id);
          }
          if (method === 'delete') {
            this.db.prepare('DELETE FROM chats WHERE id=?').run(id);
            this.db.prepare('DELETE FROM receipts WHERE chat=?').run(id);
            this.entries.delete(id);
          } else {
            entry.archived = method === 'archive';
            this.save(entry);
          }
          this.options.emit({ change: method, threadId: id, type: 'threadChange' });
          return;
        }
        default:
          throw Error('Unsupported Claude Code action.');
      }
    } finally {
      this.busy.delete(id);
    }
  }
  prune(age: number) {
    for (const [id, live] of this.live) {
      if (!this.busy.has(id) && !live.worker.status().active && Date.now() - live.last >= age) {
        live.worker.close();
      }
    }
    return this.live.size || this.syncingTitles.size;
  }
  close() {
    for (const { worker } of this.live.values()) {
      worker.close();
    }
    this.db.close();
  }
}
