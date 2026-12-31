import { memo, useEffect, useState, type CSSProperties } from 'react';

const loadCode = () => import('@nkzw/design/code');
type Tokens = ReturnType<typeof import('@nkzw/design/code').highlightCodeTokens>[number];

export const Command = memo(function Command({ text }: { text: string }) {
  const [result, setResult] = useState<{ text: string; tokens: Tokens }>();
  useEffect(() => {
    let live = true;
    void loadCode()
      .then(({ highlightCodeTokens }) => {
        if (!live) {
          return;
        }
        const [tokens] = highlightCodeTokens(text, 'bash');
        if (tokens?.length) {
          setResult({ text, tokens });
        }
      })
      .catch(() => {
        /* Keep the plain command if highlighting is unavailable. */
      });
    return () => {
      live = false;
    };
  }, [text]);
  return (
    <code className="commandPreview" title={text}>
      {result?.text === text
        ? result.tokens.map((token) => (
            <span key={token.offset} style={token.htmlStyle as CSSProperties}>
              {token.content}
            </span>
          ))
        : text}
    </code>
  );
});
