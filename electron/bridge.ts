import type { CallAgent, AgentEvent } from '../agent/protocol.ts';
import type { NoteMethods } from '../notes/types.ts';
import type { ReviewMethods } from '../review/types.ts';
export type Artifact = Omit<import('../agent/visual.ts').Visual, 'searchText'> & {
  path: string;
  type: 'report' | 'mockup';
  url: string;
};
export type Feedback = {
  comments: number;
  count: number;
  path: string;
  total: number;
  version: number;
};
export type MobileDrop =
  | { before?: string; id: string; type: 'project' }
  | { id: string; project: string; type: 'thread' };
export type MobileWorkspace = { icon: import('../agent/machines.ts').MachineIcon; name: string };
export type MobileThread = {
  agents?: Array<string>;
  id: string;
  mockups: Array<{ label: string; path: string; revision: string }>;
  projectID?: string;
  working?: boolean;
};
export type MobileProject = {
  artwork?: string;
  id: string;
  local?: boolean;
  name: string;
  removed?: boolean;
  template: boolean;
  tint?: string;
};
export type CloudAction = { type: 'list' | 'add' } | { host: string; type: 'forget' | 'open' };
export type AgentMode = 'auto' | 'codex' | 'claude';
export type AgentConfig = { claude: boolean; codex: boolean; mode: AgentMode; remote: boolean };
export type ReviewThread = {
  active?: boolean;
  dismissed?: Array<{ path: string; revision: string }>;
  id: string;
  updated: number;
};
export type Gleam = {
  addApp: (url: string, thread: string) => Promise<void>;
  agents: (mode: AgentMode) => Promise<AgentConfig>;
  artifact: (path: string, mounted?: boolean, threadId?: string) => Promise<Artifact>;
  attachmentPath: (file: File) => Promise<string>;
  cloudAgents: (action: CloudAction) => Promise<{ current?: string; hosts: Array<string> }>;
  codex: CallAgent;
  dismissBlocker: (id: string, turn: string) => Promise<void>;
  dismissReview: (id: string, path: string, revision: string, reopen: boolean) => Promise<void>;
  feedback: (url: string) => Promise<Feedback | null>;
  folder: (multi?: boolean) => Promise<Array<string>>;
  folders: (prefix: string) => Promise<Array<string>>;
  icon: (path: string) => Promise<string | null>;
  image: () => Promise<string | null>;
  info: () => Promise<{
    artifacts: string;
    home: string;
    hostname?: string;
    visualizations: string;
  }>;
  listen: (handle: (event: AgentEvent) => void) => () => void;
  machines: (
    action: import('../agent/machines.ts').MachineAction,
  ) => Promise<Array<import('../agent/machines.ts').MachineView>>;
  mobileDevices: (
    action: string,
    value?: string,
    mode?: string,
    name?: string,
  ) => Promise<{
    check?: string;
    devices?: Array<{ added: number; id: string; mode: string; name: string }>;
    expires?: number;
    link?: string;
    qr?: Array<Array<boolean>>;
  }>;
  mobileProjects: (projects?: Array<MobileProject>) => Promise<boolean>;
  mobileRelay: (enabled?: boolean) => Promise<{ enabled: boolean; installed: boolean }>;
  mobileThreads: (threads: Array<MobileThread>, workspace?: MobileWorkspace) => Promise<void>;
  notes: <M extends keyof NoteMethods>(
    method: M,
    ...args: NoteMethods[M][0]
  ) => Promise<NoteMethods[M][1]>;
  onClose: (handle: () => Promise<boolean>) => () => void;
  onMachines: (
    handle: (views: Array<import('../agent/machines.ts').MachineView>) => void,
  ) => () => void;
  onMobileDrop: (handle: (drop: MobileDrop) => Promise<boolean>) => () => void;
  open: (target: string, cwd?: string) => Promise<void>;
  openFolder: (path: string) => Promise<void>;
  platform: NodeJS.Platform;
  previewImage: (target: string, cwd: string, thumbnail?: boolean) => Promise<string>;
  previewVideo: (target: string, cwd: string) => Promise<string>;
  projectMatches: (
    id: string,
    projects: Array<import('../agent/projectOrigins.ts').Checkout>,
  ) => Promise<ReturnType<typeof import('../agent/projectOrigins.ts').compareOrigins>>;
  promptDraft: (
    thread: string,
    change?: import('../codex/drafts.ts').DraftChange,
  ) => Promise<import('../codex/drafts.ts').PromptDraft | null>;
  releaseArtifact: (url: string) => Promise<void>;
  releaseVideo: (url: string) => Promise<void>;
  remainingChoices: (
    path: string,
    threadId?: string,
  ) => Promise<{ feedback: Feedback | null; remaining: number | null; revision: string }>;
  resolvePath: (target: string, cwd?: string) => Promise<string>;
  review: <M extends keyof ReviewMethods>(
    method: M,
    params: ReviewMethods[M][0],
  ) => Promise<ReviewMethods[M][1]>;
  reviewAccents: (top: string, bottom: string) => void;
  search: (
    request: import('./searchIndex.ts').SearchRequest,
  ) => Promise<import('./searchIndex.ts').SearchPage>;
  service: (
    request: import('./services.ts').ServiceRequest,
  ) => Promise<import('./services.ts').ServiceInfo>;
  syncReviews: (threads: Array<ReviewThread>) => Promise<void>;
  workspaceNote: <T extends import('../notes/types.ts').WorkspaceNote>(
    threadId: string,
    request: T,
  ) => Promise<import('../notes/types.ts').WorkspaceNoteResult[T['action']]>;
  workspaceUpload: (
    threadId: string,
    file: File,
  ) => Promise<{ path: string; upload: import('../agent/protocol.ts').Upload }>;
};
