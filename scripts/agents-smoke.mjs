import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestApp } from './test-app.mjs';

const root = resolve(import.meta.dirname, '..');
const temp = await mkdtemp(
  join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'gleam-agents-'),
);
const env = {
  CODEX_HOME: join(temp, 'codex'),
  GLEAM_CODEX_BIN: '',
  GLEAM_DATA: join(temp, 'profile'),
  GLEAM_TEST_DRAFTS: '1',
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
  GLEAM_TEST_CLAUDE: join(temp, 'claude'),
};
async function checkPicker(agent, last) {
  const button = page.getByRole('button', { exact: true, name: 'Chat model' });
  await button.click();
  const panel = page.locator('.threadModelCard');
  await panel.getByText(agent, { exact: true }).waitFor();
  const range = panel.getByRole('slider', { name: 'Reasoning effort' });
  const checkEffort = async (label) => {
    await range.and(panel.locator(`[aria-valuetext=${JSON.stringify(label)}]`)).waitFor();
    assert.equal(await panel.locator('.effortThumb').innerText(), label);
  };
  const original = await range.getAttribute('aria-valuetext');
  await range.press('End');
  await checkEffort(last);
  const thumb = panel.locator('.effortThumb');
  assert(await thumb.evaluate((el) => el.scrollWidth <= el.clientWidth));
  const box = await range.boundingBox();
  await page.mouse.move(box.x + box.width - 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 5, box.y + box.height / 2, { steps: 6 });
  await page.mouse.up();
  await checkEffort('Low');
  for (const stop of (await panel.locator('.effortStop').all()).slice(1)) {
    const tick = await stop.boundingBox();
    await page.mouse.click(tick.x + tick.width / 2, tick.y + tick.height / 2);
    await checkEffort(await stop.textContent());
  }
  await panel.getByRole('button', { name: 'Use global defaults' }).click();
  await checkEffort(original);
  if (process.env.SNAP) {
    const area = await panel.boundingBox();
    const trigger = await button.boundingBox();
    await page.screenshot({
      animations: 'disabled',
      clip: {
        height: trigger.y + trigger.height - area.y + 16,
        width: area.width + 16,
        x: area.x - 8,
        y: area.y - 8,
      },
      path: join(process.env.SNAP, agent + '-picker.png'),
      scale: 'css',
    });
  }
  await panel.getByRole('button', { name: 'Close picker' }).click();
  await panel.waitFor({ state: 'detached' });
}
try {
  await writeFile(
    both.GLEAM_TEST_CLAUDE,
    `#!/usr/bin/env node
let input = '';
process.stdin.on('data',chunk => input += chunk);
process.stdin.on('end',()=>{
  const reply=(request_id,response)=>console.log(JSON.stringify({type:'control_response',response:{request_id,response}}));
  reply('models',{models:['sonnet','haiku','fable','opus'].map(value=>({value,supportedEffortLevels:['low','medium','high','xhigh','max']}))});
  if(input.includes('get_usage') && input.includes('"skip_behaviors":true')){
    reply('usage',{rate_limits_available:true, rate_limits:{five_hour:{utilization:54},seven_day:{utilization:78}}});
  }
});
`,
    { mode: 0o700 },
  );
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
  await launch({ GLEAM_TEST_CLAUDE: both.GLEAM_TEST_CLAUDE });
  await page.getByText('Think, Explore, Review').first().waitFor();
  await page.getByRole('button', { exact: true, name: 'Claude usage · 22% left' }).waitFor();
  assert.deepEqual(await models(), [
    'claude:fable',
    'claude:opus',
    'claude:sonnet',
    'claude:haiku',
  ]);
  await app.close();
  await launch({ GLEAM_CODEX_BIN: both.GLEAM_CODEX_BIN });
  await page.locator('.chatTitle').waitFor();
  assert.equal((await models()).length, 3);
  assert.equal(await page.locator('[aria-label^="New chat in "][aria-haspopup=menu]').count(), 0);
  await app.close();
  await launch(both);
  await page.locator('.chatTitle').waitFor();
  assert.equal((await models()).length, 7);
  const quota = page.getByRole('button', {
    name: 'Codex usage · 63% left, Claude usage · 22% left',
  });
  await quota.hover();
  const popup = page.getByRole('dialog', { name: 'Codex and Claude usage' });
  await popup.getByText('46%', { exact: true }).waitFor();
  assert.equal(await popup.getByRole('progressbar').count(), 4);
  assert.equal(await quota.locator('circle[stroke-dasharray]').count(), 2);
  await page.mouse.move(500, 350);
  await popup.waitFor({ state: 'hidden' });
  const newChat = () => page.locator('[aria-label^="New chat in "][aria-haspopup=menu]').first();
  const claudeChat = page.getByRole('menuitem', { name: 'New Claude chat' });
  await newChat().dispatchEvent('click');
  await claudeChat.waitFor();
  await page.keyboard.press('Escape');
  await claudeChat.waitFor({ state: 'hidden' });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+n' : 'Control+n');
  await claudeChat.waitFor();
  await page.keyboard.press('Escape');
  await claudeChat.waitFor({ state: 'hidden' });
  const editor = page.locator('.promptText [contenteditable=true]').first();
  await editor.fill('Across devices');
  await page.keyboard.press('Space');
  const synced = () =>
    page.waitForFunction(() => {
      const id = JSON.parse(localStorage.getItem('gleam:active'));
      const cursor = JSON.parse(localStorage.getItem('gleam:promptRevision:' + id));
      return cursor?.base && !cursor.pending;
    });
  await synced();
  const fromPhone = await page.evaluate(async () => {
    const id = JSON.parse(localStorage.getItem('gleam:active'));
    const current = await window.gleam.promptDraft(id);
    await window.gleam.promptDraft(id, {
      base: current.revision,
      revision: crypto.randomUUID(),
      text: 'Edited on my phone ',
    });
    return current.text;
  });
  assert.equal(fromPhone, 'Across devices ');
  await page.waitForFunction(
    () =>
      document.querySelector('.promptText [contenteditable=true]')?.textContent ===
      'Edited on my phone ',
  );
  await editor.fill('');
  await synced();
  assert.equal(
    await page.evaluate(
      async () =>
        (await window.gleam.promptDraft(JSON.parse(localStorage.getItem('gleam:active')))).text,
    ),
    '',
  );
  await checkPicker('Codex', 'Persistent');
  await settings();
  assert(await page.getByRole('radio', { name: 'Ask each time' }).isChecked());
  if (process.env.SNAP) {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.nkzw-settings').evaluate(async (element) =>
      Promise.all(
        element
          .getAnimations({ subtree: true })
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {})),
      ),
    );
    await page.screenshot({ path: join(process.env.SNAP, 'agents.png'), scale: 'css' });
  }
  await change('Claude Code');
  assert((await models()).every((id) => id.startsWith('claude:')));
  await page.locator('.chatTitle').waitFor({ state: 'detached' });
  await app.close();
  await launch({ GLEAM_CODEX_BIN: both.GLEAM_CODEX_BIN });
  await page.getByText('Use automatic detection').waitFor();
  assert.deepEqual(await models(), []);
  await app.close();
  await launch(both);
  await page.getByText('Think, Explore, Review').first().waitFor();
  assert.deepEqual(await models(), [
    'claude:fable',
    'claude:opus',
    'claude:sonnet',
    'claude:haiku',
  ]);
  await settings();
  await change('Codex');
  await page.locator('.chatTitle').waitFor();
  assert(!(await models()).some((id) => id.startsWith('claude:')));
  await change('Automatic');
  assert.equal((await models()).length, 7);
  assert.equal(await page.locator('.globalError').count(), 0);
  const claude = page.getByRole('region', { name: 'Claude settings' });
  await claude
    .getByRole('radiogroup', { name: 'Claude model' })
    .getByText('Fable', { exact: true })
    .click();
  await page
    .getByRole('region', { name: 'Codex settings' })
    .getByRole('radiogroup', { name: 'Reasoning effort' })
    .getByText('High', { exact: true })
    .click();
  await page.getByLabel('New chat default', { exact: true }).getByText('Claude Code').click();
  await page
    .getByText('Right-click the new chat icon next to a project to choose another agent.')
    .waitFor();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await newChat().dispatchEvent('contextmenu');
  await page.getByRole('menuitem', { name: 'New Codex chat' }).click();
  await page.locator('.chatTitle').filter({ hasText: 'New chat' }).waitFor();
  const first = await page.evaluate(() => JSON.parse(localStorage.getItem('gleam:active')));
  assert(!first.startsWith('claude:'));
  await newChat().dispatchEvent('click');
  await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem('gleam:active'))?.startsWith('claude:'),
  );
  const prefs = await page.evaluate(() => JSON.parse(localStorage.getItem('gleam:preferences')));
  assert.equal(prefs.claudeModel.id, 'claude:fable');
  assert.equal(prefs.codexModel.effort, 'high');
  assert.equal(prefs.newChatAgent, 'claude');
  const thread = await page.evaluate(async () =>
    window.gleam.codex('read', { threadId: JSON.parse(localStorage.getItem('gleam:active')) }),
  );
  assert.equal(thread.model, 'claude:fable');
  await checkPicker('Claude', 'Max');
  console.log('Agent setup, automatic discovery, switching and restart passed.');
} catch (error) {
  console.error((await page?.locator('body').innerText())?.slice(-750));
  throw error;
} finally {
  await app?.close();
  await rm(temp, { force: true, recursive: true });
}
