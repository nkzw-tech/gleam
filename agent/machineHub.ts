import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  linkSync,
  existsSync,
  rmSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  initialIcon,
  scope,
  localId,
  machineId,
  machineIcons,
  scopedThread,
  scopedEvent,
  scopedItem,
  scopedRequest,
  type Machine,
  type MachineView,
  type MachineAction,
} from './machines.ts';
import type { AgentAPI, AgentEvent, Thread } from './protocol.ts';
import { forwardFile } from './workspaceFiles.ts';

// The local relay and every SSH pairing share this public identifier. Pairing
// keys and route IDs remain private to their own connection.
export function workspaceIdentity(
  data = process.env.GLEAM_DATA ||
    join(
      homedir(),
      process.platform === 'darwin' ? 'Library/Application Support/Gleam' : '.config/Gleam',
    ),
) {
  const dir = join(data, 'workspaces');
  const file = join(dir, 'identity');
  if (!existsSync(file)) {
    mkdirSync(dir, { mode: 0o700, recursive: true });
    const temp = join(dir, randomUUID() + '.tmp');
    writeFileSync(temp, randomUUID(), { flag: 'wx', mode: 0o600 });
    try {
      linkSync(temp, file);
    } catch (error) {
      if (!existsSync(file)) {
        throw error;
      }
    } finally {
      rmSync(temp, { force: true });
    }
  }
  const id = readFileSync(file, 'utf8').trim();
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(id)) {
    throw Error('Invalid workspace identity.');
  }
  return id;
}

export type RouteFields = {
  id?: string;
  images?: Array<string>;
  parentId?: string;
  projectId?: string | null;
  threadId?: string;
};
type RecordOnDisk = { key: string; machine: Machine };
type Hello = {
  agents: Machine['agents'];
  home: string;
  key: string;
  name: string;
  reviewRoots?: Array<string>;
  workspaceID?: string;
};
type Pending = {
  reject: (error: Error) => void;
  resolve: (value: unknown) => void;
  timer: NodeJS.Timeout;
};
export function checkDestination(host: string) {
  if (!/^(?:[a-zA-Z0-9_][\w.-]*@)?[a-zA-Z0-9][\w.-]*$/.test(host) || host.length > 255) {
    throw Error('Enter an SSH host or user@host.');
  }
  return host;
}
// One authenticated stdio channel per machine. Never replay a write on reconnect.
class Channel {
  authenticated = false;
  private next = 0;
  private pending = new Map<number, Pending>();
  private child;
  private ended = false;
  constructor(host: string, event: (e: AgentEvent) => void, ended: () => void) {
    this.child = spawn(
      'ssh',
      [
        '-T',
        '-oBatchMode=yes',
        '-oClearAllForwardings=yes',
        '-oForwardAgent=no',
        '-oForwardX11=no',
        '-oStrictHostKeyChecking=yes',
        '-oConnectTimeout=8',
        '-oServerAliveInterval=12',
        '-oServerAliveCountMax=2',
        '--',
        checkDestination(host),
        // The login shell can be fish. Use sh for the worker lookup and keep
        // the original global CLI as a fallback for existing installations.
        `exec /bin/sh -c 'export PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin:$HOME/Library/pnpm"; worker="\${GLEAM_CLI_HOME:-$HOME/.gleam-mobile/cli}/workers/current/mobile/workspaceHost.mjs"; if [ -f "$worker" ]; then exec node "$worker" workspace serve; fi; exec gleam workspace serve'`,
      ],
      { stdio: ['pipe', 'pipe', 'ignore'] },
    );
    const stop = () => {
      if (this.ended) {
        return;
      }
      this.ended = true;
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(Error('Workspace disconnected. Check SSH access and the remote Gleam CLI.'));
      }
      this.pending.clear();
      ended();
    };
    this.child.once('exit', stop).once('error', stop);
    this.child.stdin.on('error', () => this.close());
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      try {
        const msg = JSON.parse(line);
        if (msg.event) {
          event(msg.event);
          return;
        }
        const p = this.pending.get(msg.id);
        if (!p) {
          return;
        }
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) {
          p.reject(
            msg.refused
              ? Object.assign(Error(msg.error, { cause: 'rpc-rejected' }), { code: msg.code })
              : Error(msg.error),
          );
        } else {
          p.resolve(msg.result);
        }
      } catch {
        this.close();
      }
    });
  }
  async ask<T = unknown>(method: string, params: unknown): Promise<T> {
    if (this.ended) {
      throw Error('Workspace offline.');
    }
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => {
          this.pending.delete(id);
          reject(Error('Workspace request timed out.'));
        },
        method === 'hello' ? 18_000 : 60_000,
      );
      this.pending.set(id, { reject, resolve: (value) => resolve(value as T), timer });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }
  close() {
    this.child.kill();
  }
}
type Peer = {
  again?: boolean;
  busy?: boolean;
  channel?: Channel;
  home?: string;
  next: number;
  record: RecordOnDisk;
  usageAt?: number;
  view: MachineView;
};
const fallback = 'gleam:remote-home';
export class MachineHub {
  private peers = new Map<string, Peer>();
  private file: string;
  private data: string;
  private previous = '';
  private interval?: NodeJS.Timeout;
  private emit: (event: AgentEvent) => void;
  private changed: (views: Array<MachineView>) => void;
  private phone: boolean;
  constructor(
    data: string,
    emit: (event: AgentEvent) => void,
    changed: (views: Array<MachineView>) => void,
    phone = false,
  ) {
    this.data = data;
    this.file = join(data, 'workspaces', 'connections.json');
    this.emit = emit;
    this.changed = changed;
    this.phone = phone;
  }
  views() {
    return [...this.peers.values()].map((p) => p.view);
  }
  private publish() {
    this.changed(this.views());
  }
  private persist() {
    const json = JSON.stringify([...this.peers.values()].map((p) => p.record));
    mkdirSync(join(this.file, '..'), { mode: 0o700, recursive: true });
    const tmp = this.file + '.' + randomUUID();
    writeFileSync(tmp, json, { mode: 0o600 });
    renameSync(tmp, this.file);
    this.previous = json;
  }
  private cacheFile(id: string) {
    return this.file + '.' + id + '.cache';
  }
  private cache(view: MachineView) {
    if (this.phone) {
      return;
    }
    const path = this.cacheFile(view.id);
    const { models, projects, threads } = view;
    try {
      writeFileSync(
        path + '.tmp',
        JSON.stringify({
          models,
          projects,
          threads: threads.map((t) => ({ ...t, active: false, items: [], waiting: undefined })),
        }),
        { mode: 0o600 },
      );
      renameSync(path + '.tmp', path);
    } catch {
      /* Cache failures must not disconnect an active session. */
    }
  }
  private add(record: RecordOnDisk) {
    const peer: Peer = {
      next: 0,
      record,
      view: {
        ...record.machine,
        models: [],
        online: false,
        projects: [],
        requests: [],
        threads: [],
      },
    };
    if (!this.phone) {
      try {
        const { models, projects, threads }: MachineView = JSON.parse(
          readFileSync(this.cacheFile(record.machine.id), 'utf8'),
        );
        if (
          Array.isArray(models) &&
          projects.every((p) => machineId(p.id) === record.machine.id) &&
          threads.every((t) => machineId(t.id) === record.machine.id)
        ) {
          peer.view = {
            ...peer.view,
            models,
            projects,
            threads: threads.filter((t) =>
              record.machine.agents.includes(t.id.startsWith('claude:') ? 'claude' : 'codex'),
            ),
          };
        }
      } catch {
        /* A fresh pairing has no cached directory. */
      }
    }
    this.peers.set(record.machine.id, peer);
    if (!this.interval) {
      this.interval = setInterval(() => {
        for (const p of this.peers.values()) {
          if (Date.now() >= p.next) {
            void this.refresh(p);
          }
        }
      }, 15_000).unref();
    }
    return peer;
  }
  start() {
    this.reload();
  }
  reload() {
    const json = existsSync(this.file) ? readFileSync(this.file, 'utf8') : '';
    if (json === this.previous) {
      return;
    }
    const records: Array<RecordOnDisk> = json ? JSON.parse(json) : [];
    const allowed = records.filter((r) => !this.phone || r.machine.phone !== 'off');
    for (const [id, p] of this.peers) {
      if (
        allowed.some((r) => r.machine.id === id && JSON.stringify(p.record) === JSON.stringify(r))
      ) {
        continue;
      }
      const channel = p.channel;
      this.peers.delete(id);
      p.channel = undefined;
      channel?.close();
    }
    this.previous = json;
    for (const r of allowed) {
      if (!this.peers.has(r.machine.id)) {
        void this.refresh(this.add(r));
      }
    }
    if (!this.peers.size) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
    this.publish();
  }
  close() {
    clearInterval(this.interval);
    this.interval = undefined;
    for (const peer of this.peers.values()) {
      peer.channel?.close();
      peer.channel = undefined;
    }
    this.peers.clear();
    this.previous = '';
  }
  private connect(p: Peer) {
    const id = p.record.machine.id;
    const ch = new Channel(
      p.view.host,
      (e) => {
        if (p.channel !== ch || !ch.authenticated) {
          return;
        }
        if (e.type === 'threadChange' && (e.change === 'archive' || e.change === 'delete')) {
          const removed = scope(id, e.threadId);
          p.view = { ...p.view, threads: p.view.threads.filter((t) => t.id !== removed) };
        }
        if (e.type === 'usage') {
          p.view = { ...p.view, [e.provider === 'claude' ? 'claudeUsage' : 'usage']: e.usage };
          this.publish();
        } else {
          const event = scopedEvent(id, e);
          if (event) {
            this.emit(event);
          }
          if (
            e.type === 'request' ||
            e.type === 'resolved' ||
            e.type === 'completed' ||
            e.type === 'projects' ||
            e.type === 'threadChange'
          ) {
            void this.refresh(p);
          }
        }
      },
      () => {
        if (p.channel !== ch) {
          return;
        }
        p.channel = undefined;
        p.view = { ...p.view, error: 'Workspace offline.', online: false, requests: [] };
        this.publish();
      },
    );
    p.channel = ch;
    return ch;
  }
  private async refresh(p: Peer) {
    if (p.busy) {
      p.again = true;
      return;
    }
    if (p.view.paused || (p.view.wake && !p.channel)) {
      return;
    }
    p.busy = true;
    const id = p.view.id;
    const ch = p.channel ?? this.connect(p);
    try {
      if (!p.view.online) {
        const hello = await ch.ask<Hello>('hello', { agents: p.view.agents, key: p.record.key });
        if (p.channel !== ch || this.peers.get(id) !== p) {
          return;
        }
        if (
          hello.workspaceID &&
          p.record.machine.workspaceID &&
          p.record.machine.workspaceID !== hello.workspaceID
        ) {
          throw Error('The workspace changed. Pair this machine again.');
        }
        if (hello.workspaceID && !this.phone && !p.record.machine.workspaceID) {
          p.record.machine.workspaceID = hello.workspaceID;
          this.persist();
        }
        ch.authenticated = true;
        p.home = hello.home;
        p.view = {
          ...p.view,
          reviewRoots: hello.reviewRoots,
          workspaceID: hello.workspaceID ?? p.record.machine.workspaceID,
        };
      }
      const [projects, page, models, requests] = await Promise.all([
        ch.ask<MachineView['projects']>('projects', {}),
        ch.ask<AgentAPI['list']['result']>('list', { limit: 100 }),
        p.view.online ? p.view.models : ch.ask<MachineView['models']>('models', {}),
        ch.ask<MachineView['requests']>('requests', {}),
      ]);
      if (p.channel !== ch) {
        return;
      }
      if (!p.view.online || !p.usageAt || Date.now() - p.usageAt > 60_000) {
        p.usageAt = Date.now();
        void ch.ask('usage', {}).catch(() => {});
      }
      // A phone has no desktop ‘load more’ control. Keep older app origins,
      // drafts and their original threads addressable after a restart.
      if (this.phone && page.cursor) {
        const cursors = new Set<string>();
        const seen = new Set(page.threads.map((t) => t.id));
        while (page.cursor) {
          if (cursors.has(page.cursor)) {
            throw Error('Repeated workspace cursor.');
          }
          cursors.add(page.cursor);
          const more: AgentAPI['list']['result'] = await ch.ask('list', {
            cursor: page.cursor,
            limit: 100,
          });
          if (p.channel !== ch) {
            return;
          }
          for (const thread of more.threads) {
            if (!seen.has(thread.id)) {
              page.threads.push(thread);
              seen.add(thread.id);
            }
          }
          page.cursor = more.cursor;
        }
      }
      const list = projects.map((project) => ({ ...project, id: scope(id, project.id) }));
      const threads = page.threads.map((t) => this.thread(p, t));
      const expanded =
        p.view.online &&
        p.view.cursor !== undefined &&
        p.view.cursor !== page.cursor &&
        p.view.threads.length > threads.length;
      if (expanded && page.cursor) {
        const seen = new Set(threads.map((t) => t.id));
        for (const t of p.view.threads) {
          if (!seen.has(t.id)) {
            threads.push(t);
          }
        }
      }
      if (!list.length || threads.some((t) => t.projectId === scope(id, fallback))) {
        list.push({ folders: [p.home!], id: scope(id, fallback), name: p.view.name });
      }
      const view = {
        ...p.view,
        cursor: expanded && page.cursor ? p.view.cursor : page.cursor,
        error: undefined,
        models,
        online: true,
        projects: list,
        requests: requests.map((r) => scopedRequest(id, r)),
        threads,
      };
      if (JSON.stringify(view) !== JSON.stringify(p.view)) {
        p.view = view;
        this.cache(view);
        this.publish();
      }
    } catch (error) {
      if (ch !== p.channel) {
        return;
      }
      p.channel = undefined;
      ch.close();
      p.view = { ...p.view, error: String(error), online: false, requests: [] };
      this.publish();
    } finally {
      p.busy = false;
      p.next = Date.now() + 10_000;
      if (p.again && this.peers.get(id) === p) {
        p.again = false;
        void this.refresh(p);
      }
    }
  }
  private thread(p: Peer, t: Thread) {
    return scopedThread(p.view.id, {
      ...t,
      projectId: t.projectId || t.desktopProjectId || fallback,
    });
  }
  async origins(id: string) {
    const p = this.peers.get(id);
    if (this.phone || !p?.channel || !p.view.online) {
      return [];
    }
    const rows = await p.channel.ask<
      Awaited<ReturnType<typeof import('./projectOrigins.ts').projectOrigins>>
    >('origins', {});
    return rows.map(([project, keys]): [string, Array<string>] => [scope(id, project), keys]);
  }
  async manage(action: MachineAction) {
    if (action.type === 'list') {
      return this.views();
    }
    if (this.phone) {
      throw Error('Manage workspaces on the desktop.');
    }
    if (action.type === 'add') {
      const host = checkDestination(action.host.trim());
      if (!/^\d{6}$/.test(action.code)) {
        throw Error('Enter the six-digit code.');
      }
      if (this.views().some((m) => m.host === host)) {
        throw Error('Workspace already added.');
      }
      const channel = new Channel(
        host,
        () => {},
        () => {},
      );
      try {
        const { agents, key, name, workspaceID } = await channel.ask<Hello>('hello', {
          code: action.code,
        });
        // DNS, SSH aliases and tailnet addresses can all point at one profile.
        // Do not create independent thread IDs or leave a new pairing key behind.
        const duplicate =
          workspaceID &&
          (workspaceID === workspaceIdentity(this.data) ||
            this.views().some((m) => m.workspaceID === workspaceID));
        if (duplicate || !agents.length) {
          await channel.ask('revoke', {}).catch(() => {});
          throw Error(
            duplicate ? 'Workspace already added.' : 'No agents available on this machine.',
          );
        }
        const machine: Machine = {
          agents,
          available: agents,
          host,
          icon: initialIcon(name),
          id: randomUUID(),
          name,
          paused: false,
          phone: action.phone,
          workspaceID,
        };
        const p = this.add({ key, machine });
        this.persist();
        this.publish();
        void this.refresh(p);
      } finally {
        channel.close();
      }
    } else {
      const id = action.type === 'update' ? action.machine.id : action.id;
      const p = this.peers.get(id);
      if (!p) {
        throw Error('Unknown workspace.');
      }
      if (action.type === 'more') {
        const { channel, view } = p;
        if (channel && view.online && view.cursor) {
          const more = await channel.ask<AgentAPI['list']['result']>('list', {
            cursor: view.cursor,
            limit: 100,
          });
          if (p.channel === channel && p.view.cursor === view.cursor && this.peers.get(id) === p) {
            const seen = new Set(p.view.threads.map((t) => t.id));
            const extra = more.threads.map((t) => this.thread(p, t)).filter((t) => !seen.has(t.id));
            p.view = {
              ...p.view,
              cursor: more.cursor === view.cursor ? null : more.cursor,
              threads: [...p.view.threads, ...extra],
            };
            this.publish();
          }
        }
        return this.views();
      }
      if (action.type === 'remove') {
        this.peers.delete(id);
        rmSync(this.cacheFile(id), { force: true });
        const ch = p.channel;
        p.channel = undefined;
        if (ch) {
          void ch
            .ask('revoke', {})
            .catch(() => {})
            .finally(() => ch.close());
        }
        if (!this.peers.size) {
          clearInterval(this.interval);
          this.interval = undefined;
        }
      } else if (action.type === 'update') {
        const { agents, icon, links, name, paused, phone, wake } = {
          ...p.record.machine,
          ...action.machine,
        };
        if (
          !name.trim() ||
          !machineIcons.includes(icon) ||
          !['read', 'control', 'off'].includes(phone) ||
          !agents.length ||
          agents.some((a) => !p.record.machine.available?.includes(a))
        ) {
          throw Error('Check workspace settings.');
        }
        const resume = p.view.paused && !paused;
        const reset = paused || agents.join() !== p.view.agents.join();
        p.record.machine = {
          ...p.record.machine,
          agents,
          icon,
          links,
          name: name.trim(),
          paused,
          phone,
          wake,
        };
        if (reset) {
          p.channel?.close();
          p.channel = undefined;
        }
        p.view = {
          ...p.view,
          ...p.record.machine,
          ...(reset
            ? {
                models: [],
                online: false,
                requests: [],
                threads: p.view.threads.filter((t) =>
                  agents.includes(t.id.startsWith('claude:') ? 'claude' : 'codex'),
                ),
              }
            : null),
        };
        if (resume && !p.channel) {
          this.connect(p);
        }
        void this.refresh(p);
      } else if (!p.view.paused && !p.channel) {
        this.connect(p);
        void this.refresh(p);
      }
      this.persist();
      this.publish();
    }
    return this.views();
  }
  async resource<T>(
    threadId: string,
    method: 'artifact' | 'note' | 'upload',
    params: unknown,
  ): Promise<T> {
    const id = machineId(threadId);
    const peer = id && this.peers.get(id);
    if (!id || !peer || !peer.channel || !peer.view.online || peer.view.paused) {
      throw Error('Workspace offline.');
    }
    if (
      this.phone &&
      (method === 'note' ||
        (peer.view.phone !== 'control' &&
          !(
            peer.view.phone === 'read' &&
            method === 'artifact' &&
            ['read', 'describe', 'progress'].includes((params as { action: string }).action)
          )))
    ) {
      throw Error('This workspace is read only.');
    }
    const channel = peer.channel;
    const result = await channel.ask<T>('resource', {
      method,
      params,
      threadId: localId(id, threadId),
    });
    if (channel !== peer.channel || this.peers.get(id) !== peer) {
      throw Error('Workspace disconnected during the request.');
    }
    return result;
  }
  upload(threadId: string, path: string) {
    return forwardFile(path, (part) => this.resource(threadId, 'upload', part));
  }
  async call<M extends keyof AgentAPI>(
    method: M,
    params: AgentAPI[M]['params'],
  ): Promise<AgentAPI[M]['result']>;
  async call(
    method: 'review',
    params: { method: string; threadId: string },
  ): ReturnType<import('./remoteReview.ts').RemoteReview['read']>;
  async call(method: keyof AgentAPI | 'review', params: unknown) {
    const input = { ...(params as RouteFields) };
    const id = machineId(String(input.threadId || input.parentId || input.id || input.projectId));
    if (!id) {
      throw Error('Missing workspace.');
    }
    const peer = this.peers.get(id);
    if (!peer?.channel || !peer.view.online || peer.view.paused) {
      throw Error('Workspace offline. Your draft is still here.');
    }
    if (
      this.phone &&
      peer.view.phone !== 'control' &&
      !(method === 'review' && 'method' in input && input.method === 'changes') &&
      !['history', 'read', 'list', 'inspect', 'picture', 'queue', 'requests'].includes(method)
    ) {
      throw Error('This workspace is read only.');
    }
    for (const field of ['threadId', 'parentId', 'id', 'projectId'] as const) {
      const value = input[field];
      if (typeof value === 'string') {
        input[field] = localId(id, value);
      }
    }
    if (input.projectId === fallback) {
      delete input.projectId;
    }
    if ((input.images as Array<string>)?.length) {
      throw Error('Attach files using the workspace upload channel.');
    }
    const channel = peer.channel;
    const result = await channel.ask(method, input);
    if (channel !== peer.channel || this.peers.get(id) !== peer) {
      throw Error('Workspace disconnected during the request.');
    }
    if (['create', 'branch', 'respond', 'send', 'archive', 'delete', 'rename'].includes(method)) {
      void this.refresh(peer);
    }
    switch (method) {
      case 'create':
      case 'branch':
      case 'resume':
      case 'read':
        return this.thread(peer, result as Thread);
      case 'list': {
        const page = result as AgentAPI['list']['result'];
        return { ...page, threads: page.threads.map((t: Thread) => this.thread(peer, t)) };
      }
      case 'history': {
        const page = result as AgentAPI['history']['result'];
        return {
          ...page,
          items: page.items.map((i: Thread['items'][number]) => scopedItem(id, i)),
        };
      }
      default:
        return result;
    }
  }
}
