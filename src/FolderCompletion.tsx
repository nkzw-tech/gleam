import type { MarkdownEditorHandle } from '@nkzw/design-editor';
import { FolderSimpleIcon } from '@phosphor-icons/react/FolderSimple';
import { useEffect, useRef, useState, type RefObject, type KeyboardEvent } from 'react';

type Match = {
  cursor: NonNullable<ReturnType<MarkdownEditorHandle['getCaret']>>;
  height: number;
  left: number;
  paths: Array<string>;
  prefix: string;
  top: number;
};
import './folderCompletion.css';

const lookup = (prefix: string) => window.gleam.folders(prefix);
export function useFolderCompletion(
  editor: RefObject<MarkdownEditorHandle | null>,
  folders = lookup,
) {
  const host = useRef<HTMLDivElement>(null);
  const [match, set] = useState<Match>();
  const [index, pick] = useState<number>();
  const request = useRef(0);
  function close() {
    request.current++;
    set(undefined);
    pick(undefined);
  }
  useEffect(() => {
    const el = host.current!;
    let live = true;
    function sync() {
      const cursor = editor.current?.getCaret();
      const prefix = cursor?.before.match(/(?:^|\s)(~[^~\s]*)$/)?.[1];
      const id = ++request.current;
      if (!cursor || !prefix) {
        close();
        return;
      }
      void folders(prefix).then(
        (paths) => {
          if (!live || id !== request.current) {
            return;
          }
          if (!paths.length) {
            close();
            return;
          }
          const rect = cursor.bounds(),
            box = el.getBoundingClientRect();
          pick(undefined);
          set({
            cursor,
            height: rect.height,
            left: rect.left - box.left,
            paths,
            prefix,
            top: rect.top - box.top,
          });
        },
        () => {
          if (live && id === request.current) {
            close();
          }
        },
      );
    }
    document.addEventListener('selectionchange', sync);
    el.addEventListener('focusout', close);
    el.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      live = false;
      document.removeEventListener('selectionchange', sync);
      el.removeEventListener('focusout', close);
      el.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [editor, folders]);
  function accept(i: number) {
    if (!match) {
      return;
    }
    close();
    match.cursor.replace(match.prefix, match.paths[i]);
  }
  function handle(event: KeyboardEvent) {
    if (
      !match ||
      event.nativeEvent.isComposing ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey ||
      event.shiftKey
    ) {
      return false;
    }
    if (event.key === 'Tab' || (event.key === 'Enter' && index != null)) {
      accept(index ?? 0);
    } else if (event.key === 'Escape') {
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const count = match.paths.length;
      pick(
        index == null
          ? event.key === 'ArrowDown'
            ? 0
            : count - 1
          : (index + count + (event.key === 'ArrowDown' ? 1 : -1)) % count,
      );
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  const path = match?.paths[index ?? 0];
  return {
    completion: match && path && (
      <>
        {match.cursor.atBlockEnd && (
          <div
            aria-live="polite"
            className="folderHint"
            style={{ left: match.left, lineHeight: match.height + 'px', top: match.top }}
          >
            {path.toLowerCase().startsWith(match.prefix.toLowerCase())
              ? path.slice(match.prefix.length)
              : ' → ' + path}{' '}
            <kbd>Tab</kbd> {index == null && <kbd>↓</kbd>}
          </div>
        )}
        {(!match.cursor.atBlockEnd || index != null) && (
          <div
            aria-label="Folders"
            className="folderOptions"
            onMouseDown={(e) => e.preventDefault()}
            role="listbox"
          >
            {(index == null ? [path] : match.paths).map((p, i) => (
              <button
                aria-selected={i === index}
                className="flat"
                key={p}
                onClick={() => accept(i)}
                role="option"
                tabIndex={-1}
                title={p}
                type="button"
              >
                <FolderSimpleIcon />
                <span>{p}</span>
                {(index == null || index === i) && <kbd>Tab</kbd>}
                {index == null && <kbd>↓</kbd>}
              </button>
            ))}
          </div>
        )}
      </>
    ),
    handle,
    host,
  };
}
