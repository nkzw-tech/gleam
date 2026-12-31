// Run after the desktop build. Only the Codex transport is simulated.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestApp } from './test-app.mjs';

const root = resolve(import.meta.dirname, '..');
const temp = await realpath(await mkdtemp(join(tmpdir(), 'gleam-review-smoke-')));
const cwd = join(temp, 'Example');
const git = (...args) =>
  execFileSync(
    'git',
    [
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      '-c',
      'user.name=Gleam tests',
      '-c',
      'user.email=test@example.org',
      ...args,
    ],
    { cwd, encoding: 'utf8' },
  ).trim();
const save = (file, text) => writeFile(join(cwd, file), text);
async function commit(file, text, message) {
  await save(file, text);
  git('add', file);
  git('commit', '--quiet', '-m', message);
  return git('rev-parse', 'HEAD');
}
const edit = (name) =>
  Array.from({ length: 120 }, (_, n) => 'export const ' + name + n + ' = ' + n + ';').join('\n');

let app;
let page;
try {
  await mkdir(cwd);
  git('init', '--quiet', '-b', 'main');
  await commit('a.ts', 'export const a = 0;\n', 'Initial commit');
  const first = await commit('b.ts', 'export const b = 1;\n', 'Add the second file');
  const last = await commit('c.ts', 'export const c = 2;\n', 'Complete the example');
  await Promise.all(['a', 'b', 'c'].map((name) => save(name + '.ts', edit(name))));
  const second = join(temp, 'Docs');
  git('init', '--quiet', '-b', 'main', second);
  await writeFile(join(second, 'guide.md'), '# Guide');
  app = await launchTestApp({
    args: [root],
    env: {
      ...process.env,
      GLEAM_CODEX_BIN: join(root, 'codex', 'fixture.mjs'),
      GLEAM_DATA: join(temp, 'data'),
      GLEAM_TEST_PROJECT: cwd,
      GLEAM_TEST_SECOND_ROOT: second,
    },
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const body = page.locator('iframe[title="Codiff"]:visible').contentFrame();
  const picker = page.locator('.gleamHistoryButton:visible');
  const waitForCommit = (hash) => picker.filter({ hasText: hash.slice(0, 7) }).waitFor();
  const commitButton = (message) =>
    page.locator('.gleamCommit:visible').filter({ hasText: message });
  async function send(text) {
    await page.locator('.promptText [contenteditable=true]').first().click();
    await page.keyboard.insertText(text);
    await page.keyboard.press('Enter');
    await page.getByText('Received: ' + text, { exact: true }).waitFor();
  }
  const card = page.locator('.gleamChanges');
  await card.waitFor();
  await send('Explain the edits');
  await page
    .locator('.gleamChanges + .userMessage')
    .filter({ hasText: 'Explain the edits' })
    .waitFor();
  await card.getByRole('button', { name: 'Dismiss changes summary' }).click();
  await card.waitFor({ state: 'detached' });
  assert.equal(git('diff', '--name-only'), 'a.ts\nb.ts\nc.ts');
  await send('Follow up');
  await page.getByRole('button', { exact: true, name: 'Review code' }).click();
  await body.locator('.app-shell').waitFor();
  await page.getByRole('button', { exact: true, name: 'Back to chat' }).click();
  assert.equal(await card.count(), 0);
  await save('a.ts', edit('z'));
  await send('Check the replacement');
  await card.locator('.gleamFile[title="guide.md"]').click();
  await body.locator('.codiff-file-header').filter({ hasText: 'guide.md' }).first().waitFor();
  await page.locator('.gleamRepoPicker:visible select').selectOption({ label: 'Example' });
  await body.locator('.codiff-file-header').filter({ hasText: 'a.ts' }).first().waitFor();
  await page.getByRole('button', { exact: true, name: 'Back to chat' }).click();
  await card.getByRole('button', { name: 'Dismiss changes summary' }).click();
  await card.waitFor({ state: 'detached' });
  await save('next.ts', 'export const next = true;\n');
  await send('Check the new file');
  await card.locator('.gleamFile[title="next.ts"]').waitFor();
  assert.equal(
    await card.evaluate((el) => el.previousElementSibling?.textContent?.trim()),
    'Received: Check the new file',
  );
  await page.locator('.gleamFile[title="c.ts"]:visible').click();
  await body.locator('.app-shell').waitFor();
  await body.locator('.codiff-file-header.selected').filter({ hasText: 'c.ts' }).first().waitFor();
  assert.deepEqual(
    await body.locator('body').evaluate(() => [window.origin, typeof window.gleam]),
    ['gleam://review', 'undefined'],
  );
  await picker.click();
  await commitButton('Complete the example').click();
  await waitForCommit(last);
  await body.locator('.codiff-file-header').filter({ hasText: 'c.ts' }).first().waitFor();
  await page.locator('.groupEntry .navButton').first().press('Tab');
  await page.waitForSelector('button[aria-label="New chat in Example"]:focus-visible');
  await page.keyboard.press('Enter');
  await picker.waitFor({ state: 'hidden' });
  await page.locator('.navButton').filter({ hasText: 'Welcome' }).first().click();
  await waitForCommit(last);
  await body.locator('.codiff-file-header.selected').filter({ hasText: 'c.ts' }).first().waitFor();
  await picker.click();
  await page.getByRole('button', { exact: true, name: 'Select range' }).click();
  await commitButton('Complete the example').click();
  await commitButton('Add the second file').click();
  await body.locator('.codiff-file-header').filter({ hasText: 'b.ts' }).first().waitFor();
  await picker.click();
  await page.getByRole('searchbox', { name: 'Search commits' }).fill(first.slice(0, 7));
  await commitButton('Complete the example').waitFor({ state: 'hidden' });
  await commitButton('Add the second file').click();
  await waitForCommit(first);
  assert.deepEqual(errors, []);
  console.log(
    'Codiff review passed in Electron — file selection, isolated frame, history, chat switching, ranges and search.',
  );
} catch (error) {
  if (page && !page.isClosed()) {
    for (const frame of page.frames().slice(1)) {
      console.error(
        frame.url().slice(0, 80),
        (
          await frame
            .locator('body')
            .innerText({ timeout: 1000 })
            .catch(() => '')
        ).slice(0, 500),
      );
    }
    console.error((await page.locator('body').innerText()).slice(0, 700));
  }
  throw error;
} finally {
  await app?.close();
  await rm(temp, { force: true, recursive: true });
}
