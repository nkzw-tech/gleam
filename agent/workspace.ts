import { clientSchema, createClient, dataView, list, view, type EntityOf } from '@nkzw/fate';
import type { Agent, AgentEvent, Item, Request, Usage, Waiting, Thread } from './protocol.ts';

type Summary = Pick<
  Thread,
  'id' | 'active' | 'waiting' | 'turnId' | 'cursor' | 'insight' | 'model' | 'effort'
>;
type Delta = Extract<AgentEvent, { type: 'delta' }>;
type Chat = Summary & { items: Array<Item> };
type Limits = { claudeUsage?: Usage; usage?: Usage };
type WorkspaceFields = Limits & { projects: Array<unknown>; requests: Array<Request> };
type Workspace = WorkspaceFields & { threads: Record<string, Chat> };
export type WindowState = {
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

type Reply = { index: number; item: Item };
type ChatRecord = { id: string; items: Chat['items']; reply: Reply | null; summary: Summary };
type Root = {
  fields: Omit<WorkspaceFields, keyof Limits | 'requests'>;
  id: string;
};
const conversation = dataView<ChatRecord>('Conversation')({
  id: true,
  items: true,
  reply: true,
  summary: true,
});
// Separate roots let a quota refresh or incoming question leave the directory intact.
const directory = dataView<{ directory: Array<ChatRecord>; id: string }>('Directory')({
  directory: list(conversation),
  id: true,
});
const limits = dataView<{ id: string; limits: Limits }>('AccountLimits')({
  id: true,
  limits: true,
});
const pending = dataView<{ id: string; requests: WorkspaceFields['requests'] }>('PendingRequests')({
  id: true,
  requests: true,
});
const root = dataView<Root>('Workspace')({ fields: true, id: true });
function record(chat: Chat): ChatRecord {
  const { items, ...summary } = chat;
  return { id: chat.id, items, reply: null, summary };
}

export function createGraph<C extends Chat = Chat, F extends WorkspaceFields = WorkspaceFields>(
  initialFields: F,
  initial: WindowState = {
    active: '',
    editing: '',
    editingTitle: '',
    promptFocus: 0,
    query: '',
    settings: false,
    side: true,
  },
) {
  const { claudeUsage, requests, usage, ...settings }: WorkspaceFields = initialFields;
  return createClient().registerClientSchema(
    clientSchema({
      roots: {
        directory: { id: 'main', type: 'Directory' },
        limits: { id: 'main', type: 'AccountLimits' },
        pending: { id: 'main', type: 'PendingRequests' },
        window: { id: 'main', type: 'Gleam' },
        workspace: { id: 'main', type: 'Workspace' },
      },
      types: {
        AccountLimits: { defaults: (id) => ({ id, limits: { claudeUsage, usage } }), view: limits },
        Conversation: { defaults: (id) => ({ id }), view: conversation },
        Directory: { defaults: (id) => ({ directory: [], id }), view: directory },
        Gleam: { defaults: (id) => ({ id, ...initial }), view: session },
        PendingRequests: { defaults: (id) => ({ id, requests }), view: pending },
        Workspace: { defaults: (id) => ({ fields: settings, id }), view: root },
      },
    }),
    ({ mutation }) => ({
      'conversation.change': mutation('Conversation', {
        input: { parse: (v: { fields: Partial<C>; id: string }) => v },
        resolve: ({ input: { fields, id }, store }) => {
          const { items, ...changes }: Partial<Chat> = fields;
          // A token should never invalidate sidebar search, menus or other conversations.
          const summary = store.get('Conversation', id, ['summary'])?.summary;
          if (!summary) {
            return;
          }
          const changed = Object.entries(changes).some(
            ([key, value]) => summary[key as keyof Summary] !== value,
          );
          // A replacement page already contains the authoritative item. On an
          // interrupted stream, keep the last partial reply even without a final item.
          const partial =
            !items && changes.active === false
              ? store.get('Conversation', id, ['reply'])?.reply
              : null;
          const history = partial
            ? store.get('Conversation', id, ['items'])!.items!.with(partial.index, partial.item)
            : items;
          if (history || changed) {
            store.patch('Conversation', id, {
              ...(history && { items: history, reply: null }),
              ...(changed && { summary: { ...summary, ...changes } }),
            });
          }
        },
      }),
      'conversation.close': mutation('Conversation', {
        input: { parse: (id: string) => id },
        resolve: ({ input: id, store }) => {
          if (!store.has('Conversation', id)) {
            return;
          }
          store.remove('Directory', 'main', 'directory', id);
          store.delete('Conversation', id);
        },
      }),
      'conversation.delta': mutation('Conversation', {
        input: { parse: (value: { event: Delta; streamOnly?: boolean }) => value },
        resolve: ({ input: { event, streamOnly }, store }) => {
          const { threadId: id, turnId } = event;
          const known = store.has('Conversation', id);
          if (!known && !streamOnly) {
            return;
          }
          // Changing one scalar leaves the full Fate transcript and directory
          // untouched. Only the first chunk needs to establish the row position.
          const reply =
            known && !streamOnly ? store.get('Conversation', id, ['reply'])?.reply : null;
          if (reply && sameItem(reply.item, event)) {
            store.patch('Conversation', id, {
              reply: {
                index: reply.index,
                item: { ...reply.item, text: reply.item.text + event.text },
              },
            });
            return;
          }
          const history = known ? (store.get('Conversation', id, ['items'])?.items ?? []) : [];
          const items = reply ? history.with(reply.index, reply.item) : history;
          const index = items.findLastIndex((row) => sameItem(row, event));
          const prev = index === -1 ? undefined : items[index];
          const text = (prev?.text ?? '') + event.text;
          const next: Item = {
            id: event.id,
            turnId,
            type: 'assistant',
            ...prev,
            text: streamOnly ? text.slice(0, 96_000) : text,
          };
          if (!known) {
            store.create('Conversation', {
              id,
              items: [next],
              reply: null,
              summary: { active: true, id, turnId },
            });
            store.append('Directory', 'main', 'directory', id);
          } else {
            store.patch('Conversation', id, {
              items: streamOnly
                ? [next]
                : index === -1
                  ? [...items, next]
                  : items.with(index, next),
              reply: streamOnly ? null : { index: index === -1 ? items.length : index, item: next },
            });
          }
        },
      }),
      'window.change': mutation('Gleam', {
        input: { parse: (v: Partial<WindowState>) => v },
        resolve: ({ input, store }) => store.patch('Gleam', 'main', input),
      }),
      'workspace.change': mutation('Workspace', {
        input: { parse: (v: Partial<F & { threads: Record<string, C> }>) => v },
        resolve: ({ input, store }) => {
          const { claudeUsage, requests, threads, usage, ...changes }: Partial<Workspace> = input;
          if (requests) {
            store.patch('PendingRequests', 'main', { requests });
          }
          if ('usage' in input || 'claudeUsage' in input) {
            const previous = store.get('AccountLimits', 'main', ['limits'])!.limits!;
            store.patch('AccountLimits', 'main', {
              limits: {
                claudeUsage: 'claudeUsage' in input ? claudeUsage : previous.claudeUsage,
                usage: 'usage' in input ? usage : previous.usage,
              },
            });
          }
          if (Object.keys(changes).length) {
            const { fields } = store.get('Workspace', 'main', ['fields'])!;
            store.patch('Workspace', 'main', { fields: { ...fields!, ...changes } });
          }
          if (threads) {
            const previous = store.get('Directory', 'main', ['directory'])!.directory!;
            store.patch('Directory', 'main', { directory: Object.values(threads).map(record) });
            for (const { id } of previous) {
              if (!Object.hasOwn(threads, id)) {
                store.delete('Conversation', id);
              }
            }
          }
        },
      }),
    }),
  );
}

export type Graph = ReturnType<typeof createGraph>;
export const metaView = view<EntityOf<Graph, 'Workspace'>>()({ fields: true });
export const requestsView = view<EntityOf<Graph, 'PendingRequests'>>()({ requests: true });
export const limitsView = view<EntityOf<Graph, 'AccountLimits'>>()({ limits: true });
export const directoryView = view<EntityOf<Graph, 'Directory'>>()({
  directory: { id: true, summary: true },
});
export const threadView = view<EntityOf<Graph, 'Conversation'>>()({
  items: true,
  reply: true,
  summary: true,
});
export function graphReader<C extends Chat, F extends WorkspaceFields>(
  client: ReturnType<typeof createGraph<C, F>>,
) {
  const meta = client.ref('Workspace', 'main', metaView);
  const requests = client.ref('PendingRequests', 'main', requestsView);
  const limits = client.ref('AccountLimits', 'main', limitsView);
  const directory = client.ref('Directory', 'main', directoryView);
  // History reconciliation compares snapshots by identity. Materialize the
  // live overlay once per chunk, only when a non-rendering caller needs it.
  const snapshots = new WeakMap<Reply, Array<Item>>();
  function readChat(id: string): C | undefined {
    const row = client.peekView(threadView, client.ref('Conversation', id, threadView))?.data;
    if (!row) {
      return;
    }
    const { reply } = row;
    let items = row.items;
    if (reply && items[reply.index] !== reply.item) {
      const cached = snapshots.get(reply);
      if (cached) {
        items = cached;
      } else {
        items = items.with(reply.index, reply.item);
        snapshots.set(reply, items);
      }
    }
    return { ...row.summary, items } as C;
  }
  return {
    readChat,
    readDirectory: (): ReadonlyArray<{ id: string; summary: Summary }> =>
      client.peekView(directoryView, directory)!.data.directory,
    readLimits: () => client.peekView(limitsView, limits)!.data.limits,
    readRequests: () => client.peekView(requestsView, requests)!.data.requests,
    readThreads: (): Record<string, C> =>
      Object.fromEntries(
        client
          .peekView(directoryView, directory)!
          .data.directory.map(({ id }) => [id, readChat(id)!]),
      ),
    workspace: () =>
      client.peekView(metaView, meta)!.data.fields as Omit<F, keyof Limits | 'requests'>,
  };
}

export const windowView = view<EntityOf<Graph, 'Gleam'>>()(fields);

type ItemIdentity = Pick<Item, 'turnId' | 'id'>;

export function itemKey(item: ItemIdentity) {
  return JSON.stringify([item.turnId, item.id]);
}

export function sameItem(a: ItemIdentity, b: ItemIdentity) {
  return a.turnId === b.turnId && a.id === b.id;
}

export function visibleQueue<T extends { clientId?: string }>(
  queue: ReadonlyArray<T>,
  items: ReadonlyArray<Pick<Item, 'clientId'>>,
) {
  if (!queue.length) {
    return queue;
  }
  const received = new Set(items.flatMap((item) => (item.clientId ? [item.clientId] : [])));
  return queue.filter((message) => !message.clientId || !received.has(message.clientId));
}

export function questionTargets(requests: ReadonlyArray<Request>) {
  return new Set(requests.map((request) => request.rootThreadId ?? request.threadId));
}

export function needsReply(
  summary: Summary & { agents?: ReadonlyArray<Pick<Agent, 'id'>> },
  targets: ReadonlySet<string>,
) {
  return (
    !!(summary.active && summary.waiting) ||
    targets.has(summary.id) ||
    !!summary.agents?.some((agent) => targets.has(agent.id))
  );
}

export function selectConversation<T extends Item>(
  summary: Summary,
  items: ReadonlyArray<T>,
  requests: ReadonlyArray<Request>,
  liveAgents: ReadonlyArray<Agent> = [],
) {
  const agents = new Map<string, Agent>();
  for (const item of items) {
    for (const agent of item.agents ?? []) {
      agents.set(agent.id, agent);
    }
  }
  for (const agent of liveAgents) {
    agents.set(agent.id, agent);
  }
  const status = conversationStatus(summary, requests, agents);
  const questions = status.requests.filter(
    (request) => request.threadId === summary.id && request.kind === 'questions' && request.itemId,
  );
  return {
    ...status,
    agents,
    items: questions.length
      ? items.filter(
          (item) =>
            !questions.some(
              (request) =>
                request.itemId === item.id &&
                (request.turnId ? request.turnId === item.turnId : !!item.questions?.length),
            ),
        )
      : items,
  };
}

export function conversationStatus(
  summary: Summary,
  requests: ReadonlyArray<Request>,
  agents?: { has: (id: string) => boolean },
) {
  const relevant = requests.filter((req) =>
    req.rootThreadId
      ? req.rootThreadId === summary.id
      : req.threadId === summary.id || agents?.has(req.threadId),
  );
  const waiting =
    summary.active && !relevant.some((r) => !r.nonBlocking) ? summary.waiting : undefined;
  return {
    active: summary.active,
    needsReply: !!waiting || !!relevant.length,
    requests: relevant,
    waiting,
  };
}

export function nextBranchTitle(title: string, titles: Iterable<string>) {
  const source = title.trim() || 'New chat';
  const names = new Set(titles);
  names.add(source);
  // Keep meaningful numbers like "iOS 27" unless the unsuffixed chat exists too.
  const parent = source.replace(/ [1-9]\d*$/u, '');
  const base = names.has(parent) ? parent : source;
  for (let number = 1; ; number++) {
    const suffix = ' ' + number;
    const limit = 240 - suffix.length;
    const prefix = base.slice(0, limit);
    const candidate = (prefix.isWellFormed() ? prefix : prefix.slice(0, -1)).trimEnd() + suffix;
    if (!names.has(candidate)) {
      return candidate;
    }
  }
}

type DirectoryEntry = {
  active: boolean;
  id: string;
  projectID?: string;
  title?: string;
  waiting?: boolean;
  waitingFor?: Waiting;
};
export function createDirectory<T extends DirectoryEntry, P>() {
  const client = createGraph<Chat, WorkspaceFields>({ projects: [], requests: [] });
  const reader = graphReader(client);
  return {
    branchTitle(id: string, fallback: string) {
      const rows = reader.readDirectory().map(({ summary }) => summary as DirectoryEntry);
      const source = rows.find((row) => row.id === id);
      return nextBranchTitle(
        source?.title || fallback,
        rows.filter((row) => row.projectID === source?.projectID).map((row) => row.title ?? ''),
      );
    },
    read() {
      const requests = reader.readRequests();
      const targets = questionTargets(requests);
      return {
        projects: reader.workspace().projects as Array<P>,
        threads: reader.readDirectory().map(({ summary }) => {
          const waiting = summary.waiting && conversationStatus(summary, requests).waiting;
          const {
            needsReply: flag,
            waiting: _reason,
            ...row
          } = summary as Summary & { needsReply?: boolean };
          return {
            ...row,
            ...((needsReply(summary, targets) || flag) && { waiting: true }),
            ...(waiting && { waitingFor: waiting }),
          };
        }),
      };
    },
    replace(projects: Array<P>, threads: Array<T>, requests: Array<Request>) {
      const records = threads.map(({ waiting, waitingFor, ...row }) => [
        row.id,
        { ...row, items: [], needsReply: waiting, waiting: waitingFor },
      ]);
      void client.mutations.workspace.change({
        input: { projects, requests, threads: Object.fromEntries(records) },
      });
    },
  };
}

// The relay is a headless reader. Only unfinished replies survive across requests.
// Device-specific media links and truncated history are never saved in the stream.
type RelayItem = Item & {
  images?: Array<{ id: string; label: string }>;
  previews?: Array<{ id: string; kind: string; label: string } & import('./visual.ts').Visual>;
  receipt?: string;
  truncated?: boolean;
};
type RelayChat = Summary & {
  items: Array<RelayItem>;
  readRevision?: string;
  sharedQueue?: Array<{ id: string; text: string }>;
  unread?: boolean;
};
export type RelayPage = Omit<RelayChat, 'id' | 'waiting' | 'model' | 'effort'> & {
  requests: Array<Request>;
  waitingFor?: Waiting;
};

// A provider can finish a turn while its last batch of tokens is still
// in transit. Never let those tokens open a new stream after cancellation.
export function closedTurns() {
  const closed = new Set<string>();
  return {
    close(thread: string, turn: string) {
      if (!turn) {
        return;
      }
      closed.add(thread + ':' + turn);
      if (closed.size > 512) {
        closed.delete(closed.values().next().value!);
      }
    },
    has(thread: string, turn: string) {
      return closed.has(thread + ':' + turn);
    },
  };
}

export function createRelayGraph() {
  const client = createGraph<Chat, WorkspaceFields>({ projects: [], requests: [] });
  const reader = graphReader(client);
  const { conversation, workspace } = client.mutations;
  const get = (threadId: string) => reader.readChat(threadId)?.items.at(-1);
  // One bounded selection for authenticated page reads. Replacing the entire selection
  // keeps pagination, per-device requests and transient stream state independent.
  const selection = createGraph<RelayChat, WorkspaceFields>({ projects: [], requests: [] });
  const selected = graphReader(selection);

  const close = (threadId: string) => {
    void conversation.close({ input: threadId });
  };
  return {
    clear() {
      void selection.mutations.workspace.change({ input: { requests: [], threads: {} } });
      void workspace.change({
        input: { claudeUsage: undefined, requests: [], threads: {}, usage: undefined },
      });
    },
    delete: close,
    delta(event: Delta) {
      void conversation.delta({ input: { event, streamOnly: true } });
    },
    get,
    keys: () => reader.readDirectory().map(({ id }) => id),
    page(
      threadId: string,
      input: RelayPage,
      older: boolean,
      display: (text: string, phase?: string) => string,
    ) {
      const { requests, waitingFor, ...content } = input;
      const chat = { ...content, id: threadId, waiting: older ? undefined : waitingFor };
      void selection.mutations.workspace.change({
        input: { requests, threads: { [threadId]: chat } },
      });
      const snapshot = selected.readChat(threadId)!;
      const status = selectConversation(snapshot, snapshot.items, selected.readRequests());
      const items = status.items.map((item) => ({ ...item }));
      const live = !older && status.active ? get(threadId) : undefined;
      if (live && (!snapshot.turnId || snapshot.turnId === live.turnId)) {
        const row = items.find((item) => sameItem(item, live));
        if (!row) {
          const text = display(live.text);
          if (text) {
            items.push({ ...live, text });
          }
        } else if (row.type === 'assistant' && row.text.length < live.text.length) {
          // Joining mid-turn can leave us with only a suffix of the answer.
          // Never overwrite provider history with a divergent stream.
          const text = display(live.text, row.phase);
          if (text.startsWith(row.text)) {
            row.text = text;
          }
        }
      }
      return {
        active: status.active,
        cursor: snapshot.cursor,
        insight: snapshot.insight,
        items,
        limits:
          !older && snapshot.insight?.problem === 'limit'
            ? threadId.startsWith('claude:')
              ? reader.readLimits().claudeUsage
              : reader.readLimits().usage
            : undefined,
        readRevision: snapshot.readRevision,
        requests: older ? [] : status.requests,
        sharedQueue: older ? undefined : snapshot.sharedQueue,
        turnId: older ? undefined : snapshot.turnId,
        unread: snapshot.unread,
        waitingFor: status.waiting,
      };
    },
    readLimits: reader.readLimits,
    updateLimits(input: Limits) {
      void workspace.change({ input });
    },
  };
}
