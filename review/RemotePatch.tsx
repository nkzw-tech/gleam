import { useEffect, useState, type CSSProperties } from 'react';
import type { PreviewLine, Repo } from './types.ts';

type Tokens = ReturnType<typeof import('@nkzw/design/code').highlightCodeTokens>;

const loadHighlighter = () => import('@nkzw/design/code');

export function RemotePatch({
  path,
  repo,
  scope,
}: {
  path: string;
  repo: Repo;
  scope: 'working' | 'thread';
}) {
  const [lines, show] = useState<Array<PreviewLine>>([]);
  const [colors, setColors] = useState<Tokens>([]);
  const { root, threadId } = repo;
  useEffect(() => {
    let current = true;
    void window.gleam
      .review('preview', { cwd: root, target: { path, scope }, threadId })
      .then(async (rows) => {
        if (!current || !rows?.length) {
          return;
        }
        show(rows);
        const { highlightCodeTokens } = await loadHighlighter();
        if (current) {
          const lang = path.split('.').at(-1)?.toLowerCase();
          setColors(highlightCodeTokens(rows.map((row) => row.text).join('\n'), lang));
        }
      })
      .catch(() => {
        /* Expand remains available for files with no text preview. */
      });
    return () => {
      current = false;
    };
  }, [path, root, scope, threadId]);
  if (!lines.length) {
    return null;
  }
  return (
    <pre aria-label={'Changes in ' + path} className="remotePatch">
      {lines.map(({ line, sign, text }, index) => (
        <span data-sign={sign} key={sign + line}>
          <span aria-hidden>{line}</span>
          <span>{sign === '-' ? '−' : sign}</span>
          <code>
            {colors[index]?.length
              ? colors[index].map((token) => (
                  <span key={token.offset} style={token.htmlStyle as CSSProperties}>
                    {token.content}
                  </span>
                ))
              : text}
          </code>
        </span>
      ))}
    </pre>
  );
}
