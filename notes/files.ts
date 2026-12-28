import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open, realpath, rename, unlink } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import type { NoteDocument, SaveResult } from './types.ts';

const maxBytes = 2 * 1024 * 1024;
function checkContent(content: string) {
  if (
    typeof content !== 'string' ||
    content.includes('\0') ||
    Buffer.byteLength(content) > maxBytes
  ) {
    throw new Error('Choose a Markdown text file up to 2 MB.');
  }
}

function documentOf(id: string, content: string): NoteDocument {
  checkContent(content);
  return { content, id, version: createHash('sha256').update(content).digest('hex') };
}

export async function resolveNotePath(path: string) {
  if (
    !isAbsolute(path) ||
    !/^([^.][^/\\]*)\.(md|markdown)$/i.test(basename(path)) ||
    path.includes('\0')
  ) {
    throw new Error('Choose a visible Markdown file.');
  }
  return join(await realpath(dirname(path)), basename(path));
}

async function snapshot(id: string) {
  // Open the selected regular file directly. A replacement symlink must never become a write grant.
  if ((await resolveNotePath(id)) !== resolve(id)) {
    throw new Error('Reopen the note from its new folder.');
  }
  const file = await open(id, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > maxBytes) {
      throw new Error('Choose a Markdown text file up to 2 MB.');
    }
    const data = await file.readFile();
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
    return { document: documentOf(id, content), mode: stat.mode & 0o777 };
  } finally {
    await file.close();
  }
}
export async function readNote(id: string) {
  return (await snapshot(id)).document;
}

async function writeNew(path: string, content: string, mode: number) {
  const file = await open(path, 'wx', mode);
  try {
    await file.writeFile(content, 'utf8');
    await file.sync();
  } finally {
    await file.close();
  }
}

export async function createNote(path: string, content = '') {
  const id = await resolveNotePath(path);
  checkContent(content);
  await writeNew(id, content, 0o600);
  return documentOf(id, content);
}

const writes = new Map<string, Promise<unknown>>();

export async function saveNote(id: string, version: string, content: string): Promise<SaveResult> {
  const next = documentOf(id, content);
  const previous = writes.get(id);
  const write = async (): Promise<SaveResult> => {
    const current = await snapshot(id);
    if (current.document.version !== version) {
      return { document: current.document, status: 'conflict' };
    }
    if (current.document.version === next.version) {
      return { document: current.document, status: 'saved' };
    }
    const temporary = join(dirname(id), '.gleam-' + randomUUID() + '.tmp');
    try {
      await writeNew(temporary, content, current.mode);
      const latest = await readNote(id);
      if (latest.version !== version) {
        return { document: latest, status: 'conflict' };
      }
      await rename(temporary, id);
      return { document: next, status: 'saved' };
    } finally {
      await unlink(temporary).catch(() => {});
    }
  };
  const task = previous ? previous.then(write, write) : write();
  writes.set(id, task);
  try {
    return await task;
  } finally {
    if (writes.get(id) === task) {
      writes.delete(id);
    }
  }
}
