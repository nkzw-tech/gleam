import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from 'node:path';
import { createNote, readNote, resolveNotePath, saveNote } from '../notes/files.ts';
import type { WorkspaceNote } from '../notes/types.ts';
import type { Upload } from './protocol.ts';

export async function forwardFile(
  path: string,
  send: (
    part: Upload & { data?: string; finish?: boolean; index?: number },
  ) => Promise<{ received?: Array<number>; uploaded: boolean }>,
) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    const { size } = stat;
    if (!stat.isFile() || !size || size > 100 * 1024 * 1024) {
      throw Error('Choose a nonempty file up to 100 MB.');
    }
    const ext = extname(path);
    const name =
      (basename(path, ext)
        .replaceAll(/[^a-zA-Z0-9_-]/g, '_')
        .slice(0, 80) || 'file') + (/^\.[a-zA-Z0-9]{1,12}$/.test(ext) ? ext : '.bin');
    const hash = createHash('sha256');
    for await (const bytes of file.createReadStream({ autoClose: false, end: size - 1 })) {
      hash.update(bytes);
    }
    const upload = { id: hash.digest('hex'), name, size };
    const chunk = 64 * 1024;
    const status = await send(upload);
    if (status.uploaded) {
      return upload;
    }
    const received = new Set(status.received);
    let offset = 0;
    async function lane() {
      while (offset < size) {
        const position = offset;
        offset += chunk;
        if (received.has(position / chunk)) {
          continue;
        }
        const buffer = Buffer.alloc(Math.min(size - position, chunk));
        const { bytesRead } = await file.read(buffer, 0, buffer.length, position);
        if (bytesRead !== buffer.length) {
          throw Error('File changed during upload.');
        }
        await send({ ...upload, data: buffer.toString('base64'), index: position / chunk });
      }
    }
    await Promise.all(Array.from({ length: 8 }, lane));
    if (!(await send({ ...upload, finish: true })).uploaded) {
      throw Error('Incomplete workspace upload.');
    }
    return upload;
  } finally {
    await file.close();
  }
}

export async function workspaceNote(root: string, request: WorkspaceNote) {
  const { action, id } = request;
  const base = await realpath(root);
  const home = await realpath(homedir());
  const notes = join(home, 'Notes');
  const path = resolve(base, id.replace(/^~(?=\/|$)/, home));
  // A fresh workspace may not have a Notes folder. Browsing must not create it.
  if (action === 'create' && dirname(path) === notes) {
    await mkdir(notes, { mode: 0o700, recursive: true });
  }
  let target;
  try {
    target = action === 'list' ? await realpath(path) : await resolveNotePath(path);
  } catch (error) {
    if (
      action === 'list' &&
      path === notes &&
      Error.isError(error) &&
      'code' in error &&
      error.code === 'ENOENT'
    ) {
      return { entries: [], path: notes };
    }
    throw error;
  }
  if (
    ![base, notes].some((folder) => {
      const rest = relative(folder, target);
      return !isAbsolute(rest) && !rest.split('/').some((part) => part.startsWith('.'));
    })
  ) {
    throw Error('Choose a Markdown file in this workspace or ~/Notes.');
  }
  if (action === 'list') {
    const entries = (await readdir(target, { withFileTypes: true }))
      .filter(
        (e) =>
          !e.name.startsWith('.') &&
          (e.isDirectory() || (e.isFile() && /\.(md|markdown)$/i.test(e.name))),
      )
      .map((e) => ({ folder: e.isDirectory(), name: e.name }))
      .sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    return { entries: entries.slice(0, 500), path: target };
  }
  if (action === 'create') {
    return (await createNote(target, request.content)).id;
  }
  if (target !== id) {
    throw Error('Reopen the note from its new folder.');
  }
  if (action === 'save') {
    return saveNote(target, request.version, request.content);
  }
  if (action !== 'read') {
    throw Error('Unknown note action.');
  }
  const note = await readNote(target);
  return note.version === request.version ? null : note;
}
