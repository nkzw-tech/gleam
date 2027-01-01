import type {
  Agent,
  Mention,
  Model,
  QueuedMessage,
  Request,
  Thread,
  Usage,
} from '../agent/protocol.ts';
import type { AgentConfig, Artifact } from '../electron/bridge.ts';
import type { ReviewTarget } from '../review/types.ts';
import type { Project } from './projects.ts';
import type { References } from './references.ts';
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
  localMachine?: { icon: import('../agent/machines.ts').MachineIcon; name: string };
  machineDefaults?: Record<string, string>;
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
  context?: string;
  key: string;
  mentions?: Array<Mention>;
  model?: Selection;
  references?: References;
  text: string;
};
export type Submission = Message & {
  after?: string | null;
  clientId?: string;
  queued?: boolean;
  turnId?: string;
};
export type Chat = Thread & {
  agents: Array<Agent>;
  attaching?: number;
  changeCard?: { after: string | null; revision: string };
  changed?: boolean;
  error?: string;
  hasDraft?: boolean;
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
export type ChatSummary = Omit<Chat, 'items'>;
export type Workspace = {
  agents?: AgentConfig;
  artifacts: string;
  claudeHistory?: boolean;
  claudeUsage?: Usage;
  collapsed: Array<string>;
  configuration?: { details?: string; warning: string };
  cursor?: string | null;
  error?: string;
  home: string;
  hostname?: string;
  loading: boolean;
  machines?: Array<import('../agent/machines.ts').MachineView>;
  models: Array<Model>;
  offline: { claude: boolean; codex: boolean };
  preferences: Settings;
  projects: Array<Project>;
  requests: Array<Request>;
  threads: Record<string, Chat>;
  usage?: Usage;
  visualizations: string;
};
export type PendingMockup = {
  itemId: string;
  label: string;
  path: string;
  remaining: number | null;
  revision: string;
  token: string;
};
