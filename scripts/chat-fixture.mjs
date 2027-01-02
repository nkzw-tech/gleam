import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { launchTestApp } from './test-app.mjs';
const temp = await realpath(await mkdtemp(join(tmpdir(), 'gleam-smoke-')));
const data = join(temp, 'Application Support', 'Gleam'),
  project = join(temp, 'Example');
const root = resolve(import.meta.dirname, '..');
await mkdir(project);
await mkdir(join(data, 'reviews'), { recursive: true });
const note = join(project, 'Plan.md');
await writeFile(note, '# Release plan\n\nReview the latest changes.');
const notes = [note, join(project, 'Checks.md'), join(project, 'Ideas.md')];
await Promise.all(notes.slice(1).map((path) => writeFile(path, '# Checklist')));
const env = {
  ...process.env,
  GLEAM_CODEX_BIN: join(root, 'codex/fixture.mjs'),
  GLEAM_DATA: data,
  GLEAM_TEST_PROJECT: project,
  GLEAM_TEST_REJECTION_GATE: join(temp, 'reject'),
  GLEAM_TEST_SIBLINGS: '4',
  GLEAM_TEST_TURNS: '34',
  TMPDIR: temp,
};
const errors = [];
let app, page;
async function launch() {
  app = await launchTestApp({ args: [root], env });
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: path });
  }, notes);
  page = await app.firstWindow();
  page.setDefaultTimeout(4400);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.on('pageerror', (e) => {
    console.error(e);
    errors.push(e.message);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      console.warn(msg.text().slice(0, 180));
    }
  });
  await page.locator('.chatTitle').waitFor();
}
const btn = (name) =>
  page.getByRole('button', { exact: true, name }).filter({ visible: true }).first();
const prompt = () => page.locator('.promptText [contenteditable=true]').first();
const shot = async (name) => {
  if (process.env.SNAP) {
    await page.waitForTimeout(250);
    let clip;
    if (name.endsWith('-popover')) {
      const popup = page.locator('.statusDetails');
      const bounds = await popup.boundingBox();
      assert(await popup.evaluate((el) => el.scrollWidth <= el.clientWidth));
      clip = {
        height: bounds.height + 148,
        width: bounds.x + bounds.width + 54,
        x: 0,
        y: Math.max(0, bounds.y - 74),
      };
    }
    await page.screenshot({ clip, path: join(process.env.SNAP, name + '.png') });
  }
};
async function send(text) {
  // A chat switch can remount the composer. Seeing an empty prompt alone
  // doesn't prove that the message was entered in the right editor.
  const editor = prompt();
  await editor.click();
  await page.keyboard.insertText(text);
  await editor.filter({ hasText: text.startsWith('[') ? /\S/ : text }).press('Enter');
  await page.waitForFunction(
    () => !document.querySelector('.promptText [contenteditable=true]').innerText.trim(),
  );
}
async function readEarlier() {
  await page.locator('.scroll').evaluate((el) => {
    el.scrollTop = 250;
  });
  await btn('Return to latest').waitFor();
}
async function expectLatest() {
  await page.waitForFunction(() => {
    const el = document.querySelector('.scroll');
    return (
      el &&
      el.scrollHeight - el.clientHeight - el.scrollTop < 1 &&
      !document.querySelector('.follow')
    );
  });
}

// Each journey runs in its own process. Relaunches retain only that journey's profile.
export async function runChat(check) {
  try {
    await launch();
    await check();
    assert.deepEqual(errors, []);
  } catch (error) {
    if (page) {
      console.error(error);
      console.error((await page.locator('body').innerText()).slice(-600));
      await shot(basename(process.argv[1], '.mjs') + '-error');
    }
    throw error;
  } finally {
    await app?.close().catch(() => {});
    await rm(temp, { force: true, recursive: true });
  }
}
export {
  app,
  btn,
  data,
  env,
  expectLatest,
  launch,
  note,
  notes,
  page,
  project,
  prompt,
  readEarlier,
  root,
  send,
  shot,
  temp,
};
