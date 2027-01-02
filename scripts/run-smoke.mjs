import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { run } from 'node:test';
import { spec } from 'node:test/reporters';
// Electron installs its binary on first import. Finish that before workers
// launch so a cold checkout never unpacks over a running app.
import 'electron';

// Each file owns its Electron profile and any loopback ports. Start the
// longest journeys first and cap concurrency for small macOS runners.
const agents = ['sidebar-smoke', 'codex-loopback', 'agents-smoke'];
const chat = ['smoke', 'media-smoke'];
const desktop = [
  'review-smoke',
  'service-smoke',
  'workspace-ui-smoke',
  'mentions-smoke',
  'search-connection',
  'workspace-smoke',
];
// Keep the two-client daemon test apart from the busiest UI journey in CI.
const group = process.argv[2];
if (group && group !== 'agents' && group !== 'desktop') {
  throw new Error('Expected agents or desktop.');
}
const suites =
  group === 'agents'
    ? agents
    : group === 'desktop'
      ? [...chat, ...desktop]
      : [...chat, ...agents, ...desktop];
const files = suites.map((suite) => join(import.meta.dirname, suite + '.mjs'));
const localJobs = Math.min(5, Math.ceil(availableParallelism() / 2));
const concurrency = Number(process.env.GLEAM_SMOKE_JOBS ?? localJobs);
run({ concurrency, files, isolation: 'process' })
  .on('test:fail', () => {
    process.exitCode = 1;
  })
  .compose(spec)
  .pipe(process.stdout);
