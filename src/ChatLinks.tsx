import { DropdownMenu } from '@nkzw/design';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { CopyIcon } from '@phosphor-icons/react/Copy';
import { GitPullRequestIcon } from '@phosphor-icons/react/GitPullRequest';
import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import { pullRequest } from '../review/github.ts';
import type { ReviewTarget } from '../review/types.ts';
import { openArtifact } from './artifacts.ts';
import { ChatImages, galleryFor, type Gallery } from './ChatImages.tsx';
import { useFilePreview } from './FilePreview.tsx';
import { fileTarget, imagePath, videoPath, remotePath, remoteResource } from './localLinks.ts';
import { attempt } from './state.ts';
import { transition } from './transition.ts';

type Link = {
  anchor: DOMRect;
  element: HTMLAnchorElement;
  href: string;
  path?: string;
  viewport: DOMRect;
};

function linkAt(event: MouseEvent | KeyboardEvent): Link | undefined {
  const link = (event.target as Element).closest<HTMLAnchorElement>('a[href]');
  const href = link?.getAttribute('href');
  if (!link || !href || event.defaultPrevented) {
    return;
  }
  event.preventDefault();
  return {
    anchor:
      'clientX' in event && (event.clientX || event.clientY)
        ? new DOMRect(event.clientX, event.clientY)
        : link.getBoundingClientRect(),
    element: link,
    href,
    path: fileTarget(href),
    viewport: event.currentTarget.getBoundingClientRect(),
  };
}

export function useChatLinks(
  cwd: string,
  roots: Array<string>,
  review: (target: ReviewTarget) => void,
  remote?: (path: string) => ReviewTarget | undefined,
  threadId?: string,
) {
  const preview = useFilePreview(cwd);
  function inspect(target: EventTarget, keyboard: boolean) {
    const anchor = (target as Element).closest<HTMLAnchorElement>('a[href]');
    if (!remote && anchor && !menu) {
      const path = fileTarget(anchor.getAttribute('href')!);
      if (path) {
        preview.show(anchor, path, keyboard);
      }
    }
  }
  const [gallery, setGallery] = useState<Gallery & { expanded?: boolean }>();
  const [menu, setMenu] = useState<Link>();
  const [feedback, setFeedback] = useState<{ link: Link; message: string }>();
  useEffect(() => {
    if (feedback) {
      const timeout = setTimeout(() => setFeedback(undefined), 1300);
      return () => clearTimeout(timeout);
    }
  }, [feedback]);

  function open(link: Link, external = false) {
    const { element, href, path } = link;
    if (
      path &&
      /\.html?$/i.test(path) &&
      roots.some((root) => root && path.startsWith(root + '/'))
    ) {
      setMenu(undefined);
      attempt(openArtifact(path, threadId));
      return;
    }
    if (remote && remoteResource(href)) {
      const target = path && remote(remotePath(path, cwd));
      if (target) {
        setMenu(undefined);
        review(target);
      } else {
        setMenu(link);
      }
      return;
    }
    setMenu(undefined);
    if (path && (imagePath(href) || videoPath(href)) && !external) {
      const preview = galleryFor(element);
      if (preview) {
        setGallery(preview);
        return;
      }
    }
    if (!remote && pullRequest(href)) {
      review({ scope: 'pull-request', url: href });
    } else if (href.startsWith('#')) {
      document.getElementById(href.slice(1))?.scrollIntoView();
    } else {
      attempt(window.gleam.open(path ?? href, cwd));
    }
  }
  async function copy(link: Link) {
    setMenu(undefined);
    try {
      const value = link.path
        ? remote
          ? remotePath(link.path, cwd)
          : await window.gleam.resolvePath(link.path, cwd)
        : link.href;
      await navigator.clipboard.writeText(value);
      setFeedback({ link, message: 'Copied' });
    } catch {
      setFeedback({ link, message: 'Copy failed' });
    }
  }
  function context(event: MouseEvent | KeyboardEvent) {
    const link = linkAt(event);
    if (link) {
      preview.close();
      setFeedback(undefined);
      setMenu(link);
    }
  }
  return {
    collapseImage: () => setGallery((g) => g && { ...g, expanded: false }),
    handlers: {
      onAuxClick(event: MouseEvent) {
        if (remote && (event.target as Element).closest('a[href]')) {
          event.preventDefault();
        }
      },
      onBlur(event: React.FocusEvent) {
        if (event.target.matches('a[href]')) {
          preview.leave();
        }
      },
      onClick(event: MouseEvent) {
        preview.close();
        const link = linkAt(event);
        if (link) {
          if (event.shiftKey) {
            void copy(link);
          } else {
            open(link, event.metaKey || event.ctrlKey);
          }
        }
      },
      onContextMenu: context,
      onFocus(event: React.FocusEvent) {
        if (event.target.matches(':focus-visible')) {
          inspect(event.target, true);
        }
      },
      onKeyDown(event: KeyboardEvent) {
        if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
          context(event);
        }
      },
      onPointerOut(event: React.PointerEvent) {
        if ((event.target as Element).closest('a[href]')) {
          preview.leave();
        }
      },
      onPointerOver(event: React.PointerEvent) {
        if (event.pointerType === 'mouse') {
          inspect(event.target, false);
        }
      },
    },
    imageExpanded: !!gallery?.expanded,
    images:
      gallery &&
      createPortal(
        <ChatImages
          close={() =>
            gallery.expanded
              ? transition(() => setGallery(undefined), 'review')
              : setGallery(undefined)
          }
          cwd={cwd}
          expanded={!!gallery.expanded}
          gallery={gallery}
          key={gallery.token}
          openFile={(path) => attempt(window.gleam.open(path, cwd))}
          setExpanded={(expanded) =>
            transition(() => setGallery({ ...gallery, expanded }), 'review')
          }
        />,
        gallery.message,
      ),
    overlay: menu ? (
      <DropdownMenu anchor={menu.anchor} label="Link actions" onClose={() => setMenu(undefined)}>
        {(!remote ||
          !remoteResource(menu.href) ||
          (menu.path && remote(remotePath(menu.path, cwd)))) && (
          <DropdownMenu.Item onClick={() => open(menu)}>
            {remote ? (
              menu.path ? (
                'Review changes'
              ) : (
                'Open in browser'
              )
            ) : pullRequest(menu.href) ? (
              <>
                <GitPullRequestIcon />
                Open in Codiff
              </>
            ) : (
              <>
                <ArrowSquareOutIcon />
                Open
              </>
            )}
          </DropdownMenu.Item>
        )}
        {!remote && (imagePath(menu.href) || videoPath(menu.href)) && (
          <DropdownMenu.Item onClick={() => open(menu, true)}>
            <ArrowSquareOutIcon />
            Open in default app
          </DropdownMenu.Item>
        )}
        {!remote && pullRequest(menu.href) && (
          <DropdownMenu.Item
            onClick={() => {
              setMenu(undefined);
              attempt(window.gleam.open(menu.href));
            }}
          >
            <ArrowSquareOutIcon />
            Open in browser
          </DropdownMenu.Item>
        )}
        <DropdownMenu.Item onClick={() => void copy(menu)}>
          <CopyIcon />
          {menu.path ? 'Copy path' : 'Copy link'}
          <kbd aria-hidden="true">⇧ Click</kbd>
        </DropdownMenu.Item>
      </DropdownMenu>
    ) : feedback ? (
      <span
        className="nkzw-path-peek linkFeedback"
        role="status"
        style={{
          left: `clamp(52px, ${feedback.link.anchor.left - feedback.link.viewport.left}px, 100% - 52px)`,
          top: Math.max(44, feedback.link.anchor.top - feedback.link.viewport.top),
        }}
      >
        {feedback.message}
      </span>
    ) : (
      preview.popup
    ),
  };
}
