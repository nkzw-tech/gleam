import { Path } from '@nkzw/design/path';
import { FolderOpenIcon } from '@phosphor-icons/react/FolderOpen';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { attempt, useWorkspace } from './state.ts';

type Preview = { anchor: HTMLAnchorElement; path: string };

export function useFilePreview(cwd: string) {
  const [preview, setPreview] = useState<Preview>();
  const timer = useRef<number>(undefined);
  const cancel = () => {
    window.clearTimeout(timer.current);
    timer.current = undefined;
  };
  function close() {
    cancel();
    setPreview(undefined);
  }
  function leave() {
    cancel();
    timer.current = window.setTimeout(close, 180);
  }
  function show(anchor: HTMLAnchorElement, target: string, keyboard: boolean) {
    cancel();
    if (preview?.anchor === anchor) {
      return;
    }
    setPreview(undefined);
    const id = window.setTimeout(
      async () => {
        const path = await window.gleam.resolvePath(target, cwd).catch(() => null);
        if (path && timer.current === id && anchor.isConnected) {
          setPreview({ anchor, path });
        }
      },
      keyboard ? 0 : 300,
    );
    timer.current = id;
  }
  useEffect(() => cancel, [cwd]);
  return {
    close,
    leave,
    popup: preview && (
      <FilePreview {...preview} close={close} keep={cancel} key={preview.path} leave={leave} />
    ),
    show,
  };
}

function FilePreview({
  anchor,
  close,
  keep,
  leave,
  path,
}: Preview & {
  close: () => void;
  keep: () => void;
  leave: () => void;
}) {
  const popup = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = popup.current!;
    el.showPopover({ source: anchor });
    const scroll = anchor.closest('.scroll');
    scroll?.addEventListener('scroll', close);
    return () => scroll?.removeEventListener('scroll', close);
  }, [anchor, close]);
  return (
    <div
      aria-label="File location"
      className="filePreview"
      onBlur={leave}
      onFocus={keep}
      onPointerEnter={keep}
      onPointerLeave={leave}
      onToggle={(event) => {
        if (event.newState === 'closed') {
          close();
        }
      }}
      popover="auto"
      ref={popup}
      role="group"
    >
      <FolderPath close={close} path={path} />
    </div>
  );
}

export function FolderPath({
  close,
  compact = false,
  path,
}: {
  close: () => void;
  compact?: boolean;
  path: string;
}) {
  const [expanded, expand] = useState(false);
  const { home } = useWorkspace();
  const display =
    home && (path.startsWith(home + '/') || path.startsWith(home + '\\'))
      ? '~' + path.slice(home.length)
      : path;
  const offset = path.length - display.length;
  const parts = Array.from(display.matchAll(/[^/\\]+/g));
  return (
    <>
      <FolderOpenIcon aria-hidden size={16} />
      {parts.map(({ 0: name, index }, i) => {
        const last = i === parts.length - 1;
        if (compact && !expanded && parts.length > 4 && i > 0 && !last) {
          return i === 1 ? (
            <span key={index}>
              /
              <button aria-label="Show all folders" onClick={() => expand(true)} type="button">
                …
              </button>
            </span>
          ) : null;
        }
        const end = offset + index + name.length;
        const destination = last ? path : path.slice(0, end + (/^[a-z]:$/i.test(name) ? 1 : 0));
        return (
          <span key={index}>
            {index > 0 && display[index - 1]}
            <button
              aria-label={last ? 'Show in folder' : 'Open folder ' + name}
              onClick={() => {
                close();
                attempt(window.gleam.openFolder(destination));
              }}
              title={destination}
              type="button"
            >
              <Path copyValue={path} focusable={false} inline path={name} />
            </button>
          </span>
        );
      })}
    </>
  );
}
