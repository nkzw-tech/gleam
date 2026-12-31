import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestApp } from './test-app.mjs';

const root = resolve(import.meta.dirname, '..');
const temp = await mkdtemp(join(tmpdir(), 'gleam-agents-'));
const env = {
  CODEX_HOME: join(temp, 'codex'),
  GLEAM_DATA: join(temp, 'profile'),
  GLEAM_TEST_PROJECT: temp,
  HOME: temp,
  PATH: process.env.PATH,
};
let app, page;
async function launch(agents) {
  app = await launchTestApp({ args: [root], env: { ...env, ...agents } });
  page = await app.firstWindow();
  page.setDefaultTimeout(5000);
}
const settings = async () => {
  await page.getByRole('button', { exact: true, name: 'Settings' }).click();
  await page.locator('.nkzw-settings nav').getByText('Agents', { exact: true }).click();
};
const choices = () => page.getByLabel('Agents on this Mac', { exact: true });
const models = () =>
  page.evaluate(async () => (await window.gleam.codex('models', {})).map((m) => m.id));
async function change(mode) {
  await choices().getByText(mode, { exact: true }).click();
  await page.waitForFunction(
    (value) => localStorage.getItem('gleam:agents') === JSON.stringify(value),
    mode === 'Automatic' ? 'auto' : mode === 'Codex' ? 'codex' : 'claude',
  );
  await page.locator('.startupMessage').waitFor({ state: 'hidden' });
}
const both = {
  GLEAM_CODEX_BIN: join(root, 'codex/fixture.mjs'),
  GLEAM_TEST_CLAUDE: process.execPath,
};
try {
  await launch({});
  await page.getByText('Set up Codex').waitFor();
  await page.getByText('Set up Claude Code').waitFor();
  await page.getByText('Check again').click();
  await page.getByText('Set up Claude Code').waitFor();
  assert.equal(await page.locator('.globalError').count(), 0);
  if (process.env.SNAP) {
    await page.screenshot({ path: join(process.env.SNAP, 'connect.png'), scale: 'css' });
  }
  await app.close();
  await launch(both);
  await page.locator('.chatTitle').waitFor();
  assert.equal((await models()).length, 6);
  await settings();
  if (process.env.SNAP) {
    await page.screenshot({ path: join(process.env.SNAP, 'agents.png'), scale: 'css' });
  }
  await change('Claude Code');
  assert((await models()).every((id) => id.startsWith('claude:')));
  assert.equal(await page.locator('.chatTitle').count(), 0);
  await app.close();
  await launch(both);
  await page.getByText('Think, Explore, Review').first().waitFor();
  assert.deepEqual(await models(), ['claude:sonnet', 'claude:opus', 'claude:haiku']);
  await settings();
  await change('Codex');
  await page.locator('.chatTitle').waitFor();
  assert(!(await models()).some((id) => id.startsWith('claude:')));
  await change('Automatic');
  assert.equal((await models()).length, 6);
  assert.equal(await page.locator('.globalError').count(), 0);
  console.log('Agent setup, automatic discovery, switching and restart passed.');
} catch (error) {
  console.error((await page?.locator('body').innerText())?.slice(-750));
  throw error;
} finally {
  await app?.close();
  await rm(temp, { force: true, recursive: true });
}
