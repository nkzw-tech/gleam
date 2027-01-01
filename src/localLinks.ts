import { parser } from '@lezer/markdown';
import { localPath } from './artifacts.ts';

export function fileTarget(href: string) {
  if (!href || href.startsWith('#') || href.startsWith('//')) {
    return;
  }
  if (
    !/^[a-z][a-z\d+.-]*:/i.test(href.replace(/(:\d+){1,2}$/, '')) ||
    /^(?:file:|[a-z]:[\\/])/i.test(href)
  ) {
    return localPath(href);
  }
}

export function imagePath(href: string) {
  return mediaPath(href, /\.(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/i);
}
export function videoPath(href: string) {
  return mediaPath(href, /\.(mp4|m4v|mov|webm)$/i);
}
function mediaPath(href: string, format: RegExp) {
  if (!href || href.startsWith('#') || href.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(href)) {
    return;
  }
  const path = localPath(href);
  return format.test(path) ? path : undefined;
}

// Words removes file: URLs. Normalize only Markdown destinations, never code or
// prose. Local images are links until clicked, so rendering can't read a file.
export function localLinks(source: string) {
  if (!/file:\/\/|!\[/i.test(source)) {
    return source;
  }
  let out = '',
    cursor = 0;
  parser.parse(source).iterate({
    enter({ from, name, node, to }) {
      if (name !== 'URL' || !node.parent) {
        return;
      }
      const image = node.parent.name === 'Image';
      const raw = source.slice(from, to);
      const href = raw.startsWith('<') ? raw.slice(1, -1) : raw;
      const path = href.replace(/^file:\/\/(?:localhost)?(?=\/[^/])/i, '');
      if (image && (imagePath(path) || videoPath(path))) {
        const start = node.parent.from;
        out += source.slice(cursor, start);
        cursor = start + 1;
        if (source.startsWith('![]', start)) {
          out += videoPath(path) ? '[Video]' : '[Image]';
          cursor = start + 3;
        }
      }
      if (path !== href) {
        out += source.slice(cursor, from) + (raw.startsWith('<') ? '<' + path + '>' : path);
        cursor = to;
      }
    },
  });
  return out + source.slice(cursor);
}

// Keep unrelated galleries in message order. Explicit labels take precedence over filenames.
export function comparisonPaths(images: Map<string, string>) {
  if (images.size !== 2) {
    return;
  }
  const [a, b] = images.keys();
  function role(path: string) {
    const label = images.get(path)?.trim();
    return (
      label?.match(/^(before|after)\b/i)?.[1] ??
      path
        .split(/[\\/]/)
        .at(-1)
        ?.match(/(?:^|[._ -])(before|after)(?=[._ -])/i)?.[1]
    )?.toLowerCase();
  }
  const first = role(a),
    second = role(b);
  if (first === 'before' && second === 'after') {
    return [a, b];
  }
  if (first === 'after' && second === 'before') {
    return [b, a];
  }
}

// Never pass a remote file or loopback URL to the desktop shell. This also
// catches protocol-relative links and paths that an editor would expand.
export function remoteResource(href: string) {
  if (href.startsWith('#')) {
    return false;
  }
  if (!/^https?:\/\//i.test(href)) {
    return true;
  }
  try {
    const host = new URL(href).hostname.replace(/\.$/, '');
    return (
      host === 'localhost' ||
      host.endsWith('.localhost') ||
      host === '[::1]' ||
      host === '[::]' ||
      host === '0.0.0.0' ||
      host.startsWith('127.')
    );
  } catch {
    return true;
  }
}

export function remotePath(path: string, cwd: string) {
  const value = path.replace(/(:\d+){1,2}$|#L\d+.*$/, '');
  if (!cwd.startsWith('/') || value.startsWith('~/') || value.startsWith('//')) {
    return value;
  }
  const parts: Array<string> = [];
  for (const part of (value.startsWith('/') ? value : cwd + '/' + value).split('/')) {
    if (part === '..') {
      parts.pop();
    } else if (part && part !== '.') {
      parts.push(part);
    }
  }
  return '/' + parts.join('/');
}
