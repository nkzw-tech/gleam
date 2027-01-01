export type Host = {
  apps: Record<string, { project: string }>;
  directory: string;
  keys: Record<string, string>;
  local?: boolean;
  machine?: string;
  origin: string;
  platform: string;
  project: string;
};
export type Options = {
  access?: boolean;
  agent?: string;
  bundle?: string;
  cover?: string;
  device?: string;
  'from-chat'?: boolean;
  icon?: string;
  id?: string;
  kind?: string;
  mode?: string;
  pinned?: boolean;
  screenshot?: boolean;
  subtitle?: string;
  team?: string;
  thread?: string;
  title?: string;
  upstream?: string;
  version?: string;
};
export type Job = {
  action: string;
  args: Options & {
    artwork?: Buffer<ArrayBuffer>;
    files?: Record<string, string>;
    mode?: string;
    operation?: string;
    relay?: string;
  };
};
export type Project = { id: string; name: string; roots: Array<{ path: string }> };
export type DesktopThread = {
  agents?: Array<string>;
  id: string;
  mockups: Array<{ label: string; path: string; revision: string }>;
  projectID?: string;
  working?: boolean;
};
export type Metadata = {
  artwork?: string;
  id: string;
  local?: boolean;
  name?: string;
  removed?: boolean;
  template?: boolean;
  tint?: string;
};
type Conversation = {
  cwd: string;
  ephemeral?: boolean;
  id: string;
  model?: string | null;
  name?: string;
  parentThreadId?: string;
  path?: string;
  preview?: string;
  projectId?: string;
  reasoningEffort?: string | null;
  status: import('../codex/protocol.ts').WireStatus;
  updatedAt: number;
};
type Page<T> = { data: Array<T>; nextCursor?: string };
export type ItemPage = Page<{ item: import('../codex/protocol.ts').WireItem; turnId: string }>;
type Replies = {
  'account/rateLimits/read': import('../codex/usage.ts').UsageResponse;
  'model/list': import('../codex/protocol.ts').Models;
  'project/list': Page<Project>;
  'thread/fork': { thread: Conversation };
  'thread/images/read': { result?: string; url?: string };
  'thread/items/list': ItemPage;
  'thread/items/read': {
    data: Array<{ item: import('../codex/protocol.ts').WireItem; turnId: string }>;
  };
  'thread/list': Page<Conversation> & {
    readStates?: Record<string, import('../agent/protocol.ts').ReadState>;
  };
  'thread/queue/delete': { deleted: boolean };
  'thread/queue/list': Page<{
    clientUserMessageId?: string;
    id: string;
    input: Array<{ text: string; text_elements: Array<never>; type: string }>;
  }>;
  'thread/read': { readState?: import('../agent/protocol.ts').ReadState; thread: Conversation };
  'thread/readState/update': { readState: import('../agent/protocol.ts').ReadState };
  'thread/start': { thread: Conversation };
  'thread/turns/list': Page<{
    error?: import('../codex/activity.ts').TurnError;
    id?: string;
    items: Array<{ clientId?: string; type: string }>;
  }>;
  'turn/start': { turn: { id: string } };
};
export type RPC = <M extends string>(
  method: M,
  params: {
    [key: string]:
      | typeof import('../agent/tools.ts').dynamicTools
      | { gleam: { kind: string; value: string } }
      | string
      | { type: string }
      | boolean
      | number
      | null
      | Array<
          | string
          | { path: string; type: string }
          | { text: string; text_elements: Array<never>; type: string }
        >
      | undefined;
    cursor?: string;
    limit?: number;
    threadId?: string;
  },
  timeout?: number,
) => Promise<M extends keyof Replies ? Replies[M] : void>;
export type Device = {
  connectionProperties: { pairingState: string; tunnelState: string };
  deviceProperties: { name: string; osVersionNumber: string };
  hardwareProperties: { deviceType: string; reality?: string; udid: string };
};
export type Item = {
  artwork?: string;
  hasCover?: boolean;
  id: string;
  kind: string;
  revision: string;
  upstream?: string;
};
export type PhoneHandlers<T> = {
  asset: (item: Item, kind: string) => T;
  chat: (sealed: string) => Promise<string>;
  iconFor: (
    item: Pick<Item, 'id' | 'kind'> & { installation: { space: string } },
  ) => { bytes: Uint8Array | string; digest: string } | undefined;
  json: () => Promise<{ claim?: string; id?: string; sealed: string; stream?: boolean }>;
  proxy: (item: Item, path: string) => T | Promise<T>;
  send: (status: number, body: unknown, type?: string) => T;
  stream?: (sealed: string) => T | Promise<T>;
};

export type Delivery = {
  receipt: string;
  sealed: string;
  state?: string;
};

export type ClaudeThread = Omit<import('../agent/protocol.ts').Thread, 'items'> & {
  items: Array<import('../agent/protocol.ts').Item & { receipt?: string }>;
  nextCursor?: string | null;
  requests: Array<import('../agent/protocol.ts').Request>;
};
