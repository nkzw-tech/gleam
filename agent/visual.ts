import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { constants, open, type FileHandle } from 'node:fs/promises';
import { parse, type DefaultTreeAdapterMap } from 'parse5';

export function previewVersion(stat: Stats) {
  return createHash('sha256')
    .update([stat.dev, stat.ino, stat.size, stat.ctimeMs, stat.mtimeMs].join(':'))
    .digest('hex');
}

export type Presentation = 'inline' | 'card' | 'workspace';
export type Visual = {
  height?: number;
  presentation?: Presentation;
  searchText?: string;
};

// Static content only. Never run a document to index it. React and canvas
// visuals can describe their initial view with a short gleam-search meta tag.
export function describeVisual(html: string): Visual {
  const meta = new Map<string, string>();
  const text: Array<string> = [];
  let length = 0;
  const pending: Array<DefaultTreeAdapterMap['node']> = [parse(html)];
  while (pending.length && length < 6000) {
    const node = pending.pop()!;
    if ('tagName' in node) {
      const attr = (name: string) => node.attrs.find((a) => a.name === name)?.value;
      if (node.tagName === 'meta') {
        meta.set(attr('name')?.toLowerCase() ?? '', attr('content') ?? '');
      }
      if (
        ['script', 'style', 'template', 'noscript', 'textarea', 'iframe'].includes(node.tagName) ||
        attr('hidden') !== undefined ||
        attr('aria-hidden') === 'true'
      ) {
        continue;
      }
    }
    if ('value' in node) {
      const part = node.value.trim();
      if (part) {
        text.push(part);
        length += part.length;
      }
    } else if ('childNodes' in node) {
      for (let i = node.childNodes.length - 1; i >= 0; i--) {
        pending.push(node.childNodes[i]);
      }
    }
  }
  const mode = meta.get('gleam-presentation');
  const presentation =
    mode === 'inline' || mode === 'workspace' || mode === 'card' ? mode : undefined;
  const height = Number(meta.get('gleam-height'));
  const searchText = [meta.get('gleam-search'), ...text]
    .join(' ')
    .replaceAll(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
  return {
    ...(presentation === 'inline' &&
      Number.isInteger(height) &&
      height >= 48 &&
      height <= 800 && { height }),
    presentation,
    ...(searchText && { searchText }),
  };
}

// Callers open the file under their own trusted review roots first. Cache
// metadata only, scoped to this revision, never file handles or HTML.
const descriptions = new Map<string, Visual>();
export async function readVisual(file: FileHandle, headerOnly = false): Promise<Visual> {
  const stat = await file.stat();
  if (!stat.isFile() || !stat.size || stat.size > 80 * 1024 * 1024) {
    throw Error('Invalid visual');
  }
  const key = [
    headerOnly && stat.size > 32_768,
    stat.dev,
    stat.ino,
    stat.size,
    stat.ctimeMs,
    stat.mtimeMs,
  ].join(':');
  const cached = descriptions.get(key);
  if (cached) {
    return cached;
  }
  const size = headerOnly || stat.size > 2 * 1024 * 1024 ? Math.min(stat.size, 32_768) : stat.size;
  const data = Buffer.alloc(size);
  let offset = 0;
  while (offset < size) {
    const { bytesRead } = await file.read(data, offset, size - offset, offset);
    if (!bytesRead) {
      throw Error('Visual changed');
    }
    offset += bytesRead;
  }
  const result = describeVisual(data.toString());
  if (descriptions.size >= 128) {
    descriptions.delete(descriptions.keys().next().value!);
  }
  descriptions.set(key, result);
  return result;
}

export async function visualAt(path: string) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  try {
    return await readVisual(file);
  } finally {
    await file.close();
  }
}
