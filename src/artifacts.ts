import { parser } from '@lezer/markdown';
import { reviewLinks, type Link } from '../codex/reviewLinks.ts';
export { localPath, type Link } from '../codex/reviewLinks.ts';
import { machineId } from '../agent/machines.ts';
export function feedbackKey(id: string, path: string) {
  const machine = machineId(id);
  return 'feedback:' + (machine ? machine + ':' : '') + path;
}
export async function openArtifact(path: string, threadId?: string) {
  const page = await window.gleam.artifact(path, false, threadId);
  return window.gleam.open(page.url);
}

// Cards, the expanded view and the outline share this plain-text title.
export function reviewTitle(label: string) {
  if (!/[*_`\\]/.test(label)) {
    return label;
  }
  let title = '';
  let cursor = 0;
  parser.parse(label).iterate({
    enter({ from, name, to }) {
      if (name === 'EmphasisMark' || name === 'CodeMark' || name === 'Escape') {
        title += label.slice(cursor, from);
        cursor = name === 'Escape' ? from + 1 : to;
      }
    },
  });
  return title + label.slice(cursor);
}

export function reviews(text: string, roots: Array<string>): Array<Link> {
  return reviewLinks(text, roots).map(({ label, path }) => ({ label: reviewTitle(label), path }));
}

// Only replace a link on its own line. Keep inline citations and code samples
// intact, and use a single preview even if a reply cites a file twice.
export function visualParts(text: string, roots: Array<string>): Array<string | Link> {
  const links = new Map(reviews(text, roots).map((link) => [link.path, link]));
  if (!links.size) {
    return [text];
  }
  const parts: Array<string | Link> = [];
  let start = 0;
  parser.parse(text).iterate({
    enter({ from, name, to }) {
      if (name !== 'Link') {
        return;
      }
      if ((from && text[from - 1] !== '\n') || (to < text.length && text[to] !== '\n')) {
        return;
      }
      const match = reviewLinks(text.slice(from, to), roots)[0];
      const link = match && links.get(match.path);
      if (!link) {
        return;
      }
      const before = text.slice(start, from).trimEnd();
      if (before) {
        parts.push(before);
      }
      parts.push(link);
      links.delete(link.path);
      start = to;
      while (text[start] === '\n') {
        start++;
      }
    },
  });
  if (start < text.length) {
    parts.push(text.slice(start));
  }
  return [...parts, ...links.values()];
}
