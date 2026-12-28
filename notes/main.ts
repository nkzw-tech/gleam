import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { app, dialog, shell } from 'electron';
import { createNote, readNote, resolveNotePath, saveNote } from './files.ts';

// Persist only grants made via native file pickers. A path received over IPC is never a grant.
let grants: Set<string> | undefined;
const grantsFile = () => join(app.getPath('userData'), 'note-files.json');
function granted() {
  if (!grants) {
    try {
      const raw: unknown = JSON.parse(readFileSync(grantsFile(), 'utf8'));
      grants = new Set<string>(
        Array.isArray(raw) ? raw.filter((path) => typeof path === 'string') : [],
      );
    } catch {
      grants = new Set<string>();
    }
  }
  return grants;
}
function remember(paths: Array<string>) {
  const allowed = granted();
  for (const path of paths) {
    allowed.add(path);
  }
  const file = grantsFile();
  writeFileSync(file + '.tmp', JSON.stringify([...allowed]), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
const filters = [{ extensions: ['md', 'markdown'], name: 'Markdown' }];

export async function handleNotes(method: string, params: unknown) {
  const data = (params ?? {}) as {
    content?: unknown;
    depth?: unknown;
    id?: unknown;
    version?: unknown;
  };
  if (method === 'pick') {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      filters,
      properties: ['openFile', 'multiSelections'],
      title: 'Open notes',
    });
    if (canceled) {
      return [];
    }
    const paths = await Promise.all(filePaths.map(resolveNotePath));
    await Promise.all(paths.map(readNote));
    remember(paths);
    return paths;
  }
  if (method === 'create') {
    const { canceled, filePath } = await dialog.showSaveDialog({
      defaultPath: 'Untitled.md',
      filters,
      title: 'New note',
    });
    if (canceled || !filePath) {
      return null;
    }
    const doc = await createNote(filePath, typeof data.content === 'string' ? data.content : '');
    remember([doc.id]);
    return doc.id;
  }
  const id = data.id;
  if (typeof id !== 'string' || !granted().has(id)) {
    throw new Error('Use Open file to reopen this note.');
  }
  switch (method) {
    case 'read': {
      const note = await readNote(id);
      return note.version === data.version ? null : note;
    }
    case 'save': {
      if (typeof data.version !== 'string' || typeof data.content !== 'string') {
        throw new Error('Invalid note.');
      }
      return saveNote(id, data.version, data.content);
    }
    case 'open':
    case 'folder': {
      await readNote(id);
      let dest = id;
      if (method === 'folder') {
        const depth = Number(data.depth ?? 1);
        if (!Number.isInteger(depth) || depth < 1 || depth > 100) {
          throw new Error('Invalid folder.');
        }
        for (let i = 0; i < depth; i++) {
          dest = dirname(dest);
        }
      }
      const failure = await shell.openPath(dest);
      if (failure) {
        throw new Error(failure);
      }
      return;
    }
    default:
      throw new Error('Unknown notes operation.');
  }
}
