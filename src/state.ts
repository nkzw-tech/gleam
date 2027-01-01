import { machineId, type MachineView } from '../agent/machines.ts';
import { capabilitiesFor, readReceipt } from '../agent/protocol.ts';
import type { Agent, AgentEvent, Item, Thread } from '../agent/protocol.ts';
import { nextBranchTitle, sameItem } from '../agent/workspace.ts';
import {
  defaults,
  type Chat,
  type ChatSummary,
  type Message,
  type PendingMockup,
  type Settings,
  type Workspace,
} from './workspaceModel.ts';
export {
  defaults,
  type Chat,
  type ChatSummary,
  type Message,
  type PendingMockup,
  type Review,
  type Selection,
  type Settings,
  type Workspace,
} from './workspaceModel.ts';
export { fromThread } from './storage.ts';
import { flushNotes, getPinnedNotes, readNotes, saveNotes } from '../notes/state.ts';
import { reviewTitle } from './artifacts.ts';
import { isUncertainDelivery, outstanding } from './delivery.ts';
import { isClaude, migrateModels, newChatModel, providerFor } from './models.ts';
import { groupProjects, membership, ungrouped, type Project } from './projects.ts';
import { upsertById, mergeItems, streamEvents } from './timeline.ts';
export type { Project } from './projects.ts';
import type { AgentMode, MobileDrop } from '../electron/bridge.ts';
import { addReference, stageFiles, imagePaths, referenceContext } from './references.ts';
import { stored, save, interrupted, fromThread, persistChanges } from './storage.ts';
import { createWorkspace, workspaceReader } from './workspace.ts';
export { save, stored } from './storage.ts';
export {
  useLimits,
  useRequests,
  useWindow,
  useWorkspace,
  useDirectory,
  useConversation,
} from './workspace.ts';
export const rpc = window.gleam.codex;
const initialWorkspace: Omit<Workspace, 'threads'> = {
  artifacts: '',
  collapsed: stored<Array<string>>('collapsed', []),
  home: '',
  loading: true,
  models: [],
  offline: { claude: false, codex: false },
  preferences: { ...defaults, ...migrateModels(stored('preferences', {})) },
  projects: [],
  requests: [],

  visualizations: '',
};

export const client = createWorkspace(initialWorkspace);
export const { readChat, readDirectory, readRequests, readThreads, workspace } =
  workspaceReader(client);
function patch(update: Partial<Workspace>) {
  void client.mutations.workspace.change({ input: update });
  if (update.projects || update.offline) {
    shareThreadList();
  }
}
export async function attachFiles(id: string, files: Array<File>) {
  if (machineId(id)) {
    const thread = readChat(id);
    if (thread?.attaching) {
      throw Error('Wait for your files to finish uploading.');
    }
    const existing = thread?.references?.flatMap((r) => (r.upload ? [r.upload] : [])) ?? [];
    const incoming = [...existing, ...files];
    if (
      incoming.length > 8 ||
      incoming.reduce((sum, file) => sum + file.size, 0) > 100 * 1024 * 1024
    ) {
      throw Error('Attach up to 8 files totaling 100 MB.');
    }
  }
  updateThread(id, { attaching: (readChat(id)?.attaching ?? 0) + 1 });
  const paths = await stageFiles(id, files);
  const thread = readChat(id);
  if (!thread) {
    return;
  }
  let references = thread.references;
  for (const result of paths) {
    if (result.status === 'fulfilled') {
      references = addReference(references, result.value);
    } else {
      reportError(result.reason);
    }
  }
  updateThread(id, { attaching: (thread.attaching ?? 1) - 1, references });
}

// Publish presence to the sidebar only when the draft becomes empty or nonempty.
export function savePromptDraft(id: string, text: string) {
  save('draft:' + id, text);
  const hasDraft = !!text.trim();
  if (!!readChat(id)?.hasDraft !== hasDraft) {
    updateThread(id, { hasDraft });
  }
}

export function updateThread(id: string, fields: Partial<Chat>) {
  const thread = readChat(id);
  if (!thread) {
    return;
  }
  if ((fields.items || fields.sharedQueue) && (thread.recover.length || thread.sending.length)) {
    const receipts = [...thread.sending, ...thread.recover];
    const remaining = outstanding(receipts, fields.items ?? thread.items, fields.sharedQueue);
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
  persistChanges(thread, fields);
  void client.mutations.conversation.change({ input: { fields, id } });
  if ('agents' in fields || 'pending' in fields || 'active' in fields || 'mockups' in fields) {
    shareThreadList();
  }
}
// Mirror structural changes only. Streaming text never crosses this bridge.
let sharing = false;
function shareThreadList() {
  if (sharing) {
    return;
  }
  sharing = true;
  queueMicrotask(() => {
    sharing = false;
    const rows = readDirectory()
      .filter(({ id }) => !machineId(id))
      .map(({ summary: chat }) => ({
        agents: chat.agents.map((agent) => agent.id),
        id: chat.id,
        mockups: (chat.mockups ?? []).map(({ label, path, revision }) => ({
          label,
          path,
          revision,
        })),
        projectID: projectFor(chat)?.id,
        working: workingOn(chat),
      }));
    void window.gleam.mobileThreads(rows, workspace().preferences.localMachine).catch(() => {});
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
  const thread = readChat(id);
  const open = thread?.mockups ?? [],
    closed = thread?.resolvedMockups ?? [];
  const current = (reopen ? closed : open).find(
    (m) => m.path === entry.path && m.token === entry.token,
  );
  if (!current) {
    return;
  }
  const next = { ...current, token: crypto.randomUUID() };
  void window.gleam.dismissReview(id, current.path, current.revision, reopen).catch(() => {});
  saveReviews(
    id,
    reopen ? [next, ...open] : open.filter((m) => m !== current),
    reopen ? closed.filter((m) => m !== current) : [next, ...closed],
  );
}

// The revision belongs to the HTML, independent of edits to the decision file.
export function markChoices(id: string, entry: Omit<PendingMockup, 'token'>) {
  const thread = readChat(id);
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
    readChat(id)?.mockups?.find((m) => m.path === path) ??
    readChat(id)?.resolvedMockups?.find((m) => m.path === path);
  const previous = current();
  const progress = await window.gleam.remainingChoices(path, id).catch(() => null);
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
function syncReviews(threads: Array<Thread>) {
  void window.gleam
    .syncReviews(
      threads.map(({ active, id, updatedAt }) => ({
        active,
        dismissed: readChat(id)?.resolvedMockups?.map(({ path, revision }) => ({
          path,
          revision,
        })),
        id,
        updated: updatedAt,
      })),
    )
    .catch(() => {});
}

export function refreshChoices() {
  for (const { summary: t } of readDirectory()) {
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

export function isUnread(t: ChatSummary) {
  return readReceipt(t.readState).unread ?? !!t.localUnread;
}

// Navigation, pointer and focus events can all acknowledge the same receipt.
const pendingReads = new WeakSet<NonNullable<Chat['readState']>>();
export async function markUnread(id: string, unread: boolean) {
  const chat = readChat(id);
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
    if (readChat(id)?.readState?.revision === receipt.revision) {
      updateThread(id, { readState: next });
    }
  } finally {
    pendingReads.delete(receipt);
  }
}

export function workingOn(t: ChatSummary) {
  return t.pending || t.active || t.agents.some(running);
}
export const running = (a: Agent) =>
  ['pendingInit', 'running', 'active', 'inProgress'].includes(a.status);

export function settings(fields: Partial<Settings>) {
  const preferences = { ...workspace().preferences, ...fields };
  save('preferences', preferences);
  patch({ preferences });
  if (fields.localMachine) {
    shareThreadList();
  }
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
function projects(
  native: Array<Project>,
  threads: Array<Thread>,
  home = workspace().home,
  machines = workspace().machines,
) {
  if (machines?.length || native.some((p) => machineId(p.id))) {
    const locals = native.filter((p) => !machineId(p.id));
    const existing = new Set(
      [...locals, ...stored<Array<Project>>('projects', [])]
        .values()
        .filter((p) => !p.removed)
        .map((p) => p.id),
    );
    native = [
      ...locals,
      ...(machines ?? []).flatMap((m) =>
        m.projects.filter((p) => !existing.has(m.links?.[p.id] ?? '')),
      ),
    ];
    threads = threads.map((t) => {
      const linked = linkedProject(t, machines);
      return linked && existing.has(linked) ? { ...t, projectId: linked } : t;
    });
  }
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
  const project = workspace().projects.find((p) => p.id === id);
  if (!project || id === ungrouped || id === before) {
    return;
  }
  const next = workspace().projects.filter((p) => p !== project);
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
    projects: workspace().projects.some((p) => !keep(p))
      ? workspace().projects.map((p) => (keep(p) ? p : project))
      : [project, ...workspace().projects],
  });
}
const moves = stored<Record<string, string>>('moves', {});
function assignLocal(id: string, projectId: string) {
  moves[id] = projectId;
  save('moves', moves);
}
function owner(id: string, machines = workspace().machines) {
  const key = machineId(id);
  return key ? machines?.find((m) => m.id === key) : undefined;
}
function linkedProject(t: Pick<Thread, 'id' | 'projectId'>, machines = workspace().machines) {
  return t.projectId ? owner(t.id, machines)?.links?.[t.projectId] : undefined;
}
function isOffline(id: string) {
  return machineId(id) ? !owner(id)?.online : workspace().offline[providerFor(id)];
}
export function projectFor(t: Omit<Thread, 'items'>, list = workspace().projects) {
  const linked = linkedProject(t);
  return (
    (linked ? list.find((p) => p.id === linked && !p.removed) : undefined) ??
    membership(t, list, moves)
  );
}
export function foldersFor(t: Omit<Thread, 'items'>) {
  if (machineId(t.id)) {
    return owner(t.id)?.projects.find((p) => p.id === t.projectId)?.folders;
  }
  const project = projectFor(t);
  return project?.id === ungrouped || (project?.native && !t.projectId)
    ? undefined
    : project?.folders;
}
export async function mobileDrop(drop: MobileDrop) {
  const { projects } = workspace();
  const visible = (id: string) => projects.find((p) => !p.removed && p.id === id);
  if (drop.type === 'project') {
    if (!visible(drop.id) || (drop.before && !visible(drop.before))) {
      return false;
    }
    reorderProject(drop.id, drop.before);
  } else {
    const chat = readChat(drop.id);
    const project = visible(drop.project);
    if (!chat || !project) {
      return false;
    }
    await move(chat, project);
  }
  return true;
}
// The server reports a move to a local group as a removal from its
// native project. Apply that acknowledgement with the local destination.
const localDestinations = new Map<string, string>();
function applyMove(id: string, projectId?: string, localId = projectId ?? ungrouped) {
  const thread = readChat(id);
  if (!thread || (thread.projectId === projectId && moves[id] === localId)) {
    return;
  }
  assignLocal(id, localId);
  const threads = { ...readThreads(), [id]: { ...thread, projectId } };
  patch({ projects: projects(workspace().projects, Object.values(threads)), threads });
}
export async function move(t: ChatSummary, p: Project) {
  if (machineId(t.id) !== machineId(p.id)) {
    throw Error('Chats stay on their original workspace.');
  }
  if (p.native || t.projectId) {
    if (!p.native) {
      localDestinations.set(t.id, p.id);
    }
    try {
      await rpc('assign', { projectId: p.native ? p.id : null, threadId: t.id });
    } finally {
      localDestinations.delete(t.id);
    }
  }
  applyMove(t.id, p.native ? p.id : undefined, p.id);
}
function merge(threads: Array<Thread>, replaceClaude = false) {
  const updated = readThreads();
  if (replaceClaude) {
    for (const id of Object.keys(updated)) {
      if (!machineId(id) && isClaude(id)) {
        delete updated[id];
      }
    }
  }
  for (const t of threads) {
    if (t.parentId) {
      continue;
    }
    const current = updated[t.id] ?? readChat(t.id);
    updated[t.id] = current
      ? {
          ...current,
          active: workspace().offline[providerFor(t.id)] ? t.active : current.active,
          blocker: t.blocker,
          blockerID: t.blockerID,
          desktopProjectId: t.desktopProjectId,
          projectId: t.projectId,
          readState: t.readState ?? current.readState,
          waiting: t.waiting,
        }
      : fromThread(t);
  }
  if (replaceClaude && readDirectory().length) {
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
    if (machineId(id) || threads[id] || isClaude(id)) {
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
const activity = new Map<string, { active: boolean; waiting?: Thread['waiting'] }>();
export async function chooseAgents(mode: AgentMode) {
  if (workspace().loading) {
    return;
  }
  if (
    mode !== 'auto' &&
    readDirectory().some(
      ({ summary: t }) =>
        providerFor(t.id) !== mode &&
        (t.active ||
          t.pending ||
          t.sending.length ||
          t.attaching ||
          readRequests().some((r) => (r.rootThreadId ?? r.threadId) === t.id)),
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
      if (!workspace().offline.codex || workspace().loading) {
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
          offline: { ...workspace().offline, codex: false },
          projects: projects(native, Object.values(threads)),
          requests: [...requests, ...readRequests().filter((r) => machineId(r.threadId))],
          threads,
        });
        syncReviews(page.threads);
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

// Directory events can arrive on the SSH stream before the first machine snapshot.
const earlyReviews = new Map<string, Extract<AgentEvent, { type: 'reviewIndex' }>>();
function syncMachines(machines: Array<MachineView>) {
  const old = workspace().machines;
  if (!machines.length && !old?.length) {
    return;
  }
  const threads = readThreads();
  for (const id of Object.keys(threads)) {
    if (!machineId(id)) {
      continue;
    }
    const source = owner(id, machines);
    if (!source || !source.agents.includes(providerFor(id))) {
      delete threads[id];
    } else if (!source.online) {
      threads[id] = { ...threads[id], active: false, streaming: false, waiting: undefined };
    }
  }
  for (const m of machines) {
    for (const t of m.threads) {
      if (t.parentId) {
        continue;
      }
      const prev = threads[t.id];
      if (!prev) {
        threads[t.id] = fromThread({ ...t, active: m.online && t.active });
      } else if (m.online && t.updatedAt >= prev.updatedAt) {
        threads[t.id] = {
          ...prev,
          active: t.active,
          loaded: prev.loaded && (t.updatedAt === prev.updatedAt || prev.streaming === true),
          projectId: t.projectId,
          readState: t.readState ?? prev.readState,
          title: t.title,
          updatedAt: t.updatedAt,
          waiting: t.waiting,
        };
      }
    }
  }
  const ordered = Object.fromEntries(
    Object.entries(threads).sort(([, a], [, b]) => b.updatedAt - a.updatedAt),
  );
  patch({
    machines,
    projects: projects(workspace().projects, Object.values(ordered), workspace().home, machines),
    requests: [
      ...readRequests().filter((r) => !machineId(r.threadId)),
      ...machines.flatMap((m) => m.requests),
    ],
    threads: ordered,
  });
  for (const [id, event] of earlyReviews) {
    if (ordered[id]) {
      earlyReviews.delete(id);
      applyEvent(event);
    } else if (!owner(id, machines)) {
      earlyReviews.delete(id);
    }
  }
  const current = stored('active', '');
  if (
    owner(current, machines)?.online &&
    (!owner(current, old)?.online || !ordered[current]?.loaded)
  ) {
    attempt(load(current, true));
  }
}
let listening = false;
function connectMachines() {
  if (listening || !window.gleam.machines) {
    return;
  }
  listening = true;
  let dirty = false;
  window.gleam.onMachines((views) => {
    dirty = true;
    syncMachines(views);
  });
  void window.gleam
    .machines({ type: 'list' })
    .then((views) => {
      if (!dirty) {
        syncMachines(views);
      }
    })
    .catch(reportError);
}
export async function start(mode = stored<AgentMode>('agents', 'auto')) {
  connectMachines();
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
    patch({
      agents,
      ...(!useClaude && { claudeUsage: undefined }),
      ...(!useCodex && { usage: undefined }),
    });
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
    const threads = merge(page.threads, workspace().claudeHistory !== claudeHistory);
    for (const id of Object.keys(threads)) {
      if (!machineId(id) && (isClaude(id) ? !useClaude : !useCodex)) {
        delete threads[id];
      }
    }
    if (useCodex) {
      await restoreDrafts(threads, native);
    }
    const active = stored('active', '');
    if (useCodex && active && !machineId(active) && !threads[active] && !isClaude(active)) {
      const existing = await rpc('read', { threadId: active }).catch(() => null);
      if (existing) {
        threads[active] = { ...fromThread(existing), loaded: true };
      }
    }
    // Reading restored chats can discover outstanding questions.
    const requests = await rpc('requests', {});
    // A remote directory can arrive during local draft restoration.
    if (workspace().machines?.length || Object.keys(threads).some((id) => machineId(id))) {
      for (const id of Object.keys(threads)) {
        if (machineId(id)) {
          delete threads[id];
        }
      }
      for (const [id, t] of Object.entries(readThreads())) {
        if (machineId(id)) {
          threads[id] = t;
        }
      }
    }
    patch({
      claudeHistory,
      cursor: page.cursor,
      loading: false,
      models,
      offline: {
        claude: !useClaude || (hasClaude && claudeHistory === undefined),
        codex: !useCodex,
      },
      projects: projects(native, Object.values(threads), info.home),
      requests: [...requests, ...readRequests().filter((r) => machineId(r.threadId))],
      threads,
      ...info,
    });
    refreshChoices();
    syncReviews(page.threads);
    for (const [id, { active, waiting }] of activity) {
      syncActivity(id, active, waiting);
    }
    if (!account.signedIn && account.requiresAuth && !hasClaude) {
      reportError('Sign in with codex login, then reconnect.');
    }
  } catch (error) {
    patch({ loading: false, offline: { claude: true, codex: true } });
    reportError(error);
    if (workspace().agents?.codex && mode !== 'claude') {
      reconnect();
    }
  }
}
export function includeThread(chat: ChatSummary) {
  if (!readChat(chat.id)) {
    const threads = { ...readThreads(), [chat.id]: { items: [], ...chat } };
    patch({ projects: projects(workspace().projects, Object.values(threads)), threads });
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
    projects: projects(workspace().projects, Object.values(threads)),
    requests: readRequests().filter((r) => !isClaude(r.threadId) || threads[r.threadId]),
    threads,
  });
}
export async function moreThreads(filter?: string) {
  const { cursor, machines } = workspace();
  if (machines?.length) {
    await Promise.all(
      machines.map((m) =>
        m.online && m.cursor && (!filter || filter === m.id)
          ? window.gleam.machines({ id: m.id, type: 'more' })
          : undefined,
      ),
    );
    if (!cursor || (filter && filter !== 'local')) {
      return;
    }
  }
  const page = await rpc('list', { cursor: workspace().cursor ?? undefined, limit: 100 });
  const threads = merge(page.threads);
  patch({
    cursor: page.cursor,
    projects: projects(workspace().projects, Object.values(threads)),
    threads,
  });
  syncReviews(page.threads);
}
export function setCollapsed(collapsed: Array<string>) {
  save('collapsed', collapsed);
  patch({ collapsed });
}
export async function restore(t: Thread) {
  await rpc('restore', { threadId: t.id });
  // The sidebar takes the first five chats in insertion order.
  const threads = { [t.id]: readChat(t.id) ?? fromThread(t), ...readThreads() };
  const list = projects(workspace().projects, Object.values(threads));
  const project = projectFor(t, list);
  if (project && workspace().collapsed.includes(project.id)) {
    setCollapsed(workspace().collapsed.filter((id) => id !== project.id));
  }
  patch({ projects: list, threads });
  syncReviews([t]);
}
export async function remove(t: Omit<Thread, 'items'>, permanent: boolean) {
  await rpc(permanent ? 'delete' : 'archive', { threadId: t.id });
  forgetThread(t.id, permanent);
}
function forgetThread(id: string, permanent = false) {
  discoveries.delete(id);
  reloads.delete(id);
  activity.delete(id);
  markEmpty(id);
  const threads = { ...readThreads() };
  delete threads[id];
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
      localStorage.removeItem('gleam:' + key + ':' + id);
    }
    localStorage.removeItem('gleam.notes.v1:' + id);
    delete moves[id];
    save('moves', moves);
  }
  if (stored('active', '') === id) {
    save('active', '');
  }
  patch({
    projects: projects(workspace().projects, Object.values(threads)),
    requests: readRequests().filter((r) => (r.rootThreadId ?? r.threadId) !== id),
    threads,
  });
}
export async function rename(t: ChatSummary, title: string) {
  await rpc('rename', { threadId: t.id, title });
  updateThread(t.id, { title });
}
export async function create(
  project: Project,
  origin?: ChatSummary,
  lastTurnId?: string,
  model?: string,
) {
  if (origin && machineId(origin.id)) {
    const source = owner(origin.id)?.projects.find((p) => p.id === origin.projectId);
    if (!source) {
      throw Error('Workspace unavailable.');
    }
    project = { ...source, native: true };
  }
  const destination = owner(project.id);
  if (machineId(project.id)) {
    if (!destination?.online) {
      throw Error('Workspace offline.');
    }
    project = { ...project, native: true };
  }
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
        model:
          model ?? newChatModel(destination?.models ?? workspace().models, workspace().preferences),
        projectId: project.native ? project.id : undefined,
      });
  if (origin) {
    const title = nextBranchTitle(
      origin.title,
      readDirectory()
        .filter(({ summary }) => projectFor(summary)?.id === project.id)
        .map(({ summary }) => summary.title),
    );
    try {
      await rpc('rename', { threadId: t.id, title });
      t.title = title;
    } catch (error) {
      reportError(error);
    }
    // Each branch has its own tab layout pointing to the same Markdown files.
    saveNotes(t.id, readNotes(origin.id));
    save('notes:' + t.id, origin.notes);
    // Cards rediscover open choices when mounted. Keep dismissals for inherited
    // revisions too, including those on older pages of the conversation.
    const source = readChat(origin.id) ?? { ...origin, items: [] };
    const cutoff = lastTurnId
      ? source.items.findLastIndex((item) => item.turnId === lastTurnId)
      : source.items.length - 1;
    const excluded = new Set(source.items.slice(cutoff + 1).map((item) => item.id));
    const resolved = source.resolvedMockups?.filter((m) => !excluded.has(m.itemId));
    if (resolved?.length) {
      save('resolvedMockups:' + t.id, resolved);
    }
  }
  if (!isClaude(t.id) && (!origin || (!t.items.length && !readChat(origin.id)?.items.length))) {
    markEmpty(t.id, cwd);
  }
  if (project.native) {
    t.projectId = project.id;
  }
  assignLocal(t.id, project.id);
  patch({ threads: { [t.id]: { ...fromThread(t), loaded: true }, ...readThreads() } });
  if (origin) {
    syncReviews([t]);
  }
  shareThreadList();
  return t.id;
}
// Look past the visible page only for an unacknowledged write. Stop at
// the previous prompt and never insert old pages into the visible chat.
async function reconcile(id: string, result: Thread) {
  const pending = readChat(id)?.recover.filter((m) => m.clientId) ?? [];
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
  if (matched.size && readChat(id)) {
    updateThread(id, { recover: readChat(id)?.recover.filter((m) => !matched.has(m.key)) });
  }
}

const queueReads = new Map<string, symbol>();
export async function refreshQueue(id: string) {
  if (!capabilitiesFor(id).sharedQueue || !readChat(id) || isOffline(id) || id in emptyChats) {
    return;
  }
  const token = Symbol();
  queueReads.set(id, token);
  try {
    const sharedQueue = await rpc('queue', { threadId: id });
    if (queueReads.get(id) === token) {
      const current = readChat(id);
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
  const t = readChat(id);
  if (!t || t.pending || t.active || t.loading || t.recover.length) {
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
      sharedQueue: readChat(id)?.sharedQueue?.filter((q) => q.queuedId !== message.queuedId),
    });
  } else {
    updateThread(id, { queue: readChat(id)?.queue.filter((q) => q.key !== message.key) });
  }
}
// A revert can arrive while an older page is still on the wire.
const reloads = new Set<string>();
export async function load(id: string, force = false) {
  if (machineId(id) && isOffline(id)) {
    return;
  }
  const t = readChat(id);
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
    if (reloads.has(id)) {
      return;
    }
    if (!isClaude(id) && t.recover.length) {
      await reconcile(id, result);
    }
    const current = readChat(id);
    if (!current) {
      return;
    }
    if (!projectFor(result)) {
      patch({
        projects: projects(workspace().projects, [...Object.values(readThreads()), result]),
      });
    }
    if (reloads.has(id)) {
      return;
    }
    const items =
      current.items === t.items ? result.items : mergeItems(result.items, current.items, t.items);
    if (current.streaming || current.revision !== t.revision) {
      updateThread(id, { items, loaded: true, loading: false });
    } else {
      updateThread(id, {
        ...result,
        waiting: result.waiting,
        ...(current.projectId !== t.projectId && { projectId: current.projectId }),
        ...(current.model !== t.model && { effort: current.effort, model: current.model }),
        items,
        loaded: true,
        loading: false,
        readState:
          current.readState === t.readState
            ? (result.readState ?? current.readState)
            : current.readState,
      });
      if (!result.active && !activity.get(id)?.active) {
        drain(id);
      }
    }
  } catch (error) {
    updateThread(id, { error: String(error), loading: false });
  } finally {
    if (reloads.delete(id)) {
      updateThread(id, { loading: false });
      attempt(load(id, true));
    }
    const status = activity.get(id);
    if (status && !workspace().loading) {
      syncActivity(id, status.active, status.waiting);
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
  const latest = readChat(t.id);
  if (!latest || latest.cursor !== t.cursor) {
    return latest?.items ?? [];
  }
  const items = [...pages.reverse().flat(), ...latest.items];
  beforeInsert?.();
  updateThread(t.id, { cursor: seen.has(cursor ?? '') ? undefined : cursor, items });
  return items;
}
export async function send(id: string, msg: Message, steer = false, queued = false) {
  const t = readChat(id);
  if (!t || t.pending) {
    throw Error('Wait for the current message to be accepted.');
  }
  const claude = isClaude(id);
  const { sharedQueue } = capabilitiesFor(id);
  const clientId = !sharedQueue ? undefined : 'gleam-desktop-' + msg.key;
  if (queued && (!sharedQueue || t.queue.length)) {
    updateThread(id, { queue: [...t.queue, msg] });
    return true;
  }
  const notes = getPinnedNotes(id);
  const context = [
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
      pinned: notes,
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
      uploads: machineId(id)
        ? msg.references?.flatMap((r) => (r.upload ? [r.upload] : []))
        : undefined,
    };
    if (queued && clientId) {
      const shared = await rpc('enqueue', {
        ...params,
        clientUserMessageId: clientId,
        inherit: !t.override && !workspace().preferences.codexModel,
      });
      const current = readChat(id);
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
    const current = readChat(id);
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
    const current = readChat(id);
    if (current) {
      // An echoed user item is stronger evidence than a lost RPC response.
      if (!current.sending.some((m) => m.key === msg.key)) {
        updateThread(id, { pending: false });
        return !current.recover.some((m) => m.key === msg.key);
      }
      const uncertain = clientId && isUncertainDelivery(message);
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
      if (uncertain && !isOffline(id)) {
        attempt(load(id, true));
      }
    }
    return false;
  }
}
export function recoverFailed(id: string, msg: Message, canRestore: boolean) {
  const t = readChat(id);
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
  const t = readChat(id);
  if (
    !t ||
    t.pending ||
    t.active ||
    t.sharedQueue?.length ||
    t.recover.length ||
    !t.queue.length ||
    t.paused ||
    isOffline(id)
  ) {
    return;
  }
  void send(id, t.queue[0]).catch((error) => updateThread(id, { error: String(error) }));
}
// The first status can precede the first message reaching the thread index.
// Only query the affected ID and keep the normal filters for hidden sessions.
const discoveries = new Map<string, symbol>();
async function discoverThread(id: string) {
  const token = Symbol();
  discoveries.set(id, token);
  try {
    for (const delay of [0, 250, 1000]) {
      if (delay) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      if (discoveries.get(id) !== token || isOffline(id) || readChat(id)) {
        return;
      }
      const { threads } = await rpc('list', { threadId: id });
      const thread = threads.find((t) => t.id === id);
      if (thread && !thread.parentId && discoveries.get(id) === token && !readChat(id)) {
        // A live discovery (including a branch from iPhone) belongs at the
        // front, just like a local branch. Only older pages append to the list.
        const updated = { [id]: fromThread(thread), ...readThreads() };
        patch({
          projects: projects(workspace().projects, Object.values(updated)),
          threads: updated,
        });
        syncReviews([thread]);
        return;
      }
    }
  } finally {
    if (discoveries.get(id) === token) {
      discoveries.delete(id);
    }
  }
}

let projectRevision = 0;
async function refreshProjects() {
  const revision = ++projectRevision;
  const native = await rpc('projects', {});
  if (revision === projectRevision) {
    patch({ projects: projects(native, Object.values(readThreads())) });
  }
}
function syncActivity(id: string, active: boolean, waiting?: Thread['waiting']) {
  const chat = readChat(id);
  if (workspace().loading || chat?.loading) {
    activity.set(id, { active, waiting });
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
    if (chat.waiting !== waiting) {
      updateThread(id, { waiting });
    }
    return;
  }
  const visible = stored('active', '') === id;
  updateThread(id, {
    active,
    waiting,
    ...(active ? { blocker: undefined } : null),
    loaded: visible && chat.loaded,
    turnId: undefined,
    updatedAt: Date.now(),
    ...(!active ? { revision: chat.revision + 1 } : null),
  });
  if (visible || chat.queue.length) {
    attempt(load(id, true));
  } else if (!active && !machineId(id)) {
    void window.gleam.syncReviews([{ id, updated: chat.updatedAt }]).catch(() => {});
  }
}

export const receive = streamEvents(applyEvent);
function applyEvent(event: AgentEvent) {
  if (event.type === 'delta') {
    void client.mutations.conversation.delta({ input: { event } });
    return;
  }
  if (event.type === 'projects') {
    attempt(refreshProjects());
    return;
  }
  if (event.type === 'configuration') {
    patch({ configuration: { details: event.details, warning: event.warning } });
    return;
  }
  if (event.type === 'usage') {
    patch(event.provider === 'claude' ? { claudeUsage: event.usage } : { usage: event.usage });
    return;
  }
  if (event.type === 'queue') {
    if (readChat(event.threadId)?.loaded || event.threadId === stored('active', '')) {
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
    const affected = (id: string) => !machineId(id) && providerFor(id) === provider;
    // A failed probe during startup is expected on a Claude-only Mac.
    // start() handles the case where no usable provider is available.
    if (
      provider === 'codex' &&
      (workspace().loading || workspace().models.some((m) => isClaude(m.id))) &&
      !workspace().models.some((m) => affected(m.id)) &&
      !readDirectory().some(({ id }) => affected(id))
    ) {
      return;
    }
    for (const id of activity.keys()) {
      if (affected(id)) {
        activity.delete(id);
      }
    }
    patch({
      offline: { ...workspace().offline, [provider]: true },
      requests: readRequests().filter((r) => !affected(r.threadId)),
      threads: Object.fromEntries(
        Object.values(readThreads()).map((t) => [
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
                waiting: undefined,
                ...interrupted(t.id, t.queue, t.sending, t.recover),
                sending: [],
                streaming: false,
                turnId: undefined,
              },
        ]),
      ),
      ...(provider === 'claude' ? { claudeUsage: undefined } : { usage: undefined }),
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
    t = readChat(id);
  if (event.type === 'move') {
    if (!t || t.projectId === event.projectId) {
      return;
    }
    applyMove(id, event.projectId, event.projectId ?? localDestinations.get(id));
    if (event.projectId && !workspace().projects.some((p) => p.id === event.projectId)) {
      attempt(refreshProjects());
    }
    return;
  }
  if (event.type === 'threadSettings') {
    updateThread(id, { effort: event.effort, model: event.model });
    return;
  }
  if (event.type === 'threadChange') {
    if (event.change === 'restore') {
      if (!t) {
        attempt(discoverThread(id));
      }
    } else if (event.change === 'revert') {
      if (!t) {
        return;
      }
      activity.delete(id);
      updateThread(id, {
        active: false,
        agents: [],
        blocker: undefined,
        blockerID: undefined,
        insight: undefined,
        loaded: false,
        outline: undefined,
        revision: t.revision + 1,
        streaming: false,
        turnId: undefined,
        waiting: undefined,
      });
      if (t.loading) {
        reloads.add(id);
      } else if (stored('active', '') === id || t.loaded) {
        attempt(load(id, true));
      }
    } else {
      // Remote notifications should not erase a local draft.
      forgetThread(id);
    }
    return;
  }
  if (event.type === 'reviewIndex') {
    if (!t && machineId(id)) {
      earlyReviews.set(id, event);
      return;
    }
    for (const entry of event.reviews) {
      if (
        !t?.resolvedMockups?.some((m) => m.path === entry.path && m.revision === entry.revision)
      ) {
        markChoices(id, { ...entry, label: reviewTitle(entry.label) });
      }
    }
    return;
  }
  if (event.type === 'status') {
    syncActivity(id, event.active, event.waiting);
    return;
  }
  if (event.type === 'request') {
    patch({ requests: upsertById(readRequests(), event.request) });
    return;
  }
  if (event.type === 'resolved') {
    patch({ requests: readRequests().filter((r) => r.id !== event.id) });
    return;
  }
  if (!t) {
    return;
  }
  switch (event.type) {
    case 'insight':
      updateThread(id, { insight: event.insight });
      break;
    case 'blocker':
      if (t.blocker !== event.reason || t.blockerID !== event.blockerID) {
        updateThread(id, { blocker: event.reason, blockerID: event.blockerID });
      }
      break;
    case 'readState':
      updateThread(id, { readState: event.readState });
      break;
    case 'item':
      updateThread(id, {
        changed: t.changed || !!event.item.paths?.length,
        items: upsertById(t.items, event.item, sameItem),
      });
      break;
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
        waiting: undefined,
      });
      break;
    case 'completed': {
      if (t.turnId && t.turnId !== event.turnId) {
        break;
      }
      const visible = id === stored('active', '') && document.hasFocus() && !t.review;
      const paused = event.status !== 'completed' || !!event.error;
      if (!paused && t.mockups?.length) {
        const tokens = new Set(
          t.items.flatMap((item) =>
            item.turnId === event.turnId && item.type === 'activity' && item.resolvedReview
              ? [item.resolvedReview]
              : [],
          ),
        );
        for (const review of t.mockups) {
          if (!tokens.has(review.token)) {
            continue;
          }
          void window.gleam
            .remainingChoices(review.path, id)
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
        paused: paused || !!t.recover.length,
        waiting: undefined,
        ...(paused &&
          interrupted(
            id,
            t.queue,
            t.sending.filter((m) => !m.queued),
            t.recover,
          )),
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
