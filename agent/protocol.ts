// Shared by both providers and the encrypted phone bridge. Keep this file
// platform independent. Raw provider payloads never cross the UI boundary.
export const protocolVersion = 1;
export type AgentCapabilities = {
  commandOutput: boolean;
  imageHistory: boolean;
  sharedQueue: boolean;
  steer: boolean;
  toolDetails: boolean;
};

export const agentCapabilities = {
  claude: {
    commandOutput: true,
    imageHistory: false,
    sharedQueue: false,
    steer: false,
    toolDetails: false,
  },
  codex: {
    commandOutput: true,
    imageHistory: true,
    sharedQueue: true,
    steer: true,
    toolDetails: true,
  },
} as const satisfies Record<'claude' | 'codex', AgentCapabilities>;

export function capabilitiesFor(threadId: string): AgentCapabilities {
  return threadId.startsWith('claude:') ? agentCapabilities.claude : agentCapabilities.codex;
}

export type Model = {
  defaultEffort: string;
  efforts: Array<string>;
  fast: boolean;
  id: string;
  isDefault: boolean;
  name: string;
};

export type Agent = { id: string; message?: string; name: string; status: string };
export type PreviewHint = { folder?: string; port: string; script: string };
export type Inspector = { inputs?: string; output?: string };
export type Problem = 'limit' | 'auth' | 'rate' | 'busy' | 'context' | 'budget';
export type ContextUse = { input: number; output: number; total: number; window?: number };
export type Item = {
  agents?: Array<Agent>;
  browser?: boolean;
  clientId?: string;
  command?: string; // Single-line display preview only.
  detail?: string;
  exitCode?: number;
  failure?: string;
  id: string;
  inspector?: 'command' | 'tool';
  paths?: Array<string>;
  phase?: string;
  pictures?: Array<{ index: number; label: string }>;
  previewHint?: PreviewHint;
  problem?: Problem;
  questions?: Array<{ options: Array<string>; title: string }>;
  resolvedReview?: string;
  standalone?: boolean;
  status?: string;
  text: string;
  turnId: string;
  type: 'user' | 'assistant' | 'activity' | 'agent' | 'plan';
};

export type ReadState = {
  firstUnread: { type: 'threadStart' } | { turnId: string; type: 'turn' } | null;
  revision: string;
};
// A missing receipt is distinct from a read message. Older providers leave
// the decision to each device's local read history.
export function readReceipt(state?: ReadState) {
  return { readRevision: state?.revision, unread: state ? !!state.firstUnread : undefined };
}

export type Insight = {
  compacting?: string;
  context?: ContextUse;
  error?: string;
  notice?: string;
  problem?: Problem;
  retry?: string;
  turnId?: string;
};
export type IndexedReview = {
  itemId: string;
  label: string;
  path: string;
  remaining: number | null;
  revision: string;
};
export type Waiting = 'approval' | 'input';
export type Thread = {
  active: boolean;
  agentName?: string;
  blocker?: string;
  blockerID?: string;
  cursor?: string; // fetch older turns with history
  cwd: string;
  desktopProjectId?: string; // Sidebar only. Never use this to change the workspace.
  effort?: string;
  id: string;
  insight?: Insight;
  items: Array<Item>; // chronological, empty on list
  model?: string;
  parentId?: string;
  projectId?: string;
  readState?: ReadState;
  title: string;
  turnId?: string; // active turn, if known
  updatedAt: number; // milliseconds
  waiting?: Waiting;
};

export type Question = {
  descriptions?: Array<string | undefined>;
  id: string;
  multiSelect?: boolean;
  options: Array<string>;
  secret?: boolean;
  text: string;
};
export type Request = {
  allowSession?: boolean;
  id: string;
  itemId?: string;
  kind: 'approval' | 'questions';
  nonBlocking?: boolean;
  questions: Array<Question>;
  rootThreadId?: string;
  text: string;
  threadId: string;
  turnId?: string;
};
export type UsageWindow = { minutes: number | null; remaining: number; reset: number | null };
export type Usage = { primary?: UsageWindow; secondary?: UsageWindow };
export type ThreadReset = {
  change: 'archive' | 'delete' | 'revert';
  threadId: string;
  type: 'threadChange';
};
export type AgentEvent =
  | { type: 'projects' }
  | { projectId?: string; threadId: string; type: 'move' }
  | ThreadReset
  | { change: 'restore'; threadId: string; type: 'threadChange' }
  | { effort?: string; model: string; threadId: string; type: 'threadSettings' }
  | { insight: Insight; threadId: string; type: 'insight' }
  | { details?: string; type: 'configuration'; warning: string }
  | {
      reviews: Array<IndexedReview>;
      threadId: string;
      type: 'reviewIndex';
    }
  | { type: 'compatibility'; warning: string }
  | { threadId: string; type: 'queue' }
  | { blockerID?: string; reason?: string; threadId: string; type: 'blocker' }
  | { provider?: 'claude' | 'codex'; type: 'usage'; usage: Usage }
  | { active: boolean; threadId: string; type: 'status'; waiting?: Waiting }
  | { readState: ReadState; threadId: string; type: 'readState' }
  | { item: Item; threadId: string; type: 'item' }
  | { id: string; text: string; threadId: string; turnId: string; type: 'delta' }
  | { threadId: string; turnId: string; type: 'started' }
  | { error?: string; status: string; threadId: string; turnId: string; type: 'completed' }
  | { diff: string; threadId: string; turnId: string; type: 'diff' }
  | { threadId: string; title: string; type: 'title' }
  | { agent: Agent; threadId: string; type: 'agent' }
  | { request: Request; threadId: string; type: 'request' }
  | { id: string; threadId: string; type: 'resolved' }
  | { error: string; provider?: 'claude'; type: 'disconnected' }
  | { type: 'connected' };

// Archive, deletion and rollback invalidate the old conversation's transient
// state. A restore only changes membership and must not cancel a live request.
export function resetsThread(event?: AgentEvent): event is ThreadReset {
  return event?.type === 'threadChange' && event.change !== 'restore';
}

type ID = { threadId: string };
type Folders = { cwd?: string; folders?: Array<string> };
export type Mention = {
  excerpt?: string;
  kind: 'skill' | 'file' | 'chat' | 'note';
  label: string;
  path: string;
  positions?: Array<number>;
};
export type Skill = {
  description: string;
  name: string;
  path: string;
  plugin?: string;
  source: 'gleam' | 'user' | 'repo' | 'system' | 'admin' | 'plugin';
};
export type Upload = { id: string; name: string; size: number };
export type Send = ID &
  Folders & {
    app?: { id: string; revision?: string };
    clientUserMessageId?: string;
    context?: string;
    device?: 'iphone';
    effort?: string;
    fast?: boolean;
    images?: Array<string>;
    model?: string;
    pinned?: Array<string>;
    reviews?: Array<{ name: string; token: string }>;
    skills?: Array<{ name: string; path: string }>;
    text: string;
    turnId?: string;
    uploads?: Array<Upload>;
  };
export type QueuedMessage = {
  clientId: string;
  editable: boolean;
  queuedId: string;
  text: string;
};
type RPC<P, R> = { params: P; result: R };
export type AgentAPI = {
  account: RPC<Record<string, never>, { requiresAuth: boolean; signedIn: boolean }>;
  archive: RPC<ID, void>;
  assign: RPC<ID & { projectId: string | null }, void>;
  branch: RPC<ID & Folders & { lastTurnId?: string; projectId?: string | null }, Thread>;
  claudeHistory: RPC<{ enabled?: boolean }, boolean>;
  create: RPC<Folders & { cwd: string; model?: string; projectId?: string }, Thread>;
  delete: RPC<ID, void>;
  dequeue: RPC<ID & { queuedSubmissionId: string }, boolean>;
  enqueue: RPC<Send & { clientUserMessageId: string; inherit?: boolean }, boolean>;
  findFiles: RPC<{ query: string; roots: Array<string> }, Array<string>>;
  history: RPC<
    ID & { cursor?: string; promptsOnly?: boolean; summary?: boolean },
    { cursor?: string; items: Array<Item> }
  >;
  inspect: RPC<ID & { itemId: string; turnId: string }, Inspector | undefined>;
  interrupt: RPC<ID & { turnId?: string }, void>;
  list: RPC<
    {
      archived?: boolean;
      claudeOnly?: boolean;
      cursor?: string;
      limit?: number;
      parentId?: string;
      search?: string;
      threadId?: string;
    },
    { cursor: string | null; threads: Array<Thread> }
  >;
  mark: RPC<ID & { expectedRevision: string; unread: boolean }, ReadState>;
  models: RPC<Record<string, never>, Array<Model>>;
  picture: RPC<ID & { index: number; itemId: string; turnId: string }, string | undefined>;
  prefetch: RPC<ID, void>;
  projects: RPC<Record<string, never>, Array<{ folders: Array<string>; id: string; name: string }>>;
  queue: RPC<ID, Array<QueuedMessage> | null>;
  read: RPC<ID, Thread>;
  rename: RPC<ID & { title: string }, void>;
  requests: RPC<Record<string, never>, Array<Request>>;
  respond: RPC<
    {
      answers?: Record<string, string>;
      approve?: boolean | 'session';
      dismiss?: boolean;
      id: string;
    },
    void
  >;
  restore: RPC<ID, void>;
  resume: RPC<ID & Folders, Thread>;
  resumeQueue: RPC<ID & { queuedSubmissionId: string }, void>;
  send: RPC<Send, { turnId: string }>;
  skills: RPC<{ cwd: string }, Array<Skill>>;
  steer: RPC<Send, { turnId: string }>;
  usage: RPC<Record<string, never>, void>;
};
export type CallAgent = <M extends keyof AgentAPI>(
  method: M,
  params: AgentAPI[M]['params'],
) => Promise<AgentAPI[M]['result']>;
