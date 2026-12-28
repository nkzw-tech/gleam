import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { pullRequest } from '../review/github.ts';
import { changedFile } from '../review/pull.ts';

test('only opens GitHub pull requests and their file views in Codiff', () => {
  const url = 'https://github.com/org/repo/pull/42';
  assert.deepEqual(pullRequest(url + '/files?diff=split#diff-1'), {
    number: 42,
    owner: 'org',
    repo: 'repo',
    url,
  });
  for (const href of [
    url + '/commits',
    url.replace('/pull/', '/issues/'),
    url.replace('github.com', 'github.com.example.org'),
    url.replace('repo', '..'),
    url.replace('42', 'abc'),
  ]) {
    assert.equal(pullRequest(href), undefined);
  }
});
test('builds Codiff file patches from GitHub hunks, including renamed files and missing patches', () => {
  const patch = '@@ -1 +1 @@\n-before\n+after';
  const file = changedFile({
    filename: 'new name.ts',
    patch,
    previous_filename: 'old.ts',
    status: 'renamed',
  });
  assert.equal(file.oldPath, 'old.ts');
  assert.ok(file.sections[0].patch.endsWith('--- a/old.ts\n+++ b/new name.ts\n' + patch + '\n'));
  assert.match(
    changedFile({ filename: 'file.md', patch, status: 'added' }).sections[0].patch,
    /--- \/dev\/null/,
  );
  assert.equal(
    changedFile({ filename: 'asset.png', status: 'modified' }).sections[0].summary?.canLoad,
    false,
  );
});
