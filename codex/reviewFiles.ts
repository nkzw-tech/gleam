import { readFile, realpath, stat, lstat } from 'node:fs/promises';
import { isAbsolute, relative, sep } from 'node:path';

export function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
class InvalidReview extends Error {
  code = 'INVALID_REVIEW';
}

export async function resolveReview(roots: Array<string>, input: string) {
  const path = await realpath(input);
  if (!roots.some((root) => inside(root, path)) || !/\.html?$/i.test(path)) {
    throw new InvalidReview(
      'Open this file in your editor or move the review to the Gleam output folder.',
    );
  }
  return path;
}
export async function isMockup(path: string): Promise<boolean> {
  const info = await stat(path);
  if (!info.isFile() || info.size > 80 * 1024 * 1024) {
    throw new InvalidReview('Choose a standalone HTML file under 80 MB.');
  }
  return (await readFile(path, 'utf8')).includes('nkzw-mockup-server');
}
export async function readFeedback(path: string) {
  try {
    const info = await lstat(path);
    if (!info.isFile() || info.size > 8 * 1024 * 1024) {
      return null;
    }
    const { decisions } = JSON.parse(await readFile(path, 'utf8'));
    const items = decisions as Array<{
      comments?: Array<unknown>;
      note?: string;
      status: string;
    }>;
    return {
      comments: items.reduce(
        (n, d) => n + (d.note || d.status === 'revise' ? 1 : 0) + (d.comments?.length || 0),
        0,
      ),
      count: items.filter((d) => d.status === 'chosen').length,
      path,
      total: items.length,
      version: info.mtimeMs,
    };
  } catch {
    return null;
  }
}

// The revision belongs to the HTML, independent of edits to the decision file.
export async function reviewProgress(roots: Array<string>, input: string, knownRevision?: string) {
  const path = await resolveReview(roots, input);
  const info = await stat(path);
  const revision = [info.ino, info.mtimeMs, info.size].join('-');
  const mockup = revision === knownRevision || (await isMockup(path));
  const feedback = mockup ? await readFeedback(path.replace(/\.html?$/i, '.decisions.json')) : null;
  const remaining = feedback ? feedback.total - feedback.count : mockup ? null : 0;
  return { feedback, mockup, remaining, revision };
}
