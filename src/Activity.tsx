import { Disclosure } from '@nkzw/design';
import { AnimatedNumber } from '@nkzw/design/animated-number';
import { BrowserIcon } from '@phosphor-icons/react/Browser';
import { CheckCircleIcon } from '@phosphor-icons/react/CheckCircle';
import { PulseIcon } from '@phosphor-icons/react/Pulse';
import { WarningCircleIcon } from '@phosphor-icons/react/WarningCircle';
import { memo, useEffect, useState, type CSSProperties } from 'react';
import type { Item } from '../codex/types.ts';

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

export function Activity({ items }: { items: Array<Item> }) {
  const Icon = items.every((item) => item.browser) ? BrowserIcon : PulseIcon;
  const [expanded, setExpanded] = useState(false);
  return (
    <Disclosure
      caret="end"
      className="activity"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
      title={
        <>
          <Icon aria-hidden size={16} />
          <span>
            {items.length === 1 ? (
              items[0].text
            ) : (
              <>
                <AnimatedNumber duration={180} reserve={1} value={items.length} variant="slide" />{' '}
                actions
              </>
            )}
          </span>
        </>
      }
    >
      {expanded &&
        items.map((action) => {
          const detail = [action.text, action.paths?.join(', ')].filter(Boolean).join(' ');
          const failed = action.status === 'failed' || !!action.exitCode;
          const Status = failed ? WarningCircleIcon : CheckCircleIcon;
          return (
            <div className="activityLine" key={action.id}>
              {(failed || action.status === 'completed' || action.exitCode === 0) && (
                <Status
                  aria-label={failed ? 'Failed' : 'Completed'}
                  className={failed ? 'activityError' : undefined}
                  size={16}
                />
              )}
              {action.command ? (
                <Command text={action.command} />
              ) : (
                <span title={detail}>{detail}</span>
              )}
              {failed && (
                <span className="activityError">
                  {action.exitCode ? 'Exit ' + action.exitCode : 'Failed'}
                </span>
              )}
            </div>
          );
        })}
    </Disclosure>
  );
}
