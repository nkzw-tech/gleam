import { Button, CopyButton, Disclosure, SegmentedControl, TextShimmer } from '@nkzw/design';
import { AnimatedNumber } from '@nkzw/design/animated-number';
import { BrowserIcon } from '@phosphor-icons/react/Browser';
import { PulseIcon } from '@phosphor-icons/react/Pulse';
import { WarningCircleIcon } from '@phosphor-icons/react/WarningCircle';
import { memo, useRef, useEffect, useState, type CSSProperties } from 'react';
import type { Inspector, Item, Problem } from '../agent/protocol.ts';
import { Photo } from './Filmstrip.tsx';
import { fit, ZoomControl } from './ImageZoom.tsx';
import { attempt, attachFiles, rpc, useLimits } from './state.ts';
import { WindowDetails, period } from './UsageRing.tsx';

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

export function ProblemDetails({ problem, text }: { problem?: Problem; text: string }) {
  const { usage } = useLimits();
  const labels = {
    auth: 'Check your Codex sign-in',
    budget: 'Spending limit reached',
    busy: 'Codex is busy',
    context: 'Context window full',
    limit: 'Codex usage limit reached',
    rate: 'Too many requests',
  };
  const [help, toggle] = useState(false);
  if (!problem) {
    return <span>{text}</span>;
  }
  return (
    <div className="inlineIssue">
      <strong>{labels[problem]}</strong>
      <span>{text}</span>
      {problem === 'limit' && (
        <>
          {usage?.primary && (
            <WindowDetails label={period(usage.primary.minutes, 'Primary')} limit={usage.primary} />
          )}
          {usage?.secondary && (
            <WindowDetails
              label={period(usage.secondary.minutes, 'Secondary')}
              limit={usage.secondary}
            />
          )}
        </>
      )}
      {problem === 'auth' && (
        <>
          <Button onClick={() => toggle(!help)} size="small">
            {help ? 'Hide details' : 'How to sign in'}
          </Button>
          {help && (
            <span>
              Check your account in Codex on the Mac. If needed, run <code>codex login</code> in
              Terminal.
            </span>
          )}
        </>
      )}
    </div>
  );
}

function Picture({
  index,
  item,
  label,
  threadId,
}: {
  index: number;
  item: Item;
  label: string;
  threadId: string;
}) {
  const [src, set] = useState<string>(),
    [zoom, change] = useState(fit),
    [opened, show] = useState(false);
  const file = useRef<HTMLInputElement>(null),
    root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let live = true;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) {
          return;
        }
        observer.disconnect();
        void rpc('picture', { index, itemId: item.id, threadId, turnId: item.turnId }).then(
          (url) => {
            if (live) {
              set(url || '');
            }
          },
          () => {
            if (live) {
              set('');
            }
          },
        );
      },
      { rootMargin: '200px' },
    );
    if (root.current) {
      observer.observe(root.current);
    }
    return () => {
      live = false;
      observer.disconnect();
    };
  }, [threadId, item.id, item.turnId, index, item.status]);
  return (
    <div className="savedPhoto" ref={root}>
      {src === undefined ? (
        <TextShimmer>Loading image…</TextShimmer>
      ) : src === '' ? (
        <>
          <span>{label} · Preview unavailable</span>
          {item.type === 'user' && (
            <>
              <input
                accept="image/png,image/jpeg,image/webp,image/gif"
                hidden
                onChange={(e) => {
                  attempt(attachFiles(threadId, Array.from(e.target.files ?? [])));
                  e.target.value = '';
                }}
                ref={file}
                type="file"
              />
              <Button onClick={() => file.current?.click()} size="small">
                Reattach
              </Button>
            </>
          )}
        </>
      ) : opened ? (
        <div className="chatImages">
          <div className="row">
            <span>{label}</span>
            <i />
            <ZoomControl change={change} zoom={zoom} />
            <Button onClick={() => show(false)} size="small">
              Close
            </Button>
          </div>
          <div className="imageStage filmStage">
            <Photo
              cache={new Map([[label, src]])}
              change={change}
              cwd=""
              label={label}
              open={() => show(false)}
              path={label}
              wash
              zoom={zoom}
            />
          </div>
        </div>
      ) : (
        <button
          aria-label={'Inspect ' + label}
          className="flat"
          onClick={() => show(true)}
          type="button"
        >
          <img alt={label} onError={() => set('')} src={src} />
        </button>
      )}
    </div>
  );
}
export function Pictures({ item, threadId }: { item: Item; threadId: string }) {
  if (item.type === 'assistant' && item.status === 'inProgress') {
    return <TextShimmer>Generating image…</TextShimmer>;
  }
  return item.pictures?.map((p) => (
    <Picture key={p.index} {...p} item={item} threadId={threadId} />
  ));
}

function Details({ action, threadId }: { action: Item; threadId: string }) {
  const [result, set] = useState<Inspector>(),
    [tab, select] = useState('output');
  useEffect(() => {
    let live = true;
    void rpc('inspect', { itemId: action.id, threadId, turnId: action.turnId }).then(
      (r) => {
        if (live) {
          set(r ?? {});
        }
      },
      () => {
        if (live) {
          set({});
        }
      },
    );
    return () => {
      live = false;
    };
  }, [action.id, action.turnId, action.status, threadId]);
  const text = tab === 'inputs' ? result?.inputs : result?.output;
  return (
    <div className="actionInspector">
      <div className="row">
        {action.inspector === 'tool' ? (
          <SegmentedControl
            label="Tool call"
            onChange={select}
            options={[
              { label: action.status === 'failed' ? 'Error' : 'Result', value: 'output' },
              { label: 'Inputs', value: 'inputs' },
            ]}
            value={tab}
          />
        ) : (
          <strong>Output</strong>
        )}
        <i />
        {text && (
          <CopyButton size="small" text={text}>
            Copy
          </CopyButton>
        )}
      </div>
      {result ? <pre>{text ?? 'Details unavailable'}</pre> : <TextShimmer>Loading…</TextShimmer>}
    </div>
  );
}
function failedAction(item: Item) {
  return !!item.failure || item.status === 'failed' || item.status === 'blocked' || !!item.exitCode;
}
function Line({ item, running, threadId }: { item: Item; running: boolean; threadId: string }) {
  const [open, toggle] = useState(false);
  const failed = failedAction(item);
  const canOpen = !!(item.inspector || item.pictures || item.detail);
  const label = item.command || [item.text, item.paths?.join(', ')].filter(Boolean).join(' ');
  const body = running ? (
    <TextShimmer>{label}</TextShimmer>
  ) : item.command ? (
    <Command text={item.command} />
  ) : (
    <span>{label}</span>
  );
  return (
    <>
      <div className="activityLine">
        {failed && <WarningCircleIcon aria-label="Failed" className="activityError" size={16} />}
        {canOpen ? (
          <button
            aria-expanded={open}
            className="flat actionTarget"
            onClick={() => toggle(!open)}
            title={label}
            type="button"
          >
            {body}
          </button>
        ) : (
          body
        )}
        {failed && (
          <span className="activityError">
            {item.exitCode
              ? 'Exit ' + item.exitCode
              : item.status === 'blocked'
                ? 'Blocked'
                : 'Failed'}
          </span>
        )}
      </div>
      {open && item.pictures && <Pictures item={item} threadId={threadId} />}
      {open && item.inspector && <Details action={item} key={item.status} threadId={threadId} />}
      {open && item.detail && <div className="actionInspector">{item.detail}</div>}
      {item.failure && <div className="activityError">{item.failure}</div>}
    </>
  );
}
export function Activity({
  active,
  items,
  threadId,
}: {
  active: boolean;
  items: Array<Item>;
  threadId: string;
}) {
  const Icon = items.every((i) => i.browser) ? BrowserIcon : PulseIcon;
  const [expanded, setExpanded] = useState(false);
  const single = items.length === 1 ? items[0] : undefined;
  const running = (i: Item) => active && (i.status === 'inProgress' || i.status === 'running');
  if (single?.standalone) {
    return <div className="activity">{single.text}</div>;
  }
  if (single && !failedAction(single)) {
    return (
      <div className="activity directAction">
        <Line item={single} running={running(single)} threadId={threadId} />
      </div>
    );
  }
  const label = single ? '1 action' : items.length + ' actions';
  return (
    <Disclosure
      caret="end"
      className="activity"
      onToggle={(e) => setExpanded(e.currentTarget.open)}
      title={
        <>
          <Icon aria-hidden size={16} />
          <span>
            {!expanded && items.some(running) ? (
              <TextShimmer>{label}</TextShimmer>
            ) : single ? (
              label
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
        items.map((i) => <Line item={i} key={i.id} running={running(i)} threadId={threadId} />)}
    </Disclosure>
  );
}
