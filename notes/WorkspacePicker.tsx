import { Button, Dialog, TextField } from '@nkzw/design';
import { FileTextIcon } from '@phosphor-icons/react/FileText';
import { FolderOpenIcon } from '@phosphor-icons/react/FolderOpen';
import { useEffect, useState } from 'react';
import type { NoteDirectory } from './types.ts';

export type PickerRequest = {
  content?: string;
  done: (path: string | null) => void;
  method: 'pick' | 'create';
};
export function WorkspacePicker({
  request,
  threadId,
}: {
  request: PickerRequest;
  threadId: string;
}) {
  const [folders, setFolders] = useState(['.']);
  const [listing, show] = useState<NoteDirectory>();
  const [name, change] = useState('');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  const create = request.method === 'create';
  const current = folders.at(-1)!;
  function visit(next: Array<string>) {
    if (current !== next.at(-1)) {
      fail('');
      show(undefined);
    }
    setFolders(next);
  }
  useEffect(() => {
    let alive = true;

    void window.gleam.workspaceNote(threadId, { action: 'list', id: current }).then(
      (value) => {
        if (alive) {
          show(value);
        }
      },
      (error_) => {
        if (alive) {
          fail(String(error_.message));
        }
      },
    );
    return () => {
      alive = false;
    };
  }, [threadId, current]);
  async function save() {
    if (busy || !listing || !name.trim()) {
      return;
    }
    setBusy(true);
    try {
      const file = name.trim().replace(/(?:\.(?:md|markdown))?$/i, (match) => match || '.md');
      request.done(
        await window.gleam.workspaceNote(threadId, {
          action: 'create',
          content: request.content,
          id: listing.path + '/' + file,
        }),
      );
    } catch (error_) {
      fail(error_ instanceof Error ? error_.message : 'Could not create this file.');
      setBusy(false);
    }
  }
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !busy) {
          request.done(null);
        }
      }}
      open
      title={create ? 'New note' : 'Open Markdown file'}
    >
      <div style={{ display: 'grid', gap: 12, minWidth: 0 }}>
        <div style={{ display: 'flex', gap: 8 }}>
          <Button disabled={busy} onClick={() => visit(['.'])}>
            Workspace
          </Button>
          <Button disabled={busy} onClick={() => visit(['~/Notes'])}>
            ~/Notes
          </Button>
          {folders.length > 1 && (
            <Button disabled={busy} onClick={() => visit(folders.slice(0, -1))}>
              Back
            </Button>
          )}
        </div>
        <div
          dir="rtl"
          style={{
            overflow: 'hidden',
            textAlign: 'left',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          <bdi>{listing?.path ?? current}</bdi>
        </div>
        <div key={current} style={{ height: 'min(32vh,320px)', overflow: 'auto' }}>
          {listing?.entries.map(({ folder, name: entry }) => (
            <div key={entry}>
              <Button
                disabled={busy}
                icon={folder ? <FolderOpenIcon /> : <FileTextIcon />}
                onClick={() => {
                  const path = listing.path + '/' + entry;
                  if (folder) {
                    visit([...folders, path]);
                  } else if (create) {
                    change(entry);
                  } else {
                    request.done(path);
                  }
                }}
                variant="quiet"
              >
                {entry}
              </Button>
            </div>
          ))}
          {listing && !listing.entries.length && 'No Markdown files here.'}
          {error && <div role="alert">{error}</div>}
        </div>
        {create && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
            style={{ display: 'flex', gap: 8 }}
          >
            <TextField
              aria-label="File name"
              autoFocus
              onChange={(e) => change(e.target.value)}
              placeholder="Note.md"
              value={name}
            />
            <Button disabled={busy || !listing || !name.trim() || name.includes('/')} type="submit">
              Create
            </Button>
          </form>
        )}
      </div>
    </Dialog>
  );
}
