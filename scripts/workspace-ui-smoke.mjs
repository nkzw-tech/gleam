import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, mkdtempSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { packWorkspaces } from './pack-workspaces.mjs';
import { launchTestApp } from './test-app.mjs';
const root = mkdtempSync(join(tmpdir(), 'gleam-workspaces-'));
try {
  await packWorkspaces(root);
  const host = join(root, 'workspaceHost.mjs');
  const env = {
    ...process.env,
    CODEX_HOME: join(root, 'codex'),
    GLEAM_CODEX_BIN: resolve('codex/fixture.mjs'),
    GLEAM_TEST: '1',
    HOME: root,
    PATH: root + ':' + process.env.PATH,
  };
  mkdirSync(env.CODEX_HOME);
  writeFileSync(
    join(root, 'ssh'),
    `#!/bin/sh
 set -eu
 while [ "$1" != "--" ]; do shift; done
 export GLEAM_DATA="${root}/$2"
 export GLEAM_TEST_PROJECT="$GLEAM_DATA/repo"
 exec "${process.execPath}" "${host}" workspace serve 2>>"${root}/stderr"
`,
    { mode: 0o700 },
  );
  const data = join(root, 'second');
  mkdirSync(join(data, 'repo'), { recursive: true });
  const local = join(root, 'checkout');
  for (const [cwd, url] of [
    [local, 'https://git.example.org/org/example'],
    [join(data, 'repo'), 'git@git.example.org:org/example.git'],
  ]) {
    execFileSync('git', ['init', '--quiet', cwd], { env });
    execFileSync('git', ['remote', 'add', 'origin', url], { cwd, env });
  }
  const code = execFileSync(process.execPath, [host, 'workspace', 'pair'], {
    encoding: 'utf8',
    env: { ...env, GLEAM_DATA: data },
  }).match(/\d{6}/)[0];

  const app = await launchTestApp({
    args: [process.cwd()],
    env: { ...env, GLEAM_DATA: join(root, 'local'), GLEAM_TEST_PROJECT: local },
  });
  const page = await app.firstWindow();
  try {
    page.setDefaultTimeout(8500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const button = (name) => page.getByRole('button', { exact: true, name }).first();
    const click = (name) => button(name).click();
    await page.locator('.navEntry [title="Welcome"]').waitFor();
    assert.equal(await page.locator('.workspaceIcon').count(), 0);
    await page.getByRole('button', { name: 'Filter chats' }).waitFor();
    await click('Settings');
    await page.getByText('Add workspace', { exact: true }).first().click();
    await page.getByText('npx @nkzw/gleam workspace pair', { exact: true }).waitFor();
    await page.getByText('Control', { exact: true }).first().click();
    const instructions = page.locator('.machineGroup > p');
    await instructions.nth(1).waitFor();
    assert.deepEqual(
      await instructions.evaluateAll((rows) =>
        rows.map((row) => getComputedStyle(row).marginBottom),
      ),
      ['0px', '0px'],
    );
    await page.getByText('Off', { exact: true }).first().click();
    await page.getByPlaceholder('user@hostname').fill('second');
    await page.getByPlaceholder('Six digits').fill(code);
    await click('Pair workspace');
    await page.locator('.machineIconTray').waitFor();
    await page.getByLabel('Workspace name', { exact: true }).fill('Test mini');
    await click('Mac mini');
    const link = page.locator('.machinePair .linkProject').first();
    await link.click();
    await page.getByText('Example · Same Git remote', { exact: true }).click();
    await link.getByText('Example', { exact: true }).waitFor();
    await click('Back to workspaces');
    await page.locator('.machineLine').first().click();
    // Inspect only the isolated companion payload, without a real paired phone.
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler('mobileThreads');
      ipcMain.handle('mobileThreads', (_, threads, device) => {
        globalThis.workspaceLabel = device;
      });
    });
    await page.getByLabel('Workspace name', { exact: true }).fill('Office laptop');
    await page.keyboard.press('Enter');
    await page
      .locator('.chatTitle .workspaceIcon[aria-label="Office laptop"]')
      .waitFor({ state: 'attached' });
    assert.equal(await app.evaluate(() => globalThis.workspaceLabel?.name), 'Office laptop');
    await click('Back to workspaces');
    await click('New chat defaults');
    const destination = button('New chats in Example');
    await destination.click();
    await page.getByText('Test mini · Codex', { exact: true }).click();
    await destination.getByText('Test mini · Codex').waitFor();
    assert.equal(await destination.evaluate((el) => el.matches(':focus-visible')), false);
    await destination.press('Enter');
    await page.getByText('Ask each time', { exact: true }).press('Enter');
    await destination.getByText('Ask each time').waitFor();
    await click('Back to workspaces');
    await page.locator('.machineLine').filter({ hasText: 'Test mini' }).first().click();
    await link.getByText('Example', { exact: true }).waitFor();
    await click('Close settings');
    await page.locator('.navEntry .workspaceIcon[aria-label="Test mini"]').first().waitFor();
    await click('Hide sidebar');
    await page.locator('[role=dialog]').waitFor({ state: 'detached' });
    await button('Show projects').waitFor();
    const find = page.getByPlaceholder('Search chats or projects');
    const jump = () => page.keyboard.press('ControlOrMeta+p');
    await jump();
    await find.waitFor();
    assert(await find.evaluate((el) => el === document.activeElement));
    await find.fill('absent');
    await page.getByText('No matching chats').waitFor();
    await page.keyboard.press('Escape');
    await find.waitFor({ state: 'detached' });
    await jump();
    await find.fill('mini welcome');
    await page
      .locator('.pickerResults [aria-selected=true]')
      .filter({ hasText: 'Test mini' })
      .waitFor();
    await page.keyboard.press('Enter');
    await page.locator('.chatTitle .workspaceIcon[aria-label="Test mini"]').waitFor();
    await jump();
    await find.waitFor();
    await page.keyboard.press('Enter');
    await page.locator('.chatTitle .workspaceIcon[aria-label="Office laptop"]').waitFor();
    await click('Show projects');
    await page.locator('.navEntry').first().hover();
    await click('New chat in Example');
    await page.locator('.destinationTitle').first().waitFor();
    await page.locator('.destinationMenu [role=menuitem]').last().click();
    await page.locator('.chatTitle .workspaceIcon[aria-label="Test mini"]').waitFor();
    assert.equal(
      await page.locator('.chatTitle .workspaceIcon').first().getAttribute('aria-label'),
      'Test mini',
    );
    assert.equal(await page.locator('.composeTools .workspaceIcon').count(), 0);
    await click('Open notes');
    await click('New note');
    await page.getByPlaceholder('Note.md').fill('Workspace test');
    await button('Create').click();
    const note = page.locator('.notePaper .ProseMirror');
    await note.waitFor();
    await note.fill('A note on the mini');
    await click('Hide notes');
    await button('Open notes').waitFor();
    assert.equal(
      readFileSync(join(root, 'Workspace test.md'), 'utf8').trim(),
      'A note on the mini',
    );
    const input = await page.evaluateHandle(() => {
      const file = document.createElement('input');
      file.type = 'file';
      return file;
    });
    await input.setInputFiles(join(root, 'Workspace test.md'));
    await page
      .locator('.promptText [contenteditable=true]')
      .first()
      .evaluate((el, field) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(field.files[0]);
        el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
      }, input);
    await input.dispose();
    await click('Remove Workspace test.md');
    await page.locator('.machineFilter').click();
    const option = (text) => page.getByRole('menuitemradio').filter({ hasText: text });
    await option('Unread').click();
    await option('Test mini').click();
    assert.equal(await option('Unread').getAttribute('aria-checked'), 'true');
    await option('All workspaces').click();
    assert.equal(await option('Unread').getAttribute('aria-checked'), 'true');
    assert.equal(await page.getByRole('menuitem', { name: /^(Reset|Done)$/ }).count(), 0);
    await option('All chats').click();
    assert.equal(await option('All chats').getAttribute('aria-checked'), 'true');
    await option('Test mini').click();
    await page.keyboard.press('Escape');
    await page.locator('.navButton').filter({ hasText: 'Welcome' }).first().click();
    await page.locator('.usageButton').hover();
    await click('All accounts');
    await page.getByText('Codex · Test mini', { exact: true }).waitFor();
    assert.equal(await page.getByPlaceholder('Account label').count(), 0);
    await page.getByText('Workspaces', { exact: true }).click();
    await page.getByText('Usage limits', { exact: true }).click();
    await page.getByText('Codex · Office laptop', { exact: true }).waitFor();
    await page.getByText('Workspaces', { exact: true }).click();
    await page.locator('.machineLine').last().click();
    await click('Disconnect');
    await click('Disconnect workspace');
    await click('Close settings');
    assert.equal(await page.locator('.workspaceIcon').count(), 0);
    await page.getByRole('button', { name: 'Filter chats' }).waitFor();
    assert.deepEqual(errors, []);
    console.log('Desktop workspace UI passed.');
  } finally {
    await app.close();
  }
} finally {
  rmSync(root, { force: true, recursive: true });
}
