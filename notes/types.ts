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
