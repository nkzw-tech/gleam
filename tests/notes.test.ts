import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'vite-plus/test';
import { vi } from 'vite-plus/test';
import { workspaceNote } from '../agent/workspaceFiles.ts';
import { captureDraft, onCapture, showCapture } from '../notes/capture.ts';
import { createNote, readNote, saveNote } from '../notes/files.ts';
import { saveDraft, discardDraft } from '../notes/state.ts';
import { getPinnedNotes, readNotes, saveNotes, registerSave, flushNotes } from '../notes/state.ts';
import type { WorkspaceNote } from '../notes/types.ts';

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'gleam-notes-'));
  t.onTestFinished(() => rm(dir, { force: true, recursive: true }));
  return await createNote(join(dir, 'Example.md'), 'First draft\n');
}
test('note saves serialize, atomically replace and return the current version on conflict', async (t) => {
  const { id, version } = await fixture(t);
  const [first, second] = await Promise.all([
    saveNote(id, version, 'New\n'),
    saveNote(id, version, 'Stale\n'),
  ]);
  assert.equal(first.status, 'saved');
  assert.equal(second.status, 'conflict');
  assert.deepEqual(first.document, second.document);
  assert.equal((await readNote(id)).content, 'New\n');
  await writeFile(id, 'External\n');
  const conflict = await saveNote(id, first.document.version, 'Local\n');
  assert.equal(conflict.status, 'conflict');
  assert.equal(conflict.document.content, 'External\n');
  assert.equal(await readFile(id, 'utf8'), 'External\n');
  assert.deepEqual(await readdir(join(id, '..')), ['Example.md']);
});
test('creating a note cannot replace a file and a swapped symlink cannot grant access', async (t) => {
  const { id, version } = await fixture(t);
  await assert.rejects(createNote(id));
  await assert.rejects(createNote(join(id, '..', '.hidden.md')));
  await assert.rejects(createNote(join(id, '..', 'Todo.js')));
  await assert.rejects(saveNote(id, version, 'a'.repeat(2 * 1024 * 1024 + 1)));
  await unlink(id);
  const dest = id + '.txt';
  await writeFile(dest, 'First draft\n');
  await symlink(dest, id);
  await assert.rejects(readNote(id));
  await assert.rejects(saveNote(id, version, 'Overwrite\n'));
  assert.equal(await readFile(dest, 'utf8'), 'First draft\n');
});

test('saved notes restore both groups in drag order and only share pins with their thread', () => {
  const prior = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const values = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => values.set(key, value),
    },
  });
  try {
    const tabs = ['Plan.md', 'Draft.md', 'Overview.md', 'Fixtures.md'];
    const state = { active: tabs[2], pinned: [tabs[1], tabs[0]], source: true, tabs };
    saveNotes('project', state);
    assert.deepEqual(readNotes('project'), state);
    assert.deepEqual(getPinnedNotes('project'), ['Plan.md', 'Draft.md']);
    assert.deepEqual(getPinnedNotes('other'), []);

    const closed = { ...state, tabs: tabs.slice(1) };
    saveNotes('project', closed);
    assert.deepEqual(readNotes('project'), closed);
    assert.deepEqual(getPinnedNotes('project'), ['Draft.md']);

    saveNotes('project', { ...state, active: '', tabs: [] });
    assert.deepEqual(readNotes('project').tabs, []);
    assert.deepEqual(getPinnedNotes('project'), []);
    saveNotes('project', { ...readNotes('project'), active: tabs[0], tabs: [tabs[0]] });
    assert.deepEqual(getPinnedNotes('project'), ['Plan.md']);
  } finally {
    if (prior) {
      Object.defineProperty(globalThis, 'localStorage', prior);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
  }
});
test('a conflicting note blocks closing until it is resolved', async () => {
  let resolved = false;
  const remove = registerSave(async () => resolved);
  try {
    assert.equal(await flushNotes(), false);
    resolved = true;
    assert.equal(await flushNotes(), true);
  } finally {
    remove();
  }
});

test('remote quick capture only reads, saves, and notifies on the owning workspace', async (t) => {
  const note = await fixture(t);
  const id = note.id;
  const workspace = '31def0b2-3dff-486b-852d-86ab18d86832';
  const thread = 'ws:' + workspace + ':chat';
  const values = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => values.delete(key),
    setItem: (key: string, value: string) => values.set(key, value),
  });
  vi.stubGlobal('window', {
    gleam: {
      notes: () => assert.fail('Unexpected local note access'),
      workspaceNote: (owner: string, request: WorkspaceNote) => {
        assert.equal(owner, thread);
        return workspaceNote(join(id, '..'), request);
      },
    },
  });
  t.onTestFinished(() => {
    vi.unstubAllGlobals();
  });
  saveNotes(thread, { active: id, pinned: [id], source: true, tabs: [id] });
  saveDraft(note);
  saveDraft(note, workspace);
  await assert.rejects(captureDraft(thread, 'more', 'append'), /unsaved edits/);
  discardDraft(id, workspace);
  const saved = await captureDraft(thread, 'more', 'append');
  assert.match(saved.content, /more/);
  assert.deepEqual(await readNote(id), saved);
  let notified = false;
  const off = onCapture((next, owner) => {
    assert.equal(next.id, id);
    assert.equal(owner, workspace);
    notified = true;
  });
  t.onTestFinished(off);
  showCapture(thread, saved);
  assert(notified);
});
