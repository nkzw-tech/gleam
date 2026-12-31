import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative } from 'node:path';
import { inspect } from './activity.ts';
import type { WireItem } from './protocol.ts';

export type Target = { itemId: string; threadId: string; turnId: string };
export type InspectionResult =
  | { data: Array<{ item: WireItem; turnId: string }> }
  | { result?: string; url?: string }
  | { thread: { cwd: string } };
export type Lookup = (
  method: 'thread/items/read' | 'thread/images/read' | 'thread/read',
  params: Record<string, string | number | boolean | Array<string>>,
) => Promise<InspectionResult>;
async function read(rpc: Lookup, { itemId, threadId, turnId }: Target) {
  const page = (await rpc('thread/items/read', {
    deferImages: true,
    itemIds: [itemId],
    threadId,
    turnId,
  })) as { data: Array<{ item: WireItem; turnId: string }> };
  return page.data.find((e) => e.turnId === turnId && e.item.id === itemId)?.item;
}
export async function inspector(rpc: Lookup, target: Target) {
  const item = await read(rpc, target);
  return item && inspect(item);
}
const max = 8 * 1024 * 1024;
function mime(bytes: Buffer) {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') {
    return 'png';
  }
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') {
    return 'jpeg';
  }
  if (bytes.subarray(0, 3).toString() === 'GIF') {
    return 'gif';
  }
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') {
    return 'webp';
  }
}
function uri(bytes: Buffer) {
  const kind = mime(bytes);
  if (kind && bytes.length <= max) {
    return 'data:image/' + kind + ';base64,' + bytes.toString('base64');
  }
}
async function local(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > max || stat.nlink !== 1) {
      return;
    }
    const bytes = Buffer.alloc(stat.size);
    if ((await handle.read(bytes)).bytesRead === stat.size) {
      return uri(bytes);
    }
  } finally {
    await handle.close();
  }
}
function clipboard(path: string) {
  return (
    dirname(dirname(path)) === tmpdir() &&
    /^gleam-\w+$/.test(basename(dirname(path))) &&
    /^Clipboard\.(png|jpg|gif|webp)$/.test(basename(path))
  );
}
// Let Codex keep pasted screenshots with their messages. Leave large files and
// user-selected paths in the local-image format.
export async function imageInputs(paths: Array<string>) {
  let budget = max;
  const inputs = [];
  for (const path of paths) {
    if (clipboard(path) && budget > 0) {
      const url = await local(path).catch(() => undefined);
      if (url && url.length <= budget) {
        inputs.push({ type: 'image', url });
        budget -= url.length;
        continue;
      }
    }
    inputs.push({ path, type: 'localImage' });
  }
  return inputs;
}
export async function picture(rpc: Lookup, target: Target & { index: number }, remote = false) {
  const { index, itemId, threadId, turnId } = target;
  if (!Number.isSafeInteger(index) || index < 0) {
    return;
  }
  const item = await read(rpc, target);
  if (!item) {
    return;
  }
  const input =
    item.type === 'userMessage'
      ? item.content?.filter((c) => c.type === 'image' || c.type === 'localImage')[index]
      : undefined;
  const ref =
    input?.imageRef ?? (item.type === 'imageGeneration' && index === 0 ? item.imageRef : undefined);
  if (ref) {
    const response = (await rpc('thread/images/read', {
      index: ref.index,
      itemId,
      threadId,
      turnId,
      ...(ref.sourceKey ? { sourceKey: ref.sourceKey } : null),
    })) as { result?: string; url?: string };
    const data = response.url ?? response.result;
    if (data && data.length <= max * 1.4 && !data.startsWith('http')) {
      return uri(Buffer.from(data.replace(/^data:image\/[\w+.-]+;base64,/, ''), 'base64'));
    }
  }
  if (remote) {
    return;
  }
  const path =
    input?.type === 'localImage'
      ? input.path
      : index === 0 && item.type === 'imageView'
        ? item.path
        : index === 0 && item.type === 'imageGeneration'
          ? item.savedPath
          : undefined;
  if (!path || !isAbsolute(path) || !/\.(png|jpe?g|webp|gif)$/i.test(path)) {
    return;
  }
  if (input || clipboard(path)) {
    return local(path);
  }
  const canonical = await realpath(path);
  const { thread } = (await rpc('thread/read', { includeTurns: false, threadId })) as {
    thread: { cwd: string };
  };
  for (const root of [
    thread.cwd,
    join(homedir(), 'Library/Application Support/Gleam/reviews'),
    join(homedir(), '.codex/generated_images'),
  ]) {
    if (!root || !isAbsolute(root)) {
      continue;
    }
    const resolved = await realpath(root).catch(() => undefined);
    if (!resolved || resolved === '/') {
      continue;
    }
    const rel = relative(resolved, canonical);
    if (!rel.startsWith('..') && !isAbsolute(rel)) {
      return local(canonical);
    }
  }
}
