import { Button, Card, DropdownMenu } from '@nkzw/design';
import { ArrowsOutSimpleIcon } from '@phosphor-icons/react/ArrowsOutSimple';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { DotsThreeIcon } from '@phosphor-icons/react/DotsThree';
import { useEffect, useState } from 'react';
import type { Artifact, Feedback } from '../electron/bridge.ts';
import type { Link } from './artifacts.ts';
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
  const [anchor, setAnchor] = useState<DOMRect>();
  const [revisionKey, setRevisionKey] = useState(0);
  const [page, set] = useState<Artifact>();
  const [error, fail] = useState('');
  const [reload, refresh] = useState(0);
  const [render, show] = useState(false);
  const expanded = chat.review?.kind === 'page' && chat.review.page.path === link.path;
  useEffect(() => {
    let active = true;
    window.gleam
      .artifact(link.path)
      .then((v) => {
        if (active) {
          set(v);
        }
      })
      .catch((error_) => {
        if (active) {
          fail(String(error_));
        }
      });
    return () => {
      active = false;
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
  const compact = earlier && page.type === 'report';
  const visible = (!prefs.browser && !compact) || render || expanded;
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
        {compact && !expanded ? (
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
        )}
        <Icon
          icon={<ArrowSquareOutIcon />}
          label="Open in browser"
          onClick={() => attempt(window.gleam.open(page.url))}
        />
        <Button
          icon={<ArrowsOutSimpleIcon />}
          onClick={() => {
            if (prefs.browser) {
              show(true);
            }
            expand({ kind: 'page', label: link.label, page });
          }}
          variant="quiet"
        >
          Expand
        </Button>
      </div>
      {(visible || (compact && !prefs.browser)) && (
        <div
          className="artifactSpace"
          data-size={page.type === 'mockup' ? prefs.presentation : 'report'}
          hidden={!visible}
        >
          <div className="artifactFrame" data-expanded={expanded}>
            <iframe
              key={revisionKey}
              loading="lazy"
              referrerPolicy="no-referrer"
              sandbox="allow-scripts allow-same-origin"
              src={page.url}
              title={link.label}
            />
          </div>
        </div>
      )}
    </Card>
  );
}
