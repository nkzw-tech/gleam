import { parser } from '@lezer/markdown';

export type Link = { label: string; path: string };
export function localPath(href: string) {
  try {
    const path = href.replace(/^file:\/\//, '').split('#')[0];
    return decodeURIComponent(path);
  } catch {
    return href;
  }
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
  const paths = new Map<string, string>();
  const clean = text.replaceAll(/^```[^]*?^```/gm, '');
  for (const match of clean.matchAll(
    /\[([^\]\n]+)\]\(<?((?:file:\/\/)?(?:\/|[A-Za-z]:[\\/])[^<>\n]+?\.html?)>?(?:#[^)]*)?\)/gi,
  )) {
    const path = localPath(match[2]);
    if (roots.some((root) => root && path.startsWith(root + '/'))) {
      paths.set(path, reviewTitle(match[1]));
    }
  }
  return [...paths].map(([path, label]) => ({ label, path }));
}
