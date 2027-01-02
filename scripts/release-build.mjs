import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { releaseArchives } from './release-archives.mjs';

const {
  GITHUB_OUTPUT: output,
  GITHUB_REF: ref,
  GITHUB_REPOSITORY: repo,
  GITHUB_SHA: sha,
  PUBLISH: publish,
} = process.env;
const exec = (command, ...args) =>
  execFileSync(command, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }).trim();
assert.equal(repo, 'nkzw-tech/gleam');
assert.equal(exec('git', 'rev-parse', 'HEAD'), sha);
assert(publish === 'true' || publish === 'false');
if (publish === 'true') {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(ref, 'refs/tags/v' + version);
  assert.equal(
    exec('gh', 'repo', 'view', repo, '--json', 'visibility', '--jq', '.visibility'),
    'PUBLIC',
  );
}

const api = (path) => JSON.parse(exec('gh', 'api', `repos/${repo}/actions/${path}`));
const { cli, desktop, run } = releaseArchives(api, repo, sha);
appendFileSync(output, `cli=${cli}\ndesktop=${desktop}\nrun=${run}\n`);
console.log(`Verified https://github.com/${repo}/actions/runs/${run}`);
