import type { Thread } from '../codex/types.ts';
export type Project = {
  folders: Array<string>;
  icon?: string;
  id: string;
  name: string;
  native?: boolean;
  removed?: boolean;
  tint?: string;
};
export const ungrouped = 'gleam:chats';

// Server assignments win. Explicit moves to local groups override Desktop defaults.
export function membership(
  t: Pick<Thread, 'id' | 'projectId' | 'desktopProjectId'>,
  list: Array<Project>,
  local: Record<string, string>,
) {
  const chats = list.find((p) => p.id === ungrouped);
  if (t.projectId) {
    return list.find((p) => p.id === t.projectId) ?? chats;
  }
  const move = local[t.id];
  if (move === ungrouped) {
    return chats;
  }
  return (
    (move && list.find((p) => p.id === move && !p.native)) ||
    list.find((p) => p.native && p.id === t.desktopProjectId) ||
    // Earlier Gleam builds saved the intended project locally for forks
    // without writing it to Codex. Never infer membership from a folder.
    (move && list.find((p) => p.id === move)) ||
    chats
  );
}

export function groupProjects(
  native: Array<Project>,
  custom: Array<Project>,
  threads: Array<Thread>,
  local: Record<string, string>,
  home: string,
  order: Array<string> = [],
) {
  const entries = new Map<string, Project>();
  for (const p of native) {
    if (p.id !== ungrouped) {
      entries.set(p.id, { ...p, native: p.native ?? true });
    }
  }
  for (const p of custom) {
    if (p.id !== ungrouped) {
      entries.set(p.id, { ...entries.get(p.id), ...p });
    }
  }
  // Keep new projects at the top without turning synced projects into local overrides.
  const result = [...entries.values()];
  if (order.length) {
    const ranks = new Map(order.map((id, i) => [id, i]));
    result.sort((a, b) => (ranks.get(a.id) ?? -1) - (ranks.get(b.id) ?? -1));
  }
  if (threads.some((t) => !t.parentId && !membership(t, result, local))) {
    result.push({ folders: [home], icon: 'Chats', id: ungrouped, name: 'Chats' });
  }
  return result;
}
