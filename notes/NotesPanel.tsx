import { Button, DropdownMenu } from '@nkzw/design';
import { Path } from '@nkzw/design/path';
import {
  EditorFeedback,
  EditorNotice,
  FileStrip,
  groupFileTabs,
  PersistentMarkdownEditor,
  errorMessage,
  matchesStorage,
  type PersistentMarkdownEditorHandle,
  type MarkdownPersistenceAdapter,
} from '@nkzw/idee-editor';
import { AtIcon } from '@phosphor-icons/react/At';
import { CodeIcon } from '@phosphor-icons/react/Code';
import { FilesIcon } from '@phosphor-icons/react/Files';
import { FolderOpenIcon } from '@phosphor-icons/react/FolderOpen';
import { NotePencilIcon } from '@phosphor-icons/react/NotePencil';
import { TextTIcon } from '@phosphor-icons/react/TextT';
import { useMemo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { machineId } from '../agent/machines.ts';
import { fileTarget, remotePath, remoteResource } from '../src/localLinks.ts';
import { ResizableSidebar } from '../src/ResizableSidebar.tsx';
import { onCapture } from './capture.ts';
import { discardDraft, getDraft, readNotes, registerSave, saveDraft, saveNotes } from './state.ts';
import type { NoteAttachment, NoteDocument } from './types.ts';
import { WorkspacePicker, type PickerRequest } from './WorkspacePicker.tsx';
import './notes.css';

type Editor = PersistentMarkdownEditorHandle<NoteDocument>;
type Props = {
  onAttach: (attachment: NoteAttachment) => void;
  onClose: () => void;
  showExtensions?: boolean;
  threadId: string;
};
export type { NoteAttachment } from './types.ts';
const adapter: MarkdownPersistenceAdapter<NoteDocument> = {
  save: ({ content, document: { id, version } }) =>
    window.gleam.notes('save', { content, id, version }),
};
const basename = (path: string) => path.split(/[\\/]/).at(-1)!;
const message = (e: unknown) =>
  errorMessage(e instanceof Error ? e.message : 'Could not access the note.');

export function NotesPanel(props: Props) {
  return <ThreadNotes key={props.threadId} {...props} />;
}

function ThreadNotes({ onAttach, onClose, showExtensions, threadId }: Props) {
  const remote = !!machineId(threadId);
  const [picker, showPicker] = useState<PickerRequest>();
  function select(method: 'pick' | 'create', content?: string) {
    if (!remote) {
      return method === 'pick'
        ? window.gleam.notes('pick')
        : window.gleam.notes('create', { content: content ?? '' });
    }
    // An Apollo action awaits the result. Show the picker outside that transition.
    return new Promise<string | null>((resolve) =>
      queueMicrotask(() =>
        showPicker({
          content,
          done: (path) => {
            showPicker(undefined);
            resolve(path);
          },
          method,
        }),
      ),
    );
  }
  const [state, setState] = useState(() => readNotes(threadId));
  const { active, pinned, source } = state;
  const { pinnedCount, tabs } = groupFileTabs(state.tabs, pinned);
  const [failure, fail] = useState('');
  const editor = useRef<Editor>(null);
  const pending = useRef(0);
  useLayoutEffect(() => registerSave(async () => (await editor.current?.flush()) ?? true), []);
  useEffect(
    () => () => {
      pending.current++;
    },
    [],
  );
  function update(next: Partial<typeof state>) {
    const nextState = { ...state, ...next };
    setState(nextState);
    try {
      saveNotes(threadId, nextState);
    } catch {
      fail('Could not save this thread’s tabs.');
    }
  }
  async function navigate(id: string, paths = tabs) {
    const generation = ++pending.current;
    if (
      id === active ||
      (editor.current && !(await editor.current.flush())) ||
      generation !== pending.current
    ) {
      return;
    }
    update({ active: id, tabs: paths });
  }
  async function pick(method: 'pick' | 'create') {
    try {
      const chosen = await select(method);
      const paths = typeof chosen === 'string' ? [chosen] : chosen;
      if (paths?.length) {
        fail('');
        const files = [...new Set([...tabs, ...paths])];
        if (active === paths[0]) {
          update({ tabs: files });
        } else {
          await navigate(paths[0], files);
        }
      }
    } catch (error) {
      fail(message(error));
    }
  }
  async function close(id: string) {
    const generation = ++pending.current;
    if (id === active && editor.current && !(await editor.current.flush())) {
      return;
    }
    if (generation !== pending.current) {
      return;
    }
    const open = tabs.filter((key) => key !== id);
    update({
      active: id === active ? (open[tabs.indexOf(id)] ?? open.at(-1) ?? '') : active,
      tabs: open,
    });
    if (!open.length) {
      onClose();
    }
  }
  function togglePin(id: string) {
    const next = pinned.includes(id) ? pinned.filter((path) => path !== id) : [...pinned, id];
    update({ pinned: next });
  }
  const nav = {
    active,
    close: (id: string) => void close(id),
    open: (id: string) => void navigate(id),
    pinLabels: { pin: 'Pin to thread', unpin: 'Unpin from thread' },
    pinnedCount,
    reorder: (next: Array<string>) => update({ tabs: next }),
    tabs,
    togglePin,
  };
  const files = (
    <DropdownMenu
      action={async (action) => {
        if (action === 'open') {
          try {
            await window.gleam.notes('open', { id: active });
          } catch (error) {
            fail(message(error));
          }
        } else {
          await pick(action);
        }
      }}
      align="start"
      items={
        [
          { icon: <FolderOpenIcon />, label: 'Open file…', value: 'pick' },
          { icon: <NotePencilIcon />, label: 'New note…', value: 'create' },
          ...(remote
            ? []
            : [{ label: 'Open in default editor', separatorBefore: true, value: 'open' } as const]),
        ] as const
      }
      label="Notes"
      side="top"
      trigger={
        <Button
          aria-label="Open Markdown file"
          icon={<FilesIcon />}
          iconOnly
          title="Open Markdown file"
          variant="quiet"
        />
      }
    />
  );
  return (
    <ResizableSidebar panel="notes">
      <header className="padHead">
        <FileStrip
          formatLabel={(p) =>
            showExtensions ? basename(p) : basename(p).replace(/\.(md|markdown)$/i, '')
          }
          nav={nav}
        />
      </header>
      <EditorFeedback>
        {picker && <WorkspacePicker request={picker} threadId={threadId} />}
        {failure && (
          <EditorNotice onDismiss={() => fail('')} title="Notes">
            {failure}
          </EditorNotice>
        )}
        {active ? (
          <Note
            copyNote={async (content) => !!(await select('create', content))}
            editor={editor}
            files={files}
            id={active}
            key={active}
            onAttach={onAttach}
            onError={fail}
            onMode={() => update({ source: !source })}
            source={source}
            threadId={threadId}
          />
        ) : (
          <div className="emptyNotes">
            <Button action={() => pick('pick')} icon={<FolderOpenIcon />}>
              Open Markdown file
            </Button>
            <Button action={() => pick('create')} icon={<NotePencilIcon />} variant="quiet">
              New note
            </Button>
          </div>
        )}
      </EditorFeedback>
    </ResizableSidebar>
  );
}

function Note({
  copyNote,
  editor,
  files,
  id,
  onAttach,
  onError,
  onMode,
  source,
  threadId,
}: {
  copyNote: (content: string) => Promise<boolean>;
  editor: React.RefObject<Editor | null>;
  files: React.ReactNode;
  id: string;
  onAttach: Props['onAttach'];
  onError: (text: string) => void;
  onMode: () => void;
  source: boolean;
  threadId: string;
}) {
  const workspace = machineId(threadId) ?? '';
  const storage = useMemo<MarkdownPersistenceAdapter<NoteDocument>>(
    () =>
      workspace
        ? {
            save: ({ content, document: { id, version } }) =>
              window.gleam.workspaceNote(threadId, { action: 'save', content, id, version }),
          }
        : adapter,
    [workspace, threadId],
  );
  const [initial, loaded] = useState<NoteDocument | null>(null);
  const [draft, offer] = useState(() => getDraft(id, workspace));
  const [selection, select] = useState('');
  const [error, failed] = useState('');
  const [retry, refresh] = useState(0);
  const paper = useRef<HTMLDivElement>(null);
  const version = useRef('');
  useEffect(() => {
    let alive = true;
    let reading = false;
    async function read() {
      if (reading || document.hidden) {
        return;
      }
      const previous = version.current;
      reading = true;
      try {
        const next = workspace
          ? await window.gleam.workspaceNote(threadId, { action: 'read', id, version: previous })
          : await window.gleam.notes('read', {
              id,
              version: previous,
            });
        if (!alive || previous !== version.current) {
          return;
        }
        failed('');
        if (!next) {
          return;
        }
        if (editor.current) {
          editor.current.applyExternalChange(next);
        } else {
          version.current = next.version;
          const recovery = getDraft(id, workspace);
          if (recovery && matchesStorage(recovery.content, next.content)) {
            discardDraft(id, workspace);
            offer(null);
          }
          loaded(next);
        }
      } catch (error_) {
        if (alive) {
          failed(message(error_));
        }
      } finally {
        reading = false;
      }
    }
    function selectionChange() {
      const range = window.getSelection();
      select(
        range &&
          paper.current?.contains(range.anchorNode) &&
          paper.current?.contains(range.focusNode)
          ? range.toString().trim()
          : '',
      );
    }
    function save(event: KeyboardEvent) {
      if (
        (event.metaKey || event.ctrlKey) &&
        event.key.toLowerCase() === 's' &&
        paper.current?.contains(document.activeElement)
      ) {
        event.preventDefault();
        void editor.current?.flush({ ensureNewline: true });
      }
    }
    const unsubscribe = onCapture((next, owner) => {
      if (workspace === owner && next.id === id && editor.current) {
        editor.current.applyExternalChange(next);
      }
    });
    void read();
    const timer = window.setInterval(read, 2000);
    window.addEventListener('focus', read);
    document.addEventListener('visibilitychange', read);
    document.addEventListener('selectionchange', selectionChange);
    document.addEventListener('keydown', save);
    return () => {
      alive = false;
      unsubscribe();
      window.clearInterval(timer);
      window.removeEventListener('focus', read);
      document.removeEventListener('visibilitychange', read);
      document.removeEventListener('selectionchange', selectionChange);
      document.removeEventListener('keydown', save);
    };
  }, [id, editor, retry, source, workspace, threadId]);
  const modeLabel = source ? 'Document' : 'Markdown source';
  return (
    <>
      <div className="notePaper" data-path={id} ref={paper}>
        {error && (
          <EditorNotice
            actions={<Button onClick={() => refresh(retry + 1)}>Retry</Button>}
            title="Couldn’t read this note"
          >
            {error}
          </EditorNotice>
        )}
        {draft && (
          <EditorNotice
            actions={
              <>
                <Button
                  onClick={() => {
                    discardDraft(id, workspace);
                    offer(null);
                  }}
                  variant="quiet"
                >
                  Discard
                </Button>
                <Button
                  action={async () => {
                    try {
                      if (!(await copyNote(draft.content))) {
                        return;
                      }
                      discardDraft(id, workspace);
                      offer(null);
                    } catch (error_) {
                      onError(message(error_));
                    }
                  }}
                >
                  Save a copy
                </Button>
                {initial && (
                  <Button
                    onClick={() => {
                      editor.current?.setMarkdown(draft.content);
                      offer(null);
                    }}
                  >
                    Restore
                  </Button>
                )}
              </>
            }
            title="Recover unsaved edits?"
          >
            <pre>{draft.content}</pre>
          </EditorNotice>
        )}
        {initial && (
          <PersistentMarkdownEditor
            adapter={storage}
            document={initial}
            mode={source ? 'Markdown' : 'Document'}
            onDocumentChange={(next) => {
              version.current = next.version;
              const recovery = getDraft(id, workspace);
              if (recovery && matchesStorage(recovery.content, next.content)) {
                discardDraft(id, workspace);
              }
            }}
            onLocalChange={(content) => {
              try {
                saveDraft({ content, id, version: version.current }, workspace);
              } catch {
                onError('Could not store a recovery copy.');
              }
            }}
            onStatusChange={(status) => {
              if (
                status === 'saved' &&
                !draft &&
                editor.current &&
                !editor.current.hasUnsavedChanges()
              ) {
                // Includes explicitly accepting the disk version in the conflict dialog.
                discardDraft(id, workspace);
              }
            }}
            readOnly={!!draft}
            ref={editor}
            resolveLink={async (href) => {
              try {
                const directory = id.slice(
                  0,
                  Math.max(id.lastIndexOf('/'), id.lastIndexOf('\\')) + 1,
                );
                const target = href.startsWith('file:')
                  ? href
                  : decodeURIComponent(href.split('#')[0]);
                if (workspace && remoteResource(href)) {
                  const path = fileTarget(href);
                  await navigator.clipboard.writeText(path ? remotePath(path, directory) : href);
                  return null;
                }
                if (target) {
                  await window.gleam.open(target, directory);
                }
              } catch (error_) {
                onError(message(error_));
              }
              // Local links use the operating system's associated app.
              return null;
            }}
            saveCopy={async (content) => {
              if (!(await copyNote(content))) {
                throw new Error('Copy canceled.');
              }
            }}
          />
        )}
      </div>
      <footer className="padFoot">
        {files}
        <Button
          aria-label={modeLabel}
          icon={source ? <TextTIcon /> : <CodeIcon />}
          iconOnly
          onClick={() => {
            select('');
            onMode();
          }}
          title={modeLabel}
          variant="quiet"
        />
        <NotePath id={id} onError={onError} remote={!!workspace} />
        <Button
          disabled={!initial}
          icon={<AtIcon />}
          onClick={() => {
            const text = selection || editor.current?.getMarkdown();
            if (text != null) {
              onAttach({ path: id, scope: selection ? 'selection' : 'file', text });
            }
          }}
          onMouseDown={(e) => e.preventDefault()}
          variant="quiet"
        >
          {selection ? 'Use selection' : 'Use in chat'}
        </Button>
      </footer>
    </>
  );
}

function NotePath({
  id,
  onError,
  remote,
}: {
  id: string;
  onError: (text: string) => void;
  remote: boolean;
}) {
  const [copied, mark] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => mark(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  const pieces = id.split(/[\\/]/);
  const folder = pieces.slice(0, -1).join(id.includes('\\') ? '\\' : '/');
  async function copy() {
    try {
      await navigator.clipboard.writeText(id);
      mark(true);
    } catch {
      onError('Could not copy the path.');
    }
  }
  return (
    <div
      className="notePath"
      onContextMenu={(e) => {
        e.preventDefault();
        void copy();
      }}
      onCopy={(e) => {
        e.preventDefault();
        e.clipboardData.setData('text/plain', id);
      }}
    >
      <button
        aria-label={(remote ? 'Copy ' : 'Open ') + folder}
        className="noteFolder"
        onClick={async () => {
          try {
            if (remote) {
              await navigator.clipboard.writeText(folder);
              mark(true);
            } else {
              await window.gleam.notes('folder', { id });
            }
          } catch (error) {
            onError(message(error));
          }
        }}
        title={(remote ? 'Copy ' : 'Open ') + folder}
        type="button"
      >
        {pieces.at(-2) || '/'}
      </button>
      <span>/</span>
      <button
        aria-label={'Copy ' + id}
        className="noteFile"
        onClick={copy}
        title={'Copy ' + id}
        type="button"
      >
        <Path copyValue={id} focusable={false} path={basename(id)} />
      </button>
      {copied && (
        <span className="nkzw-path-peek" role="status">
          Copied
        </span>
      )}
    </div>
  );
}
