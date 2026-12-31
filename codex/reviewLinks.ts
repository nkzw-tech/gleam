export type Link = { label: string; path: string };
export function localPath(href: string) {
  try {
    const path = href.replace(/^file:\/\//, '').split('#')[0];
    return decodeURIComponent(path);
  } catch {
    return href;
  }
}

export function reviewLinks(text: string, roots: Array<string>): Array<Link> {
  const paths = new Map<string, string>();
  const clean = text.replaceAll(/^```[^]*?^```/gm, '');
  for (const match of clean.matchAll(
    /\[([^\]\n]+)\]\(<?((?:file:\/\/)?(?:\/|[A-Za-z]:[\\/])[^<>\n]+?\.html?)>?(?:#[^)]*)?\)/gi,
  )) {
    const path = localPath(match[2]);
    if (roots.some((root) => root && path.startsWith(root + '/'))) {
      paths.set(path, match[1]);
    }
  }
  return [...paths].map(([path, label]) => ({ label, path }));
}
