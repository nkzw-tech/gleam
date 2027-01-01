import { appendText, prependText } from '@nkzw/idee-editor/capture';
import { machineId } from '../agent/machines.ts';
import { flushNotes, getDraft, getPinnedNotes, readNotes } from './state.ts';
import type { NoteDocument } from './types.ts';

export type Placement = 'prepend' | 'append';
type Listener = (note: NoteDocument, workspace: string) => void;
const listeners = new Set<Listener>();

export function onCapture(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function captureDraft(thread: string, text: string, placement: Placement) {
  const workspace = machineId(thread);
  const pins = getPinnedNotes(thread);
  const { active } = readNotes(thread);
  const id = pins.includes(active) ? active : pins[0];
  if (!id) {
    throw Error('Pin a Markdown file to this thread first.');
  }
  if (!(await flushNotes()) || getDraft(id, workspace)) {
    throw Error('Resolve the unsaved edits in the pinned note first.');
  }
  const note = workspace
    ? await window.gleam.workspaceNote(thread, { action: 'read', id })
    : await window.gleam.notes('read', { id });
  if (!note || !getPinnedNotes(thread).includes(id) || getDraft(id, workspace)) {
    throw Error('The pinned note changed. Check it before trying again.');
  }
  const insert = placement === 'prepend' ? prependText : appendText;
  const updated = { ...note, content: insert(note.content, text) };
  const result = workspace
    ? await window.gleam.workspaceNote(thread, { action: 'save', ...updated })
    : await window.gleam.notes('save', updated);
  if (result.status !== 'saved') {
    throw Error('The pinned note changed. Your draft is still in the composer.');
  }
  return result.document;
}

export function showCapture(thread: string, note: NoteDocument) {
  for (const listener of listeners) {
    listener(note, machineId(thread) ?? '');
  }
}
