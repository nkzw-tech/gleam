import { appendText, prependText } from '@nkzw/idee-editor/capture';
import { flushNotes, getDraft, getPinnedNotes, readNotes } from './state.ts';
import type { NoteDocument } from './types.ts';

export type Placement = 'prepend' | 'append';
type Listener = (note: NoteDocument) => void;
const listeners = new Set<Listener>();

export function onCapture(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function captureDraft(thread: string, text: string, placement: Placement) {
  const pins = getPinnedNotes(thread);
  const { active } = readNotes(thread);
  const id = pins.includes(active) ? active : pins[0];
  if (!id) {
    throw Error('Pin a Markdown file to this thread first.');
  }
  if (!(await flushNotes()) || getDraft(id)) {
    throw Error('Resolve the unsaved edits in the pinned note first.');
  }
  const note = await window.gleam.notes('read', { id });
  if (!note || !getPinnedNotes(thread).includes(id) || getDraft(id)) {
    throw Error('The pinned note changed. Check it before trying again.');
  }
  const insert = placement === 'prepend' ? prependText : appendText;
  const result = await window.gleam.notes('save', {
    ...note,
    content: insert(note.content, text),
  });
  if (result.status !== 'saved') {
    throw Error('The pinned note changed. Your draft is still in the composer.');
  }
  return result.document;
}

export function showCapture(note: NoteDocument) {
  for (const listener of listeners) {
    listener(note);
  }
}
