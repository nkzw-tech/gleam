// Run after the desktop build. Use a fresh user, the installed unmodified
// Claude CLI and an in-process loopback model, never an account or API key.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { connectClaude, claudeSocket } from '../mobile/claude-channel.mjs';
import { fixture } from './claude-fixture.mjs';
import { launchTestApp } from './test-app.mjs';

const root = resolve(import.meta.dirname, '..');
const binary = execFileSync('which', ['claude'], { encoding: 'utf8' }).trim();
const temp = await realpath(await mkdtemp('/tmp/gleam-claude-'));
const project = join(temp, 'Example');
const data = join(temp, 'data');
const reviews = join(data, 'reviews');
const gateway = await fixture(reviews);
const env = {
  ANTHROPIC_API_KEY: 'local-test',
  ANTHROPIC_BASE_URL: gateway.origin,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  CLAUDE_CONFIG_DIR: join(temp, 'claude'),
  GLEAM_CODEX_BIN: join(root, 'codex/fixture.mjs'),
  GLEAM_DATA: data,
  GLEAM_TEST_CLAUDE: binary,
  GLEAM_TEST_PROJECT: project,
  GLEAM_TEST_SIBLINGS: '1',
  HOME: temp,
  PATH: process.env.PATH,
  TMPDIR: temp,
};
const errors = [];
let app, page;
async function launch() {
  app = await launchTestApp({ args: [root], env });
  page = await app.firstWindow();
  page.setDefaultTimeout(12_000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.locator('.chatTitle').waitFor();
}
async function send(text) {
  await page.locator('.promptText [contenteditable=true]').first().click();
  await page.keyboard.insertText(text);
  await page.keyboard.press('Enter');
}
const question = () => page.locator('.dock .questionPanel');
const title = 'Project review';
const first = 'Use Read to read fixture.txt';
async function waitForExit() {
  const until = Date.now() + 8000;
  while (existsSync(claudeSocket(data)) && Date.now() < until) {
    await delay(100);
  }
  assert(!existsSync(claudeSocket(data)), 'The isolated Claude host did not exit.');
}
async function reopen(cold = false) {
  await app.close();
  app = undefined;
  if (cold) {
    await waitForExit();
  }
  await launch();
  await page.locator('.navButton').filter({ hasText: title }).first().click();
}
try {
  await mkdir(project);
  await mkdir(reviews, { recursive: true });
  await mkdir(join(data, 'Claude'), { mode: 0o700 });
  await writeFile(
    join(data, 'Claude', 'settings.json'),
    JSON.stringify({ permissionMode: 'bypassPermissions' }),
    { mode: 0o600 },
  );
  await writeFile(join(project, 'fixture.txt'), 'deadbeef');
  await writeFile(join(reviews, 'example.html'), '<!doctype html><main>Code review</main>');
  await launch();
  await page.locator('.dock .model').waitFor();
  await page
    .locator('[aria-label^="New chat in "][aria-haspopup=menu]')
    .first()
    .dispatchEvent('click');
  await page.getByRole('menuitem', { name: 'New Claude chat' }).click();
  await page.locator('.chatTitle').filter({ hasText: 'New chat' }).waitFor();
  await page.locator('.dock .model').waitFor();
  await send(first);
  await question().getByRole('strong').filter({ hasText: 'Which color?' }).waitFor();
  await page.keyboard.press('Meta+Alt+r');
  const rename = page.getByRole('textbox', { name: 'Chat name' });
  await rename.fill(title);
  await page.locator('.navButton').filter({ hasText: 'Welcome' }).first().click();
  await page.locator('.navButton').filter({ hasText: title }).waitFor();
  assert.equal(await page.locator('.globalError').count(), 0);
  await reopen();
  await question().getByRole('strong').filter({ hasText: 'Which color?' }).waitFor();
  assert.equal(await question().getByRole('radio').count(), 2);
  await question().getByPlaceholder('Or type your own answer').fill('Blue 12345678');
  await question().getByRole('button', { name: 'Send answer' }).click();
  await page.getByText('Confirmed deadbeef', { exact: true }).first().waitFor();
  assert(
    existsSync(join(project, 'first.txt')),
    'Claude should run Bash without a permission card',
  );
  assert.equal(gateway.stats.answer, 'Blue 12345678');

  await send('Show the native review.');
  await page.getByText('Repeated deadbeef').first().waitFor();
  await page.frameLocator('.artifactFrame iframe').last().getByText('Code review').waitFor();
  const blocker = () => page.locator('.unreadDot[data-blocked]');
  await blocker().first().waitFor();
  // Claude-only machines must be able to resume without a Codex server.
  env.GLEAM_CODEX_BIN = '/usr/bin/false';
  await reopen(true);
  process.env.CLAUDE_CONFIG_DIR = env.CLAUDE_CONFIG_DIR;
  const { listSessions } = await import('@anthropic-ai/claude-agent-sdk');
  const sessions = await listSessions({ dir: project, includeProgrammatic: true });
  assert(
    sessions.some((session) => session.customTitle === title),
    'Rename reached Claude history',
  );
  await page.getByText('Repeated deadbeef').first().waitFor();
  assert.equal(await page.getByText('Confirmed deadbeef', { exact: true }).count(), 1);
  await page.frameLocator('.artifactFrame iframe').last().getByText('Code review').waitFor();
  await blocker().first().waitFor();
  await send('Confirm the code again after restart.');
  await page.getByText('Resumed deadbeef').first().waitFor();
  await blocker().first().waitFor({ state: 'detached' });
  assert(
    existsSync(join(project, 'resumed.txt')),
    'A resumed session should keep the permission mode',
  );
  assert(gateway.stats.child > 0);
  assert.equal(await page.locator('.globalError').count(), 0);
  assert.deepEqual(errors, []);
  console.log(
    'Claude passed in hidden Electron with questions, Bash on first send and resume, file read and subagent.',
  );
} catch (error) {
  if (page && !page.isClosed()) {
    console.error((await page.locator('body').innerText()).slice(-1200));
  }
  if (existsSync(claudeSocket(data))) {
    const link = connectClaude(
      data,
      () => {},
      () => {},
    );
    try {
      const { threads } = await link.call('list', {});
      for (const thread of threads) {
        if (thread.active) {
          await link.call('interrupt', { threadId: thread.id });
        }
      }
    } finally {
      link.close();
    }
  }
  throw error;
} finally {
  await app?.close();
  await gateway.close();
  await waitForExit();
  await rm(temp, { force: true, recursive: true });
}
