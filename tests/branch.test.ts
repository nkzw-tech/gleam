import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { createDirectory, nextBranchTitle } from '../agent/workspace.ts';

test('branch names share a sequence within a project, including branches of branches', () => {
  const directory = createDirectory();
  const row = { active: false, projectID: 'a' };
  directory.replace(
    [],
    [
      { ...row, id: 'original', title: 'Design' },
      { ...row, id: 'first', title: 'Design 1' },
      { ...row, id: 'other', projectID: 'b', title: 'Design 2' },
    ],
    [],
  );
  assert.equal(directory.branchTitle('original', 'old title'), 'Design 2');
  assert.equal(directory.branchTitle('first', 'Design 1'), 'Design 2');
});

test('preserve numbers in original names and leave room for the suffix', () => {
  assert.equal(nextBranchTitle('iOS 27', []), 'iOS 27 1');
  assert.equal(nextBranchTitle('A'.repeat(237) + '🚀', []), 'A'.repeat(237) + ' 1');
  assert.equal(nextBranchTitle('iOS 27 1', ['iOS 27']), 'iOS 27 2');
  assert.equal(nextBranchTitle('A'.repeat(240), []), 'A'.repeat(238) + ' 1');
});
