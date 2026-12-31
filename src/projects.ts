import type { Thread } from '../agent/protocol.ts';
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

// Keep sidebar order even when projects are collapsed or the sidebar is hidden.
export function adjacentChat<T extends { id: string }>(
  chats: Array<T>,
  projects: Array<Project>,
  projectFor: (chat: T) => Project | undefined,
  current: string,
  direction: -1 | 1,
  accept?: (chat: T) => boolean,
) {
  const groups = new Map<string, Array<T>>();
  for (const project of projects) {
    if (!project.removed) {
      groups.set(project.id, []);
    }
  }
  for (const chat of chats) {
    const project = projectFor(chat);
    if (project) {
      groups.get(project.id)?.push(chat);
    }
  }
  const ordered = [...groups.values()].flat();
  const start = ordered.findIndex((chat) => chat.id === current);
  if (start < 0) {
    return;
  }
  for (let step = 1; step < ordered.length; step++) {
    const chat = ordered[(start + step * direction + ordered.length) % ordered.length];
    if (!accept || accept(chat)) {
      return chat;
    }
  }
}
