import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'vite-plus/test';
import { desktopProjects } from './desktop.ts';

test('Desktop membership resolves local IDs and only falls back to unambiguous exact roots', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'gleam-projects-'));
  t.onTestFinished(() => rmSync(home, { force: true, recursive: true }));
  assert.equal(desktopProjects(home), undefined);
  const db = new DatabaseSync(join(home, '.codex-global-state.sqlite'));
  db.exec('CREATE TABLE settings (scope TEXT, key TEXT, value TEXT)');
  const insert = db.prepare("INSERT INTO settings VALUES ('global', ?, ?)");
  const local = { projectId: 'second', projectKind: 'local' };
  for (const [key, value] of Object.entries({
    'app-server-project-id-by-legacy-project-id-by-host': {
      ['local:' + home]: { first: 'a', second: 'b' },
      remote: { second: 'wrong' },
    },
    'local-projects': {
      first: { rootPaths: ['/shared', '/first'] },
      second: { rootPaths: ['/shared'] },
    },
    'projectless-thread-ids': ['cleared'],
    'thread-project-assignments': {
      cleared: local,
      deleted: { ...local, projectId: 'gone' },
      outside: { ...local, projectKind: 'remote' },
      remote: local,
      saved: local,
    },
    'thread-project-membership-host-ids': { remote: 'remote', saved: 'local' },
  })) {
    insert.run(key, JSON.stringify(value));
  }
  db.close();
  const lookup = desktopProjects(home);
  assert(lookup);
  assert.equal(lookup({ cwd: '/shared', id: 'saved' }), 'b');
  assert.equal(lookup({ cwd: '/first', id: 'saved' }), 'b');
  assert.equal(lookup({ cwd: '/first', id: 'old' }), 'a');
  assert.equal(lookup({ cwd: '/shared', id: 'old' }), undefined);
  assert.equal(lookup({ cwd: '/first/child', id: 'old' }), undefined);
  for (const id of ['remote', 'cleared', 'deleted', 'outside']) {
    assert.equal(lookup({ cwd: '/first', id }), undefined);
  }
});
