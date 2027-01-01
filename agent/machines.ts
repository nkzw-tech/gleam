import type { AgentAPI, AgentEvent, Item, Model, Request, Thread, Usage } from './protocol.ts';

export const machineIcons = [
  'laptop',
  'mini',
  'display',
  'tower',
  'cloud',
  'server',
  'terminal',
  'cube',
] as const;
export type MachineIcon = (typeof machineIcons)[number];
export function initialIcon(name: string): MachineIcon {
  const text = name.toLowerCase().replaceAll(/[ ._-]/g, '');
  if (/macbook|laptop|mbp|thinkpad/.test(text)) {
    return 'laptop';
  }
  if (/mini|studio/.test(text)) {
    return 'mini';
  }
  if (/cloud|runner/.test(text)) {
    return 'cloud';
  }
  if (/server|nas/.test(text)) {
    return 'server';
  }
  if (/tower|macpro/.test(text)) {
    return 'tower';
  }
  if (/vm|docker/.test(text)) {
    return 'cube';
  }
  return 'display';
}
export type Machine = {
  agents: Array<'codex' | 'claude'>;
  available?: Array<'codex' | 'claude'>;
  host: string;
  icon: MachineIcon;
  id: string;
  links?: Record<string, string>;
  name: string;
  paused: boolean;
  phone: 'off' | 'read' | 'control';
  wake?: boolean;
  workspaceID?: string;
};
export type MachineProject = AgentAPI['projects']['result'][number];
export type MachineView = Machine & {
  claudeUsage?: Usage;
  cursor?: string | null;
  error?: string;
  models: Array<Model>;
  online: boolean;
  projects: Array<MachineProject>;
  requests: Array<Request>;
  reviewRoots?: Array<string>;
  threads: Array<Thread>;
  usage?: Usage;
};
export type MachineAction =
  | { type: 'list' }
  | { code: string; host: string; phone: Machine['phone']; type: 'add' }
  | {
      machine: Pick<Machine, 'id'> &
        Partial<Pick<Machine, 'agents' | 'icon' | 'links' | 'name' | 'paused' | 'phone' | 'wake'>>;
      type: 'update';
    }
  | { id: string; type: 'more' | 'remove' | 'wake' };
export function machineId(id?: string) {
  return id?.match(/^(?:claude:)?ws:([a-f0-9-]{36}):/)?.[1];
}
export function scope(key: string, id: string) {
  return (id.startsWith('claude:') ? 'claude:' : '') + 'ws:' + key + ':' + id;
}
export function localId(key: string, id: string) {
  if (machineId(id) !== key) {
    throw Error('This belongs to another workspace.');
  }
  return id.replace(/^(?:claude:)?ws:[a-f0-9-]{36}:/, '');
}
export function scopedRequest(key: string, r: Request): Request {
  return {
    ...r,
    id: scope(key, r.id),
    rootThreadId: r.rootThreadId && scope(key, r.rootThreadId),
    threadId: scope(key, r.threadId),
  };
}
export function scopedItem(key: string, item: Item): Item {
  return item.agents
    ? { ...item, agents: item.agents.map((a) => ({ ...a, id: scope(key, a.id) })) }
    : item;
}
export function scopedThread(key: string, t: Thread): Thread {
  return {
    ...t,
    desktopProjectId: t.desktopProjectId && scope(key, t.desktopProjectId),
    id: scope(key, t.id),
    items: t.items.map((i) => scopedItem(key, i)),
    parentId: t.parentId && scope(key, t.parentId),
    projectId: t.projectId && scope(key, t.projectId),
  };
}
export function scopedEvent(key: string, event: AgentEvent): AgentEvent | undefined {
  if (!('threadId' in event)) {
    return;
  }
  const e = { ...event, threadId: scope(key, event.threadId) };
  switch (e.type) {
    case 'resolved':
      return { ...e, id: scope(key, e.id) };
    case 'request':
      return { ...e, request: scopedRequest(key, e.request) };
    case 'agent':
      return { ...e, agent: { ...e.agent, id: scope(key, e.agent.id) } };
    case 'item':
      return { ...e, item: scopedItem(key, e.item) };
    case 'move':
      return { ...e, projectId: e.projectId && scope(key, e.projectId) };
    default:
      return e;
  }
}
