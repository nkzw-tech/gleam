import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { ChangedFile } from '@nkzw/codiff-core';
import { pullRequest } from './github.ts';
import type { ReviewContent } from './types.ts';

type File = { filename: string; patch?: string; previous_filename?: string; status: string };

export function changedFile({
  filename: path,
  patch,
  previous_filename: oldPath,
  status,
}: File): ChangedFile {
  const added = status === 'added',
    deleted = status === 'removed';
  const before = 'a/' + (oldPath ?? path),
    after = 'b/' + path;
  const diff = patch
    ? [
        'diff --git ' + before + ' ' + after,
        '--- ' + (added ? '/dev/null' : before),
        '+++ ' + (deleted ? '/dev/null' : after),
        patch,
      ].join('\n') + '\n'
    : '';
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([path, oldPath, status, patch]))
    .digest('hex');
  return {
    fingerprint,
    oldPath,
    path,
    sections: [
      {
        binary: false,
        id: fingerprint,
        kind: 'pull-request',
        loadState: patch ? 'ready' : 'deferred',
        patch: diff,
        summary: patch
          ? undefined
          : { canLoad: false, reason: 'GitHub did not provide a text diff for this file.' },
      },
    ],
    status: added ? 'added' : deleted ? 'deleted' : status === 'renamed' ? 'renamed' : 'modified',
  };
}

export async function loadPullRequest(url: string): Promise<ReviewContent> {
  const pr = pullRequest(url);
  if (!pr) {
    throw Error('Invalid GitHub pull request.');
  }
  const project = pr.owner + '/' + pr.repo;
  const { stdout } = await promisify(execFile)(
    'gh',
    [
      'api',
      '--hostname',
      'github.com',
      '--paginate',
      '--slurp',
      `repos/${project}/pulls/${pr.number}/files?per_page=100`,
    ],
    {
      cwd: homedir(),
      env: { ...process.env, GH_PROMPT_DISABLED: '1' },
      maxBuffer: 24 * 1024 * 1024,
      timeout: 30_000,
      windowsHide: true,
    },
  ).catch((error: NodeJS.ErrnoException) => {
    throw Error(
      error.code === 'ENOENT'
        ? 'Install GitHub CLI to review pull requests here.'
        : 'Could not load this pull request. Check GitHub CLI access or open it in your browser.',
    );
  });
  const files: Array<File> = JSON.parse(stdout).flat();
  if (files.length >= 3000) {
    throw Error('GitHub limits this preview to 3,000 files. Open the full review in your browser.');
  }
  return {
    branch: project + '#' + pr.number,
    files: files.map(changedFile),
    root: project,
    source: { ...pr, host: 'github.com', provider: 'github', type: 'pull-request' },
  };
}
