import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestApp } from './test-app.mjs';

const root = resolve(import.meta.dirname, '..');
const dir = await mkdtemp(join(tmpdir(), 'gleam-mentions-'));
let app;
try {
  app = await launchTestApp({
    args: [root],
    env: {
      ...process.env,
      GLEAM_CODEX_BIN: join(root, 'codex/fixture.mjs'),
      GLEAM_DATA: dir,
      GLEAM_TEST_PROJECT: dir,
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));

  const editor = page.locator('.promptText [contenteditable=true]').first();
  const tag = (name) => editor.getByRole('button', { exact: true, name: 'Remove ' + name });
  const option = (name) =>
    page.locator('.mentionOptions [role=option]').filter({ hasText: name }).first();
  await editor.click();
  await page.keyboard.type('$');
  await option('$inspect').waitFor();
  assert.equal(await option('$pets').count(), 0);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Backspace');
  await page.getByLabel('Settings', { exact: true }).click();
  await page.locator('.nkzw-settings nav').getByText('Skill picker').click();
  const toggle = page.getByRole('switch', { name: 'Show $pets in the picker' });
  await page.getByRole('searchbox', { name: 'Search skills' }).fill('pets');
  const skill = page.locator('.skillLine').filter({ has: toggle });
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await skill.getByText('$pets', { exact: true }).waitFor();
    assert(await skill.locator('strong').evaluate((el) => el.clientWidth >= el.scrollWidth));
  }
  assert.equal(await toggle.isChecked(), false);
  await toggle.click();
  await toggle.and(page.getByRole('switch', { checked: true })).waitFor();
  await page.getByLabel('Close settings', { exact: true }).click();
  await page.reload();
  await editor.click();
  await page.keyboard.type('$');
  await option('$inspect').waitFor();
  await option('$pets').waitFor();
  await page.keyboard.type('pets');
  await option('$pets').waitFor();
  await page.keyboard.press('Escape');
  await editor.fill('');
  await editor.click();
  await page.keyboard.type('Use $mo');
  await option('$mockup').waitFor();
  await page.keyboard.press('Enter');
  await tag('$mockup').waitFor();
  await page.keyboard.type('to improve @Side');
  await option('@Sidebar.tsx').click();
  await tag('@Sidebar.tsx').waitFor();
  assert.equal(await editor.locator('[data-tag]').count(), 2);
  await page.reload();
  await tag('$mockup').waitFor();
  await tag('@Sidebar.tsx').waitFor();
  await tag('$mockup').click();
  await editor.press('End');
  await page.keyboard.type('$insp');
  await page
    .locator('.mentionOptions [aria-selected=true]')
    .filter({ hasText: '$inspect' })
    .waitFor();
  await page.keyboard.press('Tab');
  await tag('$inspect').waitFor();
  await page.keyboard.press('Enter');
  await page.getByText('Verified mention delivery', { exact: true }).waitFor();
  await editor.click();
  await page.keyboard.type('Read  first');
  for (let i = 0; i < 6; i++) {
    await page.keyboard.press('ArrowLeft');
  }
  await page.keyboard.type('$re');
  await page
    .locator('.mentionOptions [aria-selected=true]')
    .filter({ hasText: '$report' })
    .waitFor();
  await page.keyboard.press('Tab');
  await tag('$report').waitFor();
  assert.match(await editor.innerText(), /first$/);
  await tag('$report').click();
  await editor.press('End');
  await page.keyboard.type(' $mo');
  await option('$mockup').waitFor();
  await page.keyboard.press('Escape');
  await option('$mockup').waitFor({ state: 'hidden' });
  assert.deepEqual(errors, []);
  console.log('Mentions passed');
} finally {
  await app?.close();
  await rm(dir, { force: true, recursive: true });
}
