export type NoteAttachment = { path: string; scope: 'selection' | 'file'; text: string };
export type NoteDocument = { content: string; id: string; version: string };

export type SaveResult = { document: NoteDocument; status: 'conflict' | 'saved' };
export type NoteMethods = {
  create: [[{ content: string }?], string | null];
  folder: [[{ depth?: number; id: string }], void];
  open: [[{ id: string }], void];
  pick: [[], Array<string>];
  read: [[{ id: string; version?: string }], NoteDocument | null];
  save: [[NoteDocument], SaveResult];
};
export type WorkspaceNote =
  | { action: 'list'; id: string }
  | { action: 'create'; content?: string; id: string }
  | ({ action: 'save' } & NoteDocument)
  | { action: 'read'; id: string; version?: string };
export type NoteDirectory = { entries: Array<{ folder: boolean; name: string }>; path: string };
export type WorkspaceNoteResult = {
  create: string;
  list: NoteDirectory;
  read: NoteDocument | null;
  save: SaveResult;
};
