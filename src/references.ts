import { machineId } from '../agent/machines.ts';
import type { NoteAttachment } from '../notes/types.ts';
import { reviewTitle } from './artifacts.ts';

export type Reference = {
  id: string;
  image?: string;
  label: string;
  note?: NoteAttachment;
  text?: string;
  upload?: import('../agent/protocol.ts').Upload;
};
export type References = ReadonlyArray<Reference>;

export function replyLabel(markdown: string) {
  const line =
    markdown
      .split('\n')
      .map((part) => part.trim())
      .find((part) => part && !part.startsWith('```')) ?? 'Reply';
  const plain = reviewTitle(
    line.replace(/^#{1,6}\s+|^[-*>]\s+/, '').replaceAll(/!?\[([^\]]+)\]\([^)]+\)/g, '$1'),
  )
    .replaceAll(/\s+/g, ' ')
    .trim();
  return plain.length > 38 ? plain.slice(0, 37).trimEnd() + '…' : plain || 'Reply';
}

export function fileReference(path: string): Reference {
  const label = path.split(/[\\/]/).at(-1) || path;
  const id = 'path:' + path;
  return /\.(png|jpe?g|webp|gif)$/i.test(path)
    ? { id, image: path, label }
    : { id, label, text: 'Local file: ' + JSON.stringify(path) };
}

export async function stageFiles(
  thread: string,
  files: Array<File>,
  bridge: Pick<
    import('../electron/bridge.ts').Gleam,
    'workspaceUpload' | 'attachmentPath'
  > = window.gleam,
) {
  if (!machineId(thread)) {
    return Promise.allSettled(
      files.map(async (file) => fileReference(await bridge.attachmentPath(file))),
    );
  }
  // Each file already sends several chunks in parallel. Staging files
  // in order bounds SSH pressure and avoids racing identical manifests.
  const results: Array<PromiseSettledResult<Reference>> = [];
  for (const file of files) {
    try {
      const { path, upload } = await bridge.workspaceUpload(thread, file);
      results.push({
        status: 'fulfilled',
        value: { ...fileReference(path), text: undefined, upload },
      });
    } catch (error) {
      results.push({ reason: error, status: 'rejected' });
    }
  }
  return results;
}

export function imagePaths(references?: References) {
  return references?.flatMap((r) => (r.image && !r.upload ? [r.image] : []));
}

export function noteReference(note: NoteAttachment): Reference {
  const name = note.path.split('/').at(-1)!;
  return {
    id: note.scope === 'file' ? 'file:' + note.path : crypto.randomUUID(),
    label: note.scope === 'file' ? name : name + ' · ' + replyLabel(note.text),
    note,
  };
}

export function addReference(current: References = [], reference: Reference): References {
  const index = current.findIndex(
    (r) =>
      r.id === reference.id ||
      (r.note?.scope === 'selection' &&
        reference.note?.scope === 'selection' &&
        r.note.path === reference.note.path &&
        r.note.text === reference.note.text),
  );
  return index < 0
    ? [...current, reference]
    : current.with(index, { ...reference, id: current[index].id });
}

export function referenceContext(references?: References) {
  return references
    ?.map((r) => (r.note ? JSON.stringify(r.note) : r.text))
    .filter(Boolean)
    .join('\n\n');
}
