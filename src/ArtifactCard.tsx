import { Button, Card, DropdownMenu } from '@nkzw/design';
import { ArrowsOutSimpleIcon } from '@phosphor-icons/react/ArrowsOutSimple';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { DotsThreeIcon } from '@phosphor-icons/react/DotsThree';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Artifact, Feedback } from '../electron/bridge.ts';
import { openArtifact, type Link } from './artifacts.ts';
import {
  attempt,
  markChoices,
  resolveReview,
  stored,
  type Chat,
  type Review,
  type Settings,
} from './state.ts';
import { Icon } from './UI.tsx';

export function ArtifactCard({
  chat,
  earlier,
  expand,
  feedback,
  itemId,
  link,
  marker,
  prefs,
}: {
  chat: Chat;
  earlier: boolean;
  expand: (view: Review) => void;
  feedback: (v: Feedback) => void;
  itemId: string;
  link: Link;
  marker: string;
  prefs: Settings;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [height, resize] = useState<number>();
  const [anchor, setAnchor] = useState<DOMRect>();
  const [revisionKey, setRevisionKey] = useState(0);
  const [page, set] = useState<Artifact>();
  const [error, fail] = useState('');
  const [reload, refresh] = useState(0);
  const [render, show] = useState(false);
  const expanded = chat.review?.kind === 'page' && chat.review.page.path === link.path;
  useEffect(() => {
    let active = true;
    const request = window.gleam.artifact(link.path, true);
    void request.then(
      (v) => {
        if (active) {
          set(v);
        }
      },
      (error_) => {
        if (active) {
          fail(String(error_));
        }
      },
    );
    return () => {
      active = false;
      void request.then(({ url }) => window.gleam.releaseArtifact(url)).catch(() => {});
    };
  }, [link.path, reload]);
  useEffect(() => {
    if (page?.type !== 'mockup') {
      return;
    }
    let live = true;
    let previousRevision: string | undefined;
    const poll = async () => {
      const progress = await window.gleam.remainingChoices(link.path).catch(() => null);
      if (!live || !progress) {
        return;
      }
      const { feedback: v, remaining, revision } = progress;
      if (previousRevision && previousRevision !== revision) {
        setRevisionKey((key) => key + 1);
      }
      previousRevision = revision;
      markChoices(chat.id, { itemId, label: link.label, path: link.path, remaining, revision });
      if (live && v && v.version > stored('feedback:' + v.path, 0)) {
        feedback(v);
      }
    };
    void poll();
    const timer = setInterval(poll, 1400);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [page, feedback, chat.id, itemId, link.label, link.path]);
  const inline = page?.presentation === 'inline' && page.type === 'report' && !prefs.browser;
  useLayoutEffect(() => {
    if (!inline || !page) {
      return;
    }
    const origin = new URL(page.url).origin;
    const measure = (event: MessageEvent) => {
      if (
        !frame.current ||
        event.source !== frame.current.contentWindow ||
        event.origin !== origin
      ) {
        return;
      }
      const value = event.data?.gleamHeight;
      if (Number.isFinite(value)) {
        resize(Math.min(800, Math.max(48, Math.ceil(value))));
      }
    };
    window.addEventListener('message', measure);
    return () => window.removeEventListener('message', measure);
  }, [inline, page]);
  if (error) {
    return (
      <Button
        onClick={() => {
          fail('');
          refresh((r) => r + 1);
        }}
        title={error}
      >
        Retry opening {link.label}
      </Button>
    );
  }
  if (!page) {
    return <Card>{link.label}</Card>;
  }
  const closed = chat.resolvedMockups?.find((m) => m.path === link.path);
  const review = closed ?? chat.mockups?.find((m) => m.path === link.path);
  const workspace = page.presentation === 'workspace';
  const compact = workspace || (earlier && !page.presentation && page.type === 'report');
  const visible = expanded || (!workspace && ((!prefs.browser && !compact) || render));
  const content = (visible || render || (compact && !workspace && !prefs.browser)) && (
    <div
      className="artifactSpace"
      data-size={page.type === 'mockup' ? prefs.presentation : 'report'}
      hidden={!visible}
      style={inline ? { height: height ?? page.height ?? 180 } : undefined}
    >
      <div className="artifactFrame" data-expanded={expanded}>
        <iframe
          key={revisionKey}
          loading="lazy"
          ref={frame}
          referrerPolicy="no-referrer"
          sandbox="allow-scripts allow-same-origin"
          src={page.url}
          title={link.label}
        />
      </div>
    </div>
  );
  if (inline) {
    return (
      <div className="inlineVisual" data-prompt-id={marker}>
        {content}
      </div>
    );
  }
  return (
    <Card className="artifact" data-compact={compact && !visible} data-prompt-id={marker}>
      <div
        className="row"
        onContextMenu={
          review
            ? (event) => {
                event.preventDefault();
                setAnchor(new DOMRect(event.clientX, event.clientY));
              }
            : undefined
        }
      >
        <strong>{link.label}</strong>
        <i />
        {review && (
          <>
            <button
              aria-label="Mockup actions"
              className="flat reviewMenu"
              onClick={(event) => setAnchor(event.currentTarget.getBoundingClientRect())}
              type="button"
            >
              <DotsThreeIcon size={18} weight="bold" />
            </button>
            {anchor && (
              <DropdownMenu
                anchor={anchor}
                label="Mockup actions"
                onClose={() => setAnchor(undefined)}
              >
                <DropdownMenu.Item
                  onClick={() => {
                    setAnchor(undefined);
                    resolveReview(chat.id, review, !!closed);
                  }}
                >
                  {closed ? 'Reopen review' : 'Mark as resolved'}
                </DropdownMenu.Item>
              </DropdownMenu>
            )}
          </>
        )}
        {!workspace &&
          (compact && !expanded ? (
            <Button aria-expanded={visible} onClick={() => show(!visible)} variant="quiet">
              {visible ? 'Collapse' : 'Show report'}
            </Button>
          ) : (
            prefs.browser &&
            !visible && (
              <Button onClick={() => show(true)} variant="quiet">
                Show inline
              </Button>
            )
          ))}
        <Icon
          icon={<ArrowSquareOutIcon />}
          label="Open in browser"
          onClick={() => attempt(openArtifact(page.path))}
        />
        <Button
          icon={<ArrowsOutSimpleIcon />}
          onClick={() => {
            if (prefs.browser || workspace) {
              show(true);
            }
            expand({ kind: 'page', label: link.label, page });
          }}
          variant="quiet"
        >
          Expand
        </Button>
      </div>
      {content}
    </Card>
  );
}
