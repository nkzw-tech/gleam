export type Host = {
  apps: Record<string, { project: string }>;
  directory: string;
  keys: Record<string, string>;
  local?: boolean;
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
  icon?: string;
  id?: string;
  kind?: string;
  mode?: string;
  pinned?: boolean;
  screenshot?: boolean;
  seed?: string;
  subtitle?: string;
  team?: string;
  thread?: string;
  title?: string;
  upstream?: string;
};
export type Job = {
  action: string;
  args: Options & {
    artwork?: Buffer<ArrayBuffer>;
    draft?: boolean;
    files?: Record<string, string>;
    mode?: string;
    operation?: string;
    receipt?: string;
    revision?: string;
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
  status: { type: string };
  updatedAt: number;
};
type Page<T> = { data: Array<T>; nextCursor?: string };
type Replies = {
  'model/list': import('../codex/protocol.ts').Models;
  'project/list': Page<Project>;
  'thread/fork': { thread: Conversation };
  'thread/items/list': Page<{
    item: Parameters<typeof import('../codex/protocol.ts').toItem>[0];
    turnId: string;
  }>;
  'thread/list': Page<Conversation> & {
    readStates?: Record<string, import('../codex/types.ts').ReadState>;
  };
  'thread/queue/list': Page<{
    clientUserMessageId?: string;
    id: string;
    input: Array<{ text: string; text_elements: Array<never>; type: string }>;
  }>;
  'thread/read': { readState?: import('../codex/types.ts').ReadState; thread: Conversation };
  'thread/readState/update': { readState: import('../codex/types.ts').ReadState };
  'thread/start': { thread: Conversation };
  'thread/turns/list': Page<{ items: Array<{ clientId?: string; type: string }> }>;
};
export type RPC = <M extends string>(
  method: M,
  params: {
    [key: string]:
      | string
      | { type: string }
      | boolean
      | number
      | Array<string | { text: string; text_elements: Array<never>; type: string }>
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
  json: () => Promise<{ claim?: string; id?: string; sealed: string }>;
  proxy: (item: Item, path: string) => T | Promise<T>;
  send: (status: number, body: unknown, type?: string) => T;
};

export type Delivery = {
  id: string;
  receipt: string;
  revision: string;
  sealed?: string;
  state?: string;
  target?: string;
  thread: string;
};

export type ClaudeThread = Omit<import('../codex/types.ts').Thread, 'items'> & {
  items: Array<import('../codex/types.ts').Item & { receipt?: string }>;
  requests: Array<import('../codex/types.ts').Request>;
};
