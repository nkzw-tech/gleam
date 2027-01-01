import type { NoteDocument } from './types.ts';

type Save = () => Promise<boolean>;
const pending = new Set<Save>();
export function registerSave(save: Save) {
  pending.add(save);
  return () => {
    pending.delete(save);
  };
}
export async function flushNotes() {
  return (await Promise.all([...pending].map((save) => save()))).every(Boolean);
}

type NotesState = { active: string; pinned: Array<string>; source: boolean; tabs: Array<string> };
function storageKey(threadId: string) {
  return 'gleam.notes.v1:' + threadId;
}
function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') ?? fallback;
  } catch {
    return fallback;
  }
}
function paths(list: Array<string>) {
  return Array.isArray(list)
    ? [...new Set(list.filter((p) => typeof p === 'string' && p.length > 0))]
    : [];
}
export function getPinnedNotes(threadId: string) {
  // Pinning is a preference. Only files with open tabs are conversation context.
  const { pinned, tabs } = readNotes(threadId);
  const pins = new Set(pinned);
  return tabs.filter((path) => pins.has(path));
}
export function readNotes(threadId: string): NotesState {
  const { active = '', pinned, source, tabs } = read<Partial<NotesState>>(storageKey(threadId), {});
  const open = paths(tabs ?? []);
  return {
    active: open.includes(active) ? active : (open[0] ?? ''),
    pinned: paths(pinned ?? []),
    source: !!source,
    tabs: open,
  };
}
export function saveNotes(threadId: string, state: NotesState) {
  localStorage.setItem(storageKey(threadId), JSON.stringify(state));
}
export function getDraft(path: string, workspace = ''): NoteDocument | null {
  const draft = read<NoteDocument | null>('gleam.note-draft:' + workspace + path, null);
  return draft?.id === path &&
    typeof draft.content === 'string' &&
    typeof draft.version === 'string'
    ? draft
    : null;
}
export function saveDraft(note: NoteDocument, workspace = '') {
  localStorage.setItem('gleam.note-draft:' + workspace + note.id, JSON.stringify(note));
}
export function discardDraft(path: string, workspace = '') {
  localStorage.removeItem('gleam.note-draft:' + workspace + path);
}
