import { useCallback, useSyncExternalStore } from 'react';
import {
  clientSchema,
  createClient,
  dataView,
  useFateClient,
  useView,
  view,
  type EntityOf,
} from 'react-fate';
import type {
  Agent,
  CodexEvent,
  Item,
  Mention,
  Model,
  QueuedMessage,
  Request,
  Thread,
  Usage,
} from '../codex/types.ts';
import { flushNotes, getPinnedNotes, readNotes, saveNotes } from '../notes/state.ts';
import type { NoteAttachment } from '../notes/types.ts';
import type { ReviewTarget } from '../review/types.ts';
import { reviews } from './artifacts.ts';
import { outstanding, type Submission } from './delivery.ts';
import { isClaude, migrateModels, newChatModel, providerFor } from './models.ts';
import { groupProjects, membership, ungrouped, type Project } from './projects.ts';
export type { Project } from './projects.ts';
import type { AgentConfig, AgentMode, Artifact } from '../electron/bridge.ts';
import {
  addReference,
  fileReference,
  imagePaths,
  referenceContext,
  type References,
} from './references.ts';

export function stored<T>(key: string, initial: T): T {
  try {
    return JSON.parse(localStorage.getItem('gleam:' + key) ?? 'null') ?? initial;
  } catch {
    return initial;
  }
}
export function save<T>(key: string, value: T) {
  localStorage.setItem('gleam:' + key, JSON.stringify(value));
}
type WindowState = {
  active: string;
  editing: string;
  editingTitle: string;
  promptFocus: number;
  query: string;
  settings: boolean;
  side: boolean;
};
const fields = {
  active: true,
  editing: true,
  editingTitle: true,
  promptFocus: true,
  query: true,
  settings: true,
  side: true,
} as const;
const session = dataView<WindowState & { id: string }>('Gleam')({ id: true, ...fields });
export function createWorkspace() {
  const initial: WindowState = {
    active: stored('active', ''),
    editing: '',
    editingTitle: '',
    promptFocus: 0,
    query: '',
    settings: false,
    side: stored('side', true),
  };
  return createClient().registerClientSchema(
    clientSchema({
      roots: { window: { id: 'main', type: 'Gleam' } },
      types: { Gleam: { defaults: (id) => ({ id, ...initial }), view: session } },
    }),
    (services) => ({
      'window.change': services.mutation('Gleam', {
        input: { parse: (v: Partial<WindowState>) => v },
        resolve: ({ input, store }) => store.patch('Gleam', 'main', input),
      }),
    }),
  );
}
type Client = ReturnType<typeof createWorkspace>;
declare module '@nkzw/fate' {
  interface ClientRegistration {
    client: Client;
  }
}
const windowView = view<EntityOf<Client, 'Gleam'>>()(fields);
export function useWindow() {
  const client = useFateClient();
  const state = useView(windowView, client.ref('Gleam', 'main', windowView));
  const change = useCallback(
    (input: Partial<WindowState>) => {
      if (input.active !== undefined) {
        save('active', input.active);
      }
      if (input.side !== undefined) {
        save('side', input.side);
      }
      void client.mutations.window.change({ input });
    },
    [client],
  );
  return { change, state };
}
export type Selection = { effort: string; fast: boolean; id: string };
export type Settings = {
  browser: boolean;
  capturePlacement: import('../notes/capture.ts').Placement;
  claudeModel?: Selection;
  codexModel?: Selection;
  delivery: 'queue' | 'steer';
  emoji: boolean;
  extensions: boolean;
  icons: boolean;
  modelPicker?: boolean;
  newChatAgent?: 'codex' | 'claude';
  presentation: 'preview' | 'workspace';
  shortcuts: import('./shortcuts.ts').Keymap;
  skillVisibility: import('./skillVisibility.ts').SkillPreferences;
  tint: string;
  tintEnd: string;
};
export const defaults: Settings = {
  browser: false,
  capturePlacement: 'prepend',
  delivery: 'queue',
  emoji: true,
  extensions: false,
  icons: true,
  presentation: 'preview',
  shortcuts: {},
  skillVisibility: {},
  tint: 'blue',
  tintEnd: 'purple',
};
export type Review =
  | { kind: 'code'; target: ReviewTarget }
  | { kind: 'page'; label: string; page: Artifact };
export type Message = {
  attachment?: NoteAttachment;
  context?: string;
  key: string;
  mentions?: Array<Mention>;
  model?: Selection;
  references?: References;
  text: string;
};
export type Chat = Thread & {
  agents: Array<Agent>;
  attaching?: number;
  changeCard?: { after: string | null; revision: string };
  changed?: boolean;
  error?: string;
  jumpToMessage?: string;
  jumpToMockup?: PendingMockup;
  loaded?: boolean;
  loading?: boolean;
  localUnread?: boolean;
  locked?: boolean;
  mockups?: Array<PendingMockup>;
  notes: boolean;
  outline?: { cursor: string; entries: Array<{ id: string; label: string }> };
  override?: Selection;
  paused?: boolean;
  pending?: boolean;
  queue: Array<Message>;
  recover: Array<Submission>;
  references?: References;
  resolvedMockups?: Array<PendingMockup>;
  resume?: Review;
  review?: Review;
  revision: number;
  sendError?: string;
  sending: Array<Submission>;
  sharedQueue?: Array<QueuedMessage>;
  streaming?: boolean;
  visibleCount?: number;
};
type Workspace = {
  agents?: AgentConfig;
  artifacts: string;
  claudeHistory?: boolean;
  collapsed: Array<string>;
  cursor?: string | null;
  error?: string;
  home: string;
  loading: boolean;
  models: Array<Model>;
  offline: { claude: boolean; codex: boolean };
  preferences: Settings;
  projects: Array<Project>;
  requests: Array<Request>;
  threads: Record<string, Chat>;
  usage?: Usage;
  visualizations: string;
};
export const rpc = window.gleam.codex;
const listeners = new Set<() => void>();
let data: Workspace = {
  artifacts: '',
  collapsed: stored<Array<string>>('collapsed', []),
  home: '',
  loading: true,
  models: [],
  offline: { claude: false, codex: false },
  preferences: { ...defaults, ...migrateModels(stored('preferences', {})) },
  projects: [],
  requests: [],
  threads: {},
  visualizations: '',
};
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function snapshot() {
  return data;
}
export const useWorkspace = () => useSyncExternalStore(subscribe, snapshot);
function patch(update: Partial<Workspace>) {
  data = { ...data, ...update };
  if (update.projects || update.offline) {
    shareThreadList();
  }
  for (const run of listeners) {
    run();
  }
}
export async function attachFiles(id: string, files: Array<File>) {
  updateThread(id, { attaching: (data.threads[id]?.attaching ?? 0) + 1 });
  const paths = await Promise.allSettled(files.map((file) => window.gleam.attachmentPath(file)));
  const thread = data.threads[id];
  if (!thread) {
    return;
  }
  let references = thread.references;
  for (const result of paths) {
    if (result.status === 'fulfilled') {
      references = addReference(references, fileReference(result.value));
    } else {
      reportError(result.reason);
    }
  }
  updateThread(id, { attaching: (thread.attaching ?? 1) - 1, references });
}

export function updateThread(id: string, fields: Partial<Chat>) {
  const thread = data.threads[id];
  if (!thread) {
    return;
  }
  if ((fields.items || fields.sharedQueue) && (thread.recover.length || thread.sending.length)) {
    const receipts = [...thread.sending, ...thread.recover];
    const remaining = outstanding(receipts, fields.items ?? thread.items).filter(
      (m) => !m.clientId || !fields.sharedQueue?.some((q) => q.clientId === m.clientId),
    );
    if (remaining.length !== receipts.length) {
      const sending = new Set(thread.sending.map((m) => m.key));
      fields.recover = remaining.filter((m) => !sending.has(m.key));
      fields.sending = remaining.filter((m) => sending.has(m.key));
      if (thread.queue.length) {
        fields.queue = thread.queue.filter(
          (queued) => !sending.has(queued.key) || remaining.some((m) => m.key === queued.key),
        );
      }
    }
  }
  if ('references' in fields) {
    if (fields.references?.length) {
      save('references:' + id, fields.references);
    } else {
      localStorage.removeItem('gleam:references:' + id);
    }
  }
  if ('changeCard' in fields) {
    save('changeCard:' + id, fields.changeCard ?? null);
  }
  if (fields.queue?.length) {
    save('queue:' + id, fields.queue);
  } else if (fields.queue) {
    localStorage.removeItem('gleam:queue:' + id);
  }
  if (fields.sending || fields.recover) {
    save('outbox:' + id, [
      ...(fields.recover ?? thread.recover),
      ...(fields.sending ?? thread.sending).filter((m) => !m.turnId),
    ]);
  }
  if ('localUnread' in fields) {
    if (fields.localUnread) {
      save('unread:' + id, true);
    } else {
      localStorage.removeItem('gleam:unread:' + id);
    }
  }
  if ('override' in fields) {
    save('override:' + id, fields.override ?? null);
  }
  if ('notes' in fields) {
    save('notes:' + id, fields.notes);
  }
  patch({ threads: { ...data.threads, [id]: { ...thread, ...fields } } });
  if ('agents' in fields || 'pending' in fields || 'active' in fields || 'mockups' in fields) {
    shareThreadList();
  }
}
export type PendingMockup = {
  itemId: string;
  label: string;
  path: string;
  remaining: number | null;
  revision: string;
  token: string;
};

// Mirror structural changes only. Streaming text never crosses this bridge.
let sharing = false;
function shareThreadList() {
  if (sharing) {
    return;
  }
  sharing = true;
  queueMicrotask(() => {
    sharing = false;
    const rows = Object.values(data.threads).map((chat) => ({
      agents: chat.agents.map((agent) => agent.id),
      id: chat.id,
      mockups: (chat.mockups ?? []).map(({ label, path, revision }) => ({ label, path, revision })),
      projectID: projectFor(chat)?.id,
      working: workingOn(chat),
    }));
    void window.gleam.mobileThreads(rows).catch(() => {});
  });
}

function saveReviews(
  id: string,
  mockups: Array<PendingMockup>,
  resolvedMockups: Array<PendingMockup>,
) {
  save('mockups:' + id, mockups);
  save('resolvedMockups:' + id, resolvedMockups);
  updateThread(id, { mockups, resolvedMockups });
}

export function resolveReview(id: string, entry: PendingMockup, reopen = false) {
  const thread = data.threads[id];
  const open = thread?.mockups ?? [],
    closed = thread?.resolvedMockups ?? [];
  const current = (reopen ? closed : open).find(
    (m) => m.path === entry.path && m.token === entry.token,
  );
  if (!current) {
    return;
  }
  const next = { ...current, token: crypto.randomUUID() };
  saveReviews(
    id,
    reopen ? [next, ...open] : open.filter((m) => m !== current),
    reopen ? closed.filter((m) => m !== current) : [next, ...closed],
  );
}

// The revision belongs to the HTML, independent of edits to the decision file.
export function markChoices(id: string, entry: Omit<PendingMockup, 'token'>) {
  const thread = data.threads[id];
  if (!thread) {
    return;
  }
  const open = thread.mockups ?? [],
    closed = thread.resolvedMockups ?? [];
  const resolved = closed.find((m) => m.path === entry.path);
  const previous = resolved ?? open.find((m) => m.path === entry.path);
  if (!previous && entry.remaining === 0) {
    return;
  }
  if (previous?.revision === entry.revision) {
    if (resolved && entry.remaining !== 0) {
      return;
    }
    if (previous.itemId === entry.itemId && previous.remaining === entry.remaining) {
      return;
    }
  }
  if (
    previous &&
    entry.remaining !== 0 &&
    previous.itemId !== entry.itemId &&
    thread.items.findIndex((i) => i.id === previous.itemId) >
      thread.items.findIndex((i) => i.id === entry.itemId)
  ) {
    return;
  }
  const mockups = open.filter((m) => m.path !== entry.path);
  if (entry.remaining !== 0) {
    const same = previous?.revision === entry.revision;
    mockups.push({ ...entry, token: same ? previous.token : crypto.randomUUID() });
    const order = new Map(thread.items.map((item, index) => [item.id, index]));
    mockups.sort((a, b) => (order.get(b.itemId) ?? -1) - (order.get(a.itemId) ?? -1));
  }
  saveReviews(
    id,
    mockups,
    closed.filter((m) => m.path !== entry.path),
  );
}

async function checkChoices(id: string, itemId: string, path: string, label: string) {
  const current = () =>
    data.threads[id]?.mockups?.find((m) => m.path === path) ??
    data.threads[id]?.resolvedMockups?.find((m) => m.path === path);
  const previous = current();
  const progress = await window.gleam.remainingChoices(path).catch(() => null);
  if (progress && previous === current()) {
    markChoices(id, {
      itemId,
      label: label || path.split('/').at(-1) || 'Mockup',
      path,
      remaining: progress.remaining,
      revision: progress.revision,
    });
  }
}
export function refreshChoices() {
  for (const t of Object.values(data.threads)) {
    for (const m of [...(t.mockups ?? []), ...(t.resolvedMockups ?? [])]) {
      void checkChoices(t.id, m.itemId, m.path, m.label);
    }
  }
}
export async function toggleNotes({ id, notes }: Pick<Chat, 'id' | 'notes'>) {
  if (!notes || (await flushNotes())) {
    updateThread(id, { notes: !notes });
  }
}

export function isUnread(t: Chat) {
  return t.readState ? !!t.readState.firstUnread : !!t.localUnread;
}

// Navigation, pointer and focus events can all acknowledge the same receipt.
const pendingReads = new WeakSet<NonNullable<Chat['readState']>>();
export async function markUnread(id: string, unread: boolean) {
  const chat = data.threads[id];
  if (!chat || isUnread(chat) === unread) {
    return;
  }
  const receipt = chat.readState;
  if (!receipt) {
    // Unsaved drafts and older servers don't have durable receipts.
    updateThread(id, { localUnread: unread });
    return;
  }
  if (!unread) {
    if (pendingReads.has(receipt)) {
      return;
    }
    pendingReads.add(receipt);
  }
  try {
    const next = await rpc('mark', { expectedRevision: receipt.revision, threadId: id, unread });
    // A notification for a newer message may already have arrived.
    if (data.threads[id]?.readState?.revision === receipt.revision) {
      updateThread(id, { readState: next });
    }
  } finally {
    pendingReads.delete(receipt);
  }
}

export function workingOn(t: Chat) {
  return t.pending || t.active || t.agents.some(running);
}
export const running = (a: Agent) =>
  ['pendingInit', 'running', 'active', 'inProgress'].includes(a.status);

export function settings(fields: Partial<Settings>) {
  const preferences = { ...data.preferences, ...fields };
  save('preferences', preferences);
  patch({ preferences });
}
export function reportError(error: unknown) {
  patch({
    error: error
      ? (error instanceof Error
          ? error.message
          : typeof error === 'string'
            ? error
            : 'Something went wrong'
        ).replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
      : undefined,
  });
}
export function attempt(op: Promise<unknown>) {
  void op.catch(reportError);
}
export function fromThread(t: Thread): Chat {
  const queue = stored<Array<Message>>('queue:' + t.id, []);
  return {
    ...t,
    agents: [],
    changeCard: stored('changeCard:' + t.id, undefined),
    localUnread: stored('unread:' + t.id, false),
    mockups: stored<Array<PendingMockup>>('mockups:' + t.id, []),
    notes: stored('notes:' + t.id, false),
    override: stored('override:' + t.id, undefined),
    paused: !!queue.length,
    queue,
    recover: stored<Array<Submission>>('outbox:' + t.id, []).filter(
      (m) =>
        !queue.some((q) => q.key === m.key) &&
        (m.clientId || m.text !== stored('draft:' + t.id, '')),
    ),
    references: stored<References | undefined>('references:' + t.id, undefined),
    resolvedMockups: stored<Array<PendingMockup>>('resolvedMockups:' + t.id, []),
    revision: 0,
    sending: [],
  };
}
function projects(native: Array<Project>, threads: Array<Thread>, home = data.home) {
  return groupProjects(
    native,
    stored<Array<Project>>('projects', []),
    threads,
    moves,
    home,
    stored<Array<string>>('projectOrder', []),
  );
}
export function reorderProject(id: string, before?: string) {
  const project = data.projects.find((p) => p.id === id);
  if (!project || id === ungrouped || id === before) {
    return;
  }
  const next = data.projects.filter((p) => p !== project);
  const index = next.findIndex((p) => p.id === (before ?? ungrouped));
  next.splice(index < 0 ? next.length : index, 0, project);
  save(
    'projectOrder',
    next.filter((p) => p.id !== ungrouped).map((p) => p.id),
  );
  patch({ projects: next });
}
export function upsert(project: Project) {
  const keep = (p: Project) => p.id !== project.id;
  save('projects', [project, ...stored<Array<Project>>('projects', []).filter(keep)]);
  patch({
    projects: data.projects.some((p) => !keep(p))
      ? data.projects.map((p) => (keep(p) ? p : project))
      : [project, ...data.projects],
  });
}
const moves = stored<Record<string, string>>('moves', {});
function assignLocal(id: string, projectId: string) {
  moves[id] = projectId;
  save('moves', moves);
}
export function projectFor(t: Thread, list = data.projects) {
  return membership(t, list, moves);
}
export function foldersFor(t: Thread) {
  const project = projectFor(t);
  return project?.id === ungrouped || (project?.native && !t.projectId)
    ? undefined
    : project?.folders;
}
export async function move(t: Chat, p: Project) {
  if (p.native || t.projectId) {
    await rpc('assign', { projectId: p.native ? p.id : null, threadId: t.id });
  }
  assignLocal(t.id, p.id);
  updateThread(t.id, { projectId: p.native ? p.id : undefined });
  shareThreadList();
}
function merge(threads: Array<Thread>, replaceClaude = false) {
  const updated = { ...data.threads };
  if (replaceClaude) {
    for (const id of Object.keys(updated)) {
      if (isClaude(id)) {
        delete updated[id];
      }
    }
  }
  for (const t of threads) {
    if (t.parentId) {
      continue;
    }
    const current = data.threads[t.id];
    updated[t.id] = current
      ? {
          ...current,
          active: data.offline[providerFor(t.id)] ? t.active : current.active,
          blocker: t.blocker,
          blockerID: t.blockerID,
          desktopProjectId: t.desktopProjectId,
          projectId: t.projectId,
          readState: t.readState ?? current.readState,
        }
      : fromThread(t);
  }
  if (replaceClaude && Object.keys(data.threads).length) {
    // Claude's rows arrive separately after a history preference change.
    return Object.fromEntries(
      Object.entries(updated).sort(([, a], [, b]) => b.updatedAt - a.updatedAt),
    );
  }
  return updated;
}
// Codex may only materialize a new thread after its first turn. Retain enough
// information to reopen unsent drafts without keeping any chat history.
const emptyChats = stored<Record<string, string>>('emptyChats', {});
function markEmpty(id: string, cwd?: string) {
  if (cwd) {
    emptyChats[id] = cwd;
  } else {
    delete emptyChats[id];
  }
  save('emptyChats', emptyChats);
}
async function restoreDrafts(threads: Record<string, Chat>, native: Array<Project>) {
  for (const [id, cwd] of Object.entries(emptyChats)) {
    if (threads[id] || isClaude(id)) {
      continue;
    }
    if (
      !stored('draft:' + id, '') &&
      !stored('references:' + id, null) &&
      !stored('notes:' + id, false)
    ) {
      markEmpty(id);
      continue;
    }
    const existing = await rpc('read', { threadId: id }).catch(() => null);
    if (existing) {
      threads[id] = { ...fromThread(existing), loaded: true };
      markEmpty(id);
      continue;
    }
    const projectId = moves[id];
    const p = projects(native, []).find((p) => p.id === projectId);
    const thread = await rpc('create', {
      cwd,
      folders: p?.folders,
      projectId: p?.native ? p.id : undefined,
    }).catch(() => null);
    if (!thread) {
      continue;
    }
    for (const prefix of [
      'gleam:draft:',
      'gleam:references:',
      'gleam:notes:',
      'gleam:override:',
      'gleam:unread:',
      'gleam.notes.v1:',
    ]) {
      const value = localStorage.getItem(prefix + id);
      if (value !== null) {
        localStorage.setItem(prefix + thread.id, value);
        localStorage.removeItem(prefix + id);
      }
    }
    if (stored('active', '') === id) {
      save('active', thread.id);
    }
    delete moves[id];
    if (projectId) {
      assignLocal(thread.id, projectId);
    }
    markEmpty(id);
    markEmpty(thread.id, cwd);
    threads[thread.id] = { ...fromThread(thread), loaded: true };
  }
}
// Keep status notifications that race the initial thread list and history reads.
const activity = new Map<string, boolean>();
export async function chooseAgents(mode: AgentMode) {
  if (data.loading) {
    return;
  }
  if (
    mode !== 'auto' &&
    Object.values(data.threads).some(
      (t) =>
        providerFor(t.id) !== mode &&
        (t.active ||
          t.pending ||
          t.sending.length ||
          t.attaching ||
          data.requests.some((r) => (r.rootThreadId ?? r.threadId) === t.id)),
    )
  ) {
    throw Error('Finish the active chats before turning their agent off.');
  }
  if (!(await flushNotes())) {
    throw Error('Resolve the note conflict before switching agents.');
  }
  await start(mode);
}
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let retries = 0;
let generation = 0;
function reconnect() {
  if (reconnectTimer || retries >= 6 || stored<AgentMode>('agents', 'auto') === 'claude') {
    return;
  }
  const attemptId = ++generation;
  reconnectTimer = setTimeout(
    async () => {
      reconnectTimer = undefined;
      if (!data.offline.codex || data.loading) {
        return;
      }
      try {
        // Use a Codex-only read to establish the connection. Combined reads
        // can succeed with Claude alone, even while Codex is unreachable.
        const native = await rpc('projects', {});
        const [page, requests] = await Promise.all([
          rpc('list', { limit: 100 }),
          rpc('requests', {}),
        ]);
        if (attemptId !== generation) {
          return;
        }
        const threads = merge(page.threads);
        retries = 0;
        patch({
          error: undefined,
          offline: { ...data.offline, codex: false },
          projects: projects(native, Object.values(threads)),
          requests,
          threads,
        });
        attempt(rpc('usage', {}));
      } catch {
        if (attemptId === generation) {
          reconnect();
        }
      }
    },
    Math.min(1000 * 2 ** retries++, 30_000),
  );
}

export async function start(mode = stored<AgentMode>('agents', 'auto')) {
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  generation++;
  retries = 0;
  try {
    patch({ error: undefined, loading: true });
    const agents = await window.gleam.agents(mode);
    // Cloud windows already use an isolated profile per origin.
    save('agents', agents.mode);
    const useCodex = agents.codex && agents.mode !== 'claude';
    const useClaude = agents.claude && agents.mode !== 'codex';
    patch({ agents });
    const [info, page, native, models, account] = await Promise.all([
      window.gleam.info(),
      rpc('list', { limit: 100 }),
      rpc('projects', {}).catch(() => []),
      rpc('models', {}),
      rpc('account', {}),
    ]);
    if (account.signedIn) {
      void rpc('usage', {}).catch(() => {});
    }
    const hasClaude = models.some((m) => isClaude(m.id));
    const claudeHistory = hasClaude
      ? await rpc('claudeHistory', {}).catch((error) => {
          reportError(error);
          return undefined;
        })
      : undefined;
    const threads = merge(page.threads, data.claudeHistory !== claudeHistory);
    for (const id of Object.keys(threads)) {
      if (isClaude(id) ? !useClaude : !useCodex) {
        delete threads[id];
      }
    }
    if (useCodex) {
      await restoreDrafts(threads, native);
    }
    const active = stored('active', '');
    if (useCodex && active && !threads[active] && !isClaude(active)) {
      const existing = await rpc('read', { threadId: active }).catch(() => null);
      if (existing) {
        threads[active] = { ...fromThread(existing), loaded: true };
      }
    }
    // Reading restored chats can discover outstanding questions.
    const requests = await rpc('requests', {});
    patch({
      claudeHistory,
      cursor: page.cursor,
      loading: false,
      models,
      offline: {
        claude: !useClaude || (hasClaude && claudeHistory === undefined),
        codex: !useCodex,
      },
      ...(!useCodex && { usage: undefined }),
      projects: projects(native, Object.values(threads), info.home),
      requests,
      threads,
      ...info,
    });
    refreshChoices();
    for (const [id, active] of activity) {
      syncActivity(id, active);
    }
    if (!account.signedIn && account.requiresAuth && !hasClaude) {
      reportError('Sign in with codex login, then reconnect.');
    }
  } catch (error) {
    patch({ loading: false, offline: { claude: true, codex: true } });
    reportError(error);
    if (data.agents?.codex && mode !== 'claude') {
      reconnect();
    }
  }
}
export function includeThread(chat: Chat) {
  if (!data.threads[chat.id]) {
    const threads = { ...data.threads, [chat.id]: chat };
    patch({ projects: projects(data.projects, Object.values(threads)), threads });
  }
}
export async function setClaudeHistory(enabled: boolean) {
  const claudeHistory = await rpc('claudeHistory', { enabled });
  const sessions: Array<Thread> = [];
  let cursor: string | undefined;
  do {
    const page = await rpc('list', { claudeOnly: true, cursor, limit: 100 });
    sessions.push(...page.threads);
    cursor = page.cursor ?? undefined;
  } while (cursor);
  const threads = merge(sessions, true);
  patch({
    claudeHistory,
    projects: projects(data.projects, Object.values(threads)),
    requests: data.requests.filter((r) => !isClaude(r.threadId) || threads[r.threadId]),
    threads,
  });
}
export async function moreThreads() {
  const page = await rpc('list', { cursor: data.cursor ?? undefined, limit: 100 });
  const threads = merge(page.threads);
  patch({
    cursor: page.cursor,
    projects: projects(data.projects, Object.values(threads)),
    threads,
  });
}
export function setCollapsed(collapsed: Array<string>) {
  save('collapsed', collapsed);
  patch({ collapsed });
}
export async function restore(t: Thread) {
  await rpc('restore', { threadId: t.id });
  // The sidebar takes the first five chats in insertion order.
  const threads = { [t.id]: data.threads[t.id] ?? fromThread(t), ...data.threads };
  const list = projects(data.projects, Object.values(threads));
  const project = projectFor(t, list);
  if (project && data.collapsed.includes(project.id)) {
    setCollapsed(data.collapsed.filter((id) => id !== project.id));
  }
  patch({ projects: list, threads });
}
export async function remove(t: Thread, permanent: boolean) {
  await rpc(permanent ? 'delete' : 'archive', { threadId: t.id });
  markEmpty(t.id);
  const threads = { ...data.threads };
  delete threads[t.id];
  if (permanent) {
    for (const key of [
      'draft',
      'promptRevision',
      'references',
      'pausedDraft',
      'mentions',
      'queue',
      'override',
      'notes',
      'outbox',
      'mockups',
      'resolvedMockups',
      'unread',
    ]) {
      localStorage.removeItem('gleam:' + key + ':' + t.id);
    }
    localStorage.removeItem('gleam.notes.v1:' + t.id);
    delete moves[t.id];
    save('moves', moves);
  }
  if (stored('active', '') === t.id) {
    save('active', '');
  }
  patch({ threads });
  shareThreadList();
}
export async function rename(t: Chat, title: string) {
  await rpc('rename', { threadId: t.id, title });
  updateThread(t.id, { title });
}
export async function create(project: Project, origin?: Chat, lastTurnId?: string, model?: string) {
  const cwd = origin?.cwd || project.folders[0];
  const folders = origin ? foldersFor(origin) : project.folders;
  const t = origin
    ? await rpc('branch', {
        cwd,
        folders,
        lastTurnId,
        projectId: project.native ? project.id : null,
        threadId: origin.id,
      })
    : await rpc('create', {
        cwd,
        folders,
        model: model ?? newChatModel(data.models, data.preferences),
        projectId: project.native ? project.id : undefined,
      });
  if (origin) {
    // Each branch has its own tab layout pointing to the same Markdown files.
    saveNotes(t.id, readNotes(origin.id));
    save('notes:' + t.id, origin.notes);
    // Cards rediscover open choices when mounted. Keep dismissals for inherited
    // revisions too, including those on older pages of the conversation.
    const source = data.threads[origin.id] ?? origin;
    const cutoff = lastTurnId
      ? source.items.findLastIndex((item) => item.turnId === lastTurnId)
      : source.items.length - 1;
    const excluded = new Set(source.items.slice(cutoff + 1).map((item) => item.id));
    const resolved = source.resolvedMockups?.filter((m) => !excluded.has(m.itemId));
    if (resolved?.length) {
      save('resolvedMockups:' + t.id, resolved);
    }
  }
  if (!isClaude(t.id) && (!origin || !origin.items.length)) {
    markEmpty(t.id, cwd);
  }
  if (project.native) {
    t.projectId = project.id;
  }
  assignLocal(t.id, project.id);
  patch({ threads: { [t.id]: { ...fromThread(t), loaded: true }, ...data.threads } });
  shareThreadList();
  return t.id;
}
function upsertById<T extends { id: string }>(items: Array<T>, item: T) {
  const index = items.findLastIndex((i) => i.id === item.id);
  return index === -1 ? [...items, item] : items.with(index, item);
}
// A history read can overlap hundreds of streaming updates. Merge once
// in history order and let live items replace older versions in place.
function mergeItems(history: Array<Item>, live: Array<Item>) {
  const items = new Map(history.map((item) => [item.id, item]));
  for (const item of live) {
    items.set(item.id, item);
  }
  return [...items.values()];
}
// Look past the visible page only for an unacknowledged write. Stop at
// the previous prompt and never insert old pages into the visible chat.
async function reconcile(id: string, result: Thread) {
  const pending = data.threads[id]?.recover.filter((m) => m.clientId) ?? [];
  let missing = outstanding(pending, result.items);
  const seen = new Set<string>();
  let cursor = result.cursor;
  let items = result.items;
  while (
    cursor &&
    !seen.has(cursor) &&
    missing.some((m) => !m.after || !items.some((i) => i.id === m.after))
  ) {
    seen.add(cursor);
    const page = await rpc('history', { cursor, threadId: id });
    missing = outstanding(missing, page.items);
    items = page.items;
    cursor = page.cursor;
  }
  const matched = new Set(pending.filter((m) => !missing.includes(m)).map((m) => m.key));
  if (matched.size && data.threads[id]) {
    updateThread(id, { recover: data.threads[id].recover.filter((m) => !matched.has(m.key)) });
  }
}

const queueReads = new Map<string, symbol>();
export async function refreshQueue(id: string) {
  if (isClaude(id) || !data.threads[id] || data.offline.codex || id in emptyChats) {
    return;
  }
  const token = Symbol();
  queueReads.set(id, token);
  try {
    const sharedQueue = await rpc('queue', { threadId: id });
    if (queueReads.get(id) === token) {
      const current = data.threads[id];
      updateThread(id, { sharedQueue: sharedQueue ?? [] });
      // Consumption races the next turn/start. Confirm the writer is
      // idle before draining any context-bearing messages behind it.
      if (
        current?.sharedQueue?.length &&
        !sharedQueue?.length &&
        current.queue.length &&
        !current.active &&
        !current.paused &&
        !current.loading
      ) {
        attempt(load(id, true));
      }
    }
  } finally {
    if (queueReads.get(id) === token) {
      queueReads.delete(id);
    }
  }
}
export async function resumeQueue(id: string) {
  const t = data.threads[id];
  if (!t || t.pending || t.active) {
    return;
  }
  if (t.sharedQueue?.length) {
    try {
      await rpc('resumeQueue', { queuedSubmissionId: t.sharedQueue[0].queuedId, threadId: id });
    } finally {
      attempt(load(id, true));
    }
  } else {
    updateThread(id, { paused: false });
    drain(id);
  }
}
export async function removeQueued(id: string, message: Message & { queuedId?: string }) {
  if (message.queuedId) {
    const deleted = await rpc('dequeue', { queuedSubmissionId: message.queuedId, threadId: id });
    attempt(refreshQueue(id));
    if (!deleted) {
      throw Error('This message already started or was removed.');
    }
    updateThread(id, {
      sharedQueue: data.threads[id]?.sharedQueue?.filter((q) => q.queuedId !== message.queuedId),
    });
  } else {
    updateThread(id, { queue: data.threads[id].queue.filter((q) => q.key !== message.key) });
  }
}
export async function load(id: string, force = false) {
  const t = data.threads[id];
  if (t && !t.loading && !t.recover.length) {
    attempt(refreshQueue(id));
  }
  if (!t || t.loading || (!force && t.loaded && !t.recover.length)) {
    return;
  }
  updateThread(id, { error: undefined, loading: true });
  try {
    if (t.recover.length) {
      await refreshQueue(id);
    }
    const result = await rpc('read', { threadId: id });
    if (!isClaude(id) && t.recover.length) {
      await reconcile(id, result);
    }
    const current = data.threads[id];
    if (!current) {
      return;
    }
    if (!projectFor(result)) {
      patch({ projects: projects(data.projects, [...Object.values(data.threads), result]) });
    }
    const items =
      current.items === t.items ? result.items : mergeItems(result.items, current.items);
    if (current.streaming || current.revision !== t.revision) {
      updateThread(id, { items, loaded: true, loading: false });
    } else {
      updateThread(id, {
        ...result,
        items,
        loaded: true,
        loading: false,
        readState:
          current.readState === t.readState
            ? (result.readState ?? current.readState)
            : current.readState,
      });
      if (!result.active && !activity.get(id)) {
        drain(id);
      }
    }
  } catch (error) {
    updateThread(id, { error: String(error), loading: false });
  } finally {
    const active = activity.get(id);
    if (active !== undefined && !data.loading) {
      syncActivity(id, active);
    }
  }
}
export async function history(t: Chat, until?: string, beforeInsert?: () => void) {
  let cursor = t.cursor;
  const pages: Array<Array<Item>> = [];
  const seen = new Set<string>();
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const page = await rpc('history', { cursor, threadId: t.id });
    pages.push(page.items);
    cursor = page.cursor;
    if (!until || page.items.some((item) => item.id === until)) {
      break;
    }
  }
  const latest = data.threads[t.id];
  if (!latest || latest.cursor !== t.cursor) {
    return latest?.items ?? [];
  }
  const items = [...pages.reverse().flat(), ...latest.items];
  beforeInsert?.();
  updateThread(t.id, { cursor: seen.has(cursor ?? '') ? undefined : cursor, items });
  return items;
}
export async function send(id: string, msg: Message, steer = false, queued = false) {
  const t = data.threads[id];
  if (!t || t.pending) {
    throw Error('Wait for the current message to be accepted.');
  }
  const claude = isClaude(id);
  const clientId = claude ? undefined : 'gleam-desktop-' + msg.key;
  if (queued && (claude || t.queue.length)) {
    updateThread(id, { queue: [...t.queue, msg] });
    return true;
  }
  const notes = getPinnedNotes(id);
  const context = [
    notes.length && 'Pinned references (read only): ' + JSON.stringify(notes),
    referenceContext(msg.references),
    ...(msg.mentions ?? []).map((m) => {
      if (m.kind === 'skill') {
        return '';
      }
      if (m.kind === 'chat') {
        return (
          'Referenced chat (latest reply excerpt): ' +
          JSON.stringify({ excerpt: m.excerpt, id: m.path, title: m.label })
        );
      }
      return (
        (m.kind === 'note' ? 'Read-only note: ' : 'Local path: ') +
        JSON.stringify({ label: m.label, path: m.path })
      );
    }),
    msg.context,
    msg.attachment && JSON.stringify(msg.attachment),
  ]
    .filter(Boolean)
    .join('\n');
  updateThread(id, {
    error: undefined,
    locked: false,
    pending: true,
    sendError: undefined,
    sending: [
      ...t.sending,
      {
        ...msg,
        after: t.items.findLast((item) => item.type === 'user')?.id ?? null,
        clientId,
        queued,
      },
    ],
  });
  try {
    if (!(await flushNotes())) {
      throw Error('Resolve the note conflict before sending.');
    }
    const model = msg.model && isClaude(msg.model.id) === claude ? msg.model : undefined;
    const params = {
      clientUserMessageId: clientId,
      context,
      cwd: t.cwd,
      effort: model?.effort || undefined,
      fast: claude ? undefined : model?.fast,
      folders: foldersFor(t),
      images: imagePaths(msg.references),
      model: model?.id,
      reviews: t.mockups
        ?.filter((m) => m.token)
        .map((m) => ({ name: m.path.split('/').at(-1) ?? m.label, token: m.token })),
      skills: claude
        ? undefined
        : msg.mentions
            ?.filter((m) => m.kind === 'skill')
            .map(({ label, path }) => ({ name: label.slice(1), path })),
      text: msg.text,
      threadId: id,
      turnId: steer ? t.turnId : undefined,
    };
    if (queued && clientId) {
      const shared = await rpc('enqueue', {
        ...params,
        clientUserMessageId: clientId,
        inherit: !t.override && !data.preferences.codexModel,
      });
      const current = data.threads[id];
      if (!current) {
        return true;
      }
      updateThread(id, {
        pending: false,
        ...(!shared && { queue: [...current.queue, msg] }),
        recover: current.recover.filter((m) => m.key !== msg.key),
        sending: current.sending.filter((m) => m.key !== msg.key),
      });
      if (shared) {
        attempt(refreshQueue(id));
      } else {
        drain(id);
      }
      return true;
    }
    const { turnId } = await rpc(steer ? 'steer' : 'send', params);
    const current = data.threads[id];
    if (!current) {
      return false;
    }
    if (id in emptyChats) {
      markEmpty(id);
    }
    const queue = current.queue.filter((m) => m.key !== msg.key);
    updateThread(id, {
      pending: false,
      queue,
      ...(current.recover.some((m) => m.key === msg.key)
        ? { recover: current.recover.filter((m) => m.key !== msg.key) }
        : null),
      // Acceptance ends durable recovery. Keep only the visual echo until
      // Codex sends its user item, which may arrive before or after this RPC.
      sending: current.sending.map((m) => (m.key === msg.key ? { ...m, turnId } : m)),
      ...(current.revision === t.revision ? { active: true, turnId } : null),
    });
    drain(id);
    return true;
  } catch (error) {
    const message = String(error).replace(
      /^Error: (?:Error invoking remote method '[^']+': (?:Error: )?)?/,
      '',
    );
    const locked = !isClaude(id) && /already has an active writer/i.test(message);
    const current = data.threads[id];
    if (current) {
      // An echoed user item is stronger evidence than a lost RPC response.
      if (!current.sending.some((m) => m.key === msg.key)) {
        updateThread(id, { pending: false });
        return !current.recover.some((m) => m.key === msg.key);
      }
      const uncertain = clientId && /timed out|disconnect|connection closed/i.test(message);
      updateThread(id, {
        ...(uncertain && {
          queue: current.queue.filter((m) => m.key !== msg.key),
          recover: [...current.recover, ...current.sending.filter((m) => m.key === msg.key)],
        }),
        locked,
        paused: true,
        pending: false,
        sendError: locked
          ? 'Another Codex session has this chat open. Retry after it closes or send in a new branch.'
          : message,
        sending: current.sending.filter((m) => m.key !== msg.key),
      });
      if (uncertain && !data.offline.codex) {
        attempt(load(id, true));
      }
    }
    return false;
  }
}
export function recoverFailed(id: string, msg: Message, canRestore: boolean) {
  const t = data.threads[id];
  // A disconnect already moved the uncertain send into recovery. Leave it
  // there until the next history read rather than also restoring a draft.
  if (!t || t.recover.some((m) => m.key === msg.key)) {
    return false;
  }
  if (!canRestore || t.references?.length) {
    updateThread(id, {
      recover: [
        ...t.recover,
        {
          ...msg,
          after: t.items.findLast((item) => item.type === 'user')?.id ?? null,
          clientId: isClaude(id) ? undefined : 'gleam-desktop-' + msg.key,
        },
      ],
    });
    return false;
  }
  return true;
}
export function drain(id: string) {
  const t = data.threads[id];
  if (
    !t ||
    t.pending ||
    t.active ||
    t.sharedQueue?.length ||
    !t.queue.length ||
    t.paused ||
    data.offline[providerFor(id)]
  ) {
    return;
  }
  void send(id, t.queue[0]).catch((error) => updateThread(id, { error: String(error) }));
}
// The first status can precede the first message reaching the thread index.
// Only query the affected ID and keep the normal filters for hidden sessions.
async function discoverThread(id: string) {
  for (const delay of [0, 250, 1000]) {
    if (delay) {
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
    if (data.offline[providerFor(id)] || data.threads[id]) {
      return;
    }
    const { threads } = await rpc('list', { threadId: id });
    const thread = threads.find((t) => t.id === id);
    if (thread && !data.threads[id]) {
      const updated = merge([thread]);
      patch({ projects: projects(data.projects, Object.values(updated)), threads: updated });
      return;
    }
  }
}
function syncActivity(id: string, active: boolean) {
  const chat = data.threads[id];
  if (data.loading || chat?.loading) {
    activity.set(id, active);
    return;
  }
  activity.delete(id);
  if (!chat) {
    if (active) {
      attempt(discoverThread(id));
    }
    return;
  }
  if (chat.streaming || chat.pending || chat.active === active) {
    return;
  }
  const visible = stored('active', '') === id;
  updateThread(id, {
    active,
    ...(active ? { blocker: undefined } : null),
    loaded: visible && chat.loaded,
    turnId: undefined,
    updatedAt: Date.now(),
    ...(!active ? { revision: chat.revision + 1 } : null),
  });
  if (visible || chat.queue.length) {
    attempt(load(id, true));
  }
}

// A burst of tokens should paint once per frame. Flush before any other
// event so the authoritative final item always wins, even in a hidden window.
const buffered = new Map<string, Extract<CodexEvent, { type: 'delta' }>>();
let frame: number | undefined;
function flushStream() {
  for (const event of buffered.values()) {
    applyEvent(event);
  }
  buffered.clear();
}
export function receive(event: CodexEvent) {
  if (event.type === 'delta') {
    const previous = buffered.get(event.threadId);
    if (previous?.id === event.id && previous.turnId === event.turnId) {
      previous.text += event.text;
      return;
    }
    if (previous) {
      applyEvent(previous);
    }
    buffered.set(event.threadId, { ...event });
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      flushStream();
    });
    return;
  }
  flushStream();
  applyEvent(event);
}
function applyEvent(event: CodexEvent) {
  if (event.type === 'usage') {
    patch({ usage: event.usage });
    return;
  }
  if (event.type === 'queue') {
    if (data.threads[event.threadId]?.loaded || event.threadId === stored('active', '')) {
      attempt(refreshQueue(event.threadId));
    }
    return;
  }
  if (event.type === 'compatibility') {
    reportError(event.warning);
    return;
  }
  if (event.type === 'disconnected') {
    const provider = event.provider ?? 'codex';
    const affected = (id: string) => providerFor(id) === provider;
    // A failed probe during startup is expected on a Claude-only Mac.
    // start() handles the case where no usable provider is available.
    if (
      provider === 'codex' &&
      (data.loading || data.models.some((m) => isClaude(m.id))) &&
      !data.models.some((m) => affected(m.id)) &&
      !Object.keys(data.threads).some(affected)
    ) {
      return;
    }
    for (const id of activity.keys()) {
      if (affected(id)) {
        activity.delete(id);
      }
    }
    patch({
      offline: { ...data.offline, [provider]: true },
      requests: data.requests.filter((r) => !affected(r.threadId)),
      threads: Object.fromEntries(
        Object.values(data.threads).map((t) => [
          t.id,
          !affected(t.id)
            ? t
            : {
                ...t,
                active: false,
                agents: [],
                loaded: false,
                loading: false,
                paused: true,
                pending: false,
                recover: [
                  ...t.recover,
                  ...t.sending.filter(
                    (m) =>
                      !m.turnId &&
                      !t.queue.some((q) => q.key === m.key) &&
                      (m.clientId || stored('draft:' + t.id, '') !== m.text),
                  ),
                ],
                sending: [],
                streaming: false,
                turnId: undefined,
              },
        ]),
      ),
      usage: provider === 'claude' ? data.usage : undefined,
    });
    reportError(event.error);
    if (provider === 'codex') {
      queueReads.clear();
      reconnect();
    }
    return;
  }
  if (event.type === 'connected') {
    return;
  }
  const id = event.threadId,
    t = data.threads[id];
  if (event.type === 'status') {
    syncActivity(id, event.active);
    return;
  }
  if (event.type === 'request') {
    patch({ requests: upsertById(data.requests, event.request) });
    return;
  }
  if (event.type === 'resolved') {
    patch({ requests: data.requests.filter((r) => r.id !== event.id) });
    return;
  }
  if (!t) {
    return;
  }
  switch (event.type) {
    case 'blocker':
      if (t.blocker !== event.reason || t.blockerID !== event.blockerID) {
        updateThread(id, { blocker: event.reason, blockerID: event.blockerID });
      }
      break;
    case 'readState':
      updateThread(id, { readState: event.readState });
      break;
    case 'item':
      if (event.item.type === 'assistant' && event.item.text.includes('.htm')) {
        for (const link of reviews(event.item.text, [data.artifacts, data.visualizations])) {
          void checkChoices(id, event.item.id, link.path, link.label);
        }
      }
      updateThread(id, {
        changed: t.changed || !!event.item.paths?.length,
        items: upsertById(t.items, event.item),
      });
      break;
    case 'delta': {
      const prev = t.items.findLast((i) => i.id === event.id);
      const item: Item = {
        id: event.id,
        turnId: event.turnId,
        type: 'assistant',
        ...prev,
        text: (prev?.text ?? '') + event.text,
      };
      updateThread(id, { items: upsertById(t.items, item) });
      break;
    }
    case 'diff':
      updateThread(id, { changed: !!event.diff });
      break;
    case 'agent':
      updateThread(id, { agents: upsertById(t.agents, event.agent) });
      break;
    case 'started':
      updateThread(id, {
        active: true,
        blocker: undefined,
        streaming: true,
        turnId: event.turnId,
        updatedAt: Date.now(),
      });
      break;
    case 'completed': {
      if (t.turnId && t.turnId !== event.turnId) {
        break;
      }
      const visible = id === stored('active', '') && document.hasFocus() && !t.review;
      const paused = event.status !== 'completed' || !!event.error;
      if (!paused && t.mockups?.length) {
        const answer = t.items.findLast((i) => i.turnId === event.turnId && i.type === 'assistant');
        const review =
          answer?.resolvedReview && t.mockups.find((m) => m.token === answer.resolvedReview);
        if (review) {
          void window.gleam
            .remainingChoices(review.path)
            .then(({ remaining, revision }) => {
              if (revision === review.revision && remaining !== 0) {
                resolveReview(id, review);
              }
            })
            .catch(reportError);
        }
      }
      updateThread(id, {
        active: false,
        paused,
        recover: paused
          ? [
              ...t.recover,
              ...t.sending.filter(
                (m) => !m.queued && !m.turnId && !t.queue.some((q) => q.key === m.key),
              ),
            ]
          : t.recover,
        revision: t.revision + 1,
        sendError: paused
          ? event.error ||
            (event.status === 'interrupted'
              ? 'Response stopped.'
              : isClaude(id)
                ? 'Claude Code did not complete the turn.'
                : 'Codex did not complete the turn.')
          : undefined,
        // The previous turn can finish while a steer is still in flight.
        sending: t.sending.filter((m) => m.queued || (!paused && !m.turnId)),
        streaming: false,
        turnId: undefined,
        ...(!t.readState && !visible ? { localUnread: true } : null),
      });
      if (visible && t.readState?.firstUnread?.type === 'turn') {
        attempt(markUnread(id, false));
      }
      if (!paused) {
        drain(id);
      }
      break;
    }
    case 'title':
      updateThread(id, { title: event.title });
      break;
  }
}
