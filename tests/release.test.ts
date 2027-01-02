import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { releaseArchives } from '../scripts/release-archives.mjs';

const repository = 'nkzw-tech/gleam';
const run = {
  conclusion: 'success',
  event: 'push',
  head_branch: 'main',
  head_repository: { full_name: repository },
  head_sha: 'abc',
  id: 9,
};
const cli = { expired: false, id: 3, name: 'cli-build' };
const desktop = { expired: false, id: 4, name: 'desktop-build' };
function resolve(runs = [run], artifacts = [cli, desktop]) {
  return releaseArchives(
    (path: string) => {
      if (path.startsWith('workflows/push.yml/runs?')) {
        return { workflow_runs: runs };
      }
      assert.equal(path, 'runs/9/artifacts');
      return { artifacts };
    },
    repository,
    'abc',
  );
}

test('promotes the tested archives by ID from the matching main push', () => {
  assert.deepEqual(resolve([{ ...run, head_sha: 'def', id: 10 }, run], [desktop, cli]), {
    cli: 3,
    desktop: 4,
    run: 9,
  });
});

test.each([
  { event: 'pull_request' },
  { head_branch: 'feature' },
  { head_sha: 'def' },
  { head_repository: { full_name: 'fork/gleam' } },
  { conclusion: 'failure' },
])('rejects a mismatched build %j', (fields) => {
  assert.throws(() => resolve([{ ...run, ...fields }]), /Wait for push CI/);
});

test('fails closed when archives are missing, ambiguous or expired', () => {
  assert.throws(() => resolve([], []), /Wait for push CI/);
  assert.throws(() => resolve([run], [cli]), /desktop archive/);
  assert.throws(() => resolve([run], [cli, desktop, { ...cli, id: 5 }]), /cli archive/);
  assert.throws(() => resolve([run], [cli, { ...desktop, expired: true }]), /desktop archive/);
});
