import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { originKey, compareOrigins } from '../agent/projectOrigins.ts';

test('project identity ignores protocol and credentials but distinguishes forks and Git hosts', () => {
  const origin = originKey('git@example.org:owner/repo.git');
  assert.match(origin ?? '', /^[0-9a-f]{64}$/);
  assert.equal(originKey('https://person:example@example.org/owner/repo/?ref=main'), origin);
  assert.equal(originKey('ssh://git@example.org/owner/repo'), origin);
  assert.equal(originKey('ssh://git@example.org:22/owner/repo'), origin);
  assert.notEqual(originKey('ssh://git@example.org:2222/owner/repo'), origin);
  assert.notEqual(originKey('https://example.org/fork/repo.git'), origin);
  assert.notEqual(originKey('https://mirror.example.org/owner/repo'), origin);
  assert.equal(originKey('/repo/local/path'), undefined);
  assert.equal(originKey('file:///repo/local/path'), undefined);
});

test('checkouts with different origins never get suggested even by name', () => {
  const matches = compareOrigins(
    [
      ['personal', ['a']],
      ['work', ['b', 'c']],
      ['no-git', []],
    ],
    [
      ['mini', ['c']],
      ['unknown', []],
    ],
  );
  assert.deepEqual(matches.mini, { matches: ['work'], unknown: ['no-git'] });
  assert.deepEqual(matches.unknown, { matches: [], unknown: ['personal', 'work', 'no-git'] });
});
