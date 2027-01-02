import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestApp } from './test-app.mjs';

const root = resolve(import.meta.dirname, '..');
const dir = await mkdtemp(join(tmpdir(), 'gleam-sidebar-'));
const panelWidth = (handle) => handle.evaluate((el) => el.parentElement.offsetWidth);
const badgeStyle = (label) =>
  label.evaluate((el) => {
    const badge = el.closest('.threadBadge');
    const style = getComputedStyle(badge);
    return [style.color, style.backgroundColor, style.padding, style.font, badge.offsetHeight];
  });
let app;
try {
  app = await launchTestApp({
    args: [root],
    env: {
      ...process.env,
      GLEAM_CODEX_BIN: join(root, 'codex/fixture.mjs'),
      GLEAM_DATA: dir,
      GLEAM_TEST_ARCHIVE: '1',
      GLEAM_TEST_PROJECT: dir,
      GLEAM_TEST_TURNS: '65',
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const entry = page.locator('.navEntry:has([title="Welcome"])');
  const row = entry.locator('.navButton');
  const menu = (name) => page.getByRole('menuitem', { exact: true, name });
  const shot = async (name) => {
    if (process.env.SNAP) {
      await page.waitForTimeout(220);
      await page.screenshot({
        clip: { height: 510, width: name === 'thread-badges' ? 256 : 650, x: 0, y: 0 },
        path: join(process.env.SNAP, name + '.png'),
        scale: name === 'thread-badges' ? 'device' : 'css',
      });
    }
  };
  if (process.platform === 'darwin') {
    const controlsEnd = await page.evaluate(
      () => navigator.windowControlsOverlay.getTitlebarAreaRect().x,
    );
    assert(controlsEnd > 0, 'Expected macOS window controls over the workspace');
    const toggle = page.getByRole('button', { name: 'Hide sidebar' });
    assert((await toggle.boundingBox()).x >= controlsEnd);
    const logo = await page.locator('.navTools .gleamWord').boundingBox();
    await toggle.click();
    const show = page.getByRole('button', { name: 'Show projects' });
    const glyph = await show.locator('svg').boundingBox();
    const button = await show.boundingBox();
    assert(Math.abs(glyph.x - logo.x) < 2, 'Align the sidebar toggle with the wordmark');
    assert(button.x >= controlsEnd - 16, 'Keep the toggle clear of the traffic lights');
    const lights = await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].getWindowButtonPosition(),
    );
    const frame = await page.locator('.threadRoot').boundingBox();
    assert(lights && lights.x - frame.x >= 12, 'Leave space inside the collapsed chat frame');
    await show.click();
  }
  // The logo and project name move the entire group. Only the subtitle moves the chat.
  await row.waitFor();
  // Skip the local UI mutations to simulate updates from a second client.
  const external = (method, params = {}) =>
    page.evaluate(
      ([name, fields]) => window.gleam.codex(name, { threadId: 'old-draft', ...fields }),
      [method, params],
    );
  const restored = page.locator('.navEntry').filter({ hasText: 'Old draft' });
  await external('restore');
  await restored.first().waitFor();
  await external('assign', { projectId: null });
  await page.locator('[data-project-id="gleam:chats"]').filter({ hasText: 'Old draft' }).waitFor();
  await external('assign', { projectId: 'example' });
  await page.locator('[data-project-id="example"]').filter({ hasText: 'Old draft' }).waitFor();
  await external('archive');
  await restored.first().waitFor({ state: 'detached' });
  await page.evaluate(
    (folder) =>
      localStorage.setItem(
        'gleam:projects',
        JSON.stringify([{ folders: [folder], id: 'other', name: 'Other' }]),
      ),
    dir,
  );
  await page.reload();
  const other = page.locator('[data-project-id="other"]');
  const example = page.locator('[data-project-id="example"]');
  const order = () =>
    page
      .locator('.projectBlock')
      .evaluateAll((blocks) => blocks.map((block) => block.dataset.projectId));
  await other.waitFor();
  const mobileDrop = (drop) =>
    app.evaluate(
      ({ BrowserWindow, MessageChannelMain }, action) =>
        new Promise((resolve, reject) => {
          const { port1, port2 } = new MessageChannelMain();
          // Match the desktop companion's deadline and distinguish a missing reply from a rejection.
          const timer = setTimeout(() => {
            port1.close();
            reject(new Error('No mobile-drop reply within 8s for ' + JSON.stringify(action)));
          }, 8000);
          port1.once('message', ({ data }) => {
            clearTimeout(timer);
            port1.close();
            resolve(data);
          });
          port1.start();
          BrowserWindow.getAllWindows()[0].webContents.postMessage('mobile-drop', action, [port2]);
        }),
      drop,
    );
  assert.equal(await mobileDrop({ before: 'example', id: 'other', type: 'project' }), true);
  await page.locator('.projectBlock:first-child[data-project-id="other"]').waitFor();
  assert.equal(await mobileDrop({ before: 'other', id: 'example', type: 'project' }), true);
  await page.locator('.projectBlock:first-child[data-project-id="example"]').waitFor();
  assert.equal(await mobileDrop({ id: 'welcome', project: 'other', type: 'thread' }), true);
  await other.locator('.projectName small').waitFor();
  assert.equal(await mobileDrop({ id: 'welcome', project: 'example', type: 'thread' }), true);
  await example.locator('.projectName small').waitFor();
  await page.locator('.projectBlock:first-child[data-project-id="example"]').waitFor();
  const bottom = await other.evaluate((block) => block.clientHeight - 4);
  await row.locator('.markBox').dragTo(other, { targetPosition: { x: 40, y: bottom } });
  await page.locator('.projectBlock:first-child[data-project-id="other"]').waitFor();
  assert.deepEqual(await order(), ['other', 'example']);
  await page.reload();
  await other.waitFor();
  assert.deepEqual(await order(), ['other', 'example']);
  await row.locator('.projectName strong').dragTo(other, { targetPosition: { x: 40, y: 3 } });
  await page.locator('.projectBlock:first-child[data-project-id="example"]').waitFor();
  assert.deepEqual(await order(), ['example', 'other']);
  await row.locator('small').dragTo(other);
  await other.locator('.projectName small').waitFor();
  assert.deepEqual(await order(), ['example', 'other']);
  await row.locator('small').dragTo(example);
  await example.locator('.projectName small').waitFor();
  await page.evaluate(() => {
    localStorage.removeItem('gleam:projects');
    localStorage.removeItem('gleam:projectOrder');
  });
  await page.reload();
  await row.waitFor();
  const quota = page.getByRole('button', { name: 'Codex usage · 63% left' });
  await quota.hover();
  await page.getByText('Resets in 2 hours', { exact: true }).waitFor();
  await page.getByText('Resets in 4 days', { exact: true }).waitFor();
  await page.getByText('5 hours · 63% left').waitFor();
  await page.getByText('Weekly · 82% left').waitFor();
  await page.mouse.move(500, 350);
  await page.locator('.usageDetails').waitFor({ state: 'hidden' });
  const usage = page.getByRole('dialog', { name: 'Codex usage' });
  await quota.click();
  await page.mouse.move(500, 350);
  await usage.waitFor();
  await page.mouse.click(500, 350);
  await usage.waitFor({ state: 'hidden' });
  await quota.hover();
  await usage.waitFor();
  await quota.click();
  await quota.click();
  await usage.waitFor({ state: 'hidden' });
  await page.mouse.move(500, 350);
  await page.keyboard.press('Tab');
  await quota.focus();
  await usage.filter({ hasText: 'Weekly' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.usageDetails').waitFor({ state: 'hidden' });
  const projects = page.getByRole('separator', { name: 'Projects' });
  const notes = page.getByRole('separator', { name: 'Notes' });
  async function drag(handle, delta) {
    const { height, width, x, y } = await handle.boundingBox();
    const center = x + width / 2;
    await page.mouse.move(center, y + height / 2);
    await page.mouse.down();
    await page.mouse.move(center + delta, y + height / 2, { steps: 4 });
    await page.mouse.up();
  }
  await page.getByRole('button', { name: 'Open notes' }).click();
  const left = await panelWidth(projects);
  const right = await panelWidth(notes);
  await drag(projects, 40);
  await drag(notes, -48);
  assert.equal(await panelWidth(projects), left + 40);
  assert.equal(await panelWidth(notes), right + 48);
  await page.reload();
  assert.equal(await panelWidth(projects), left + 40);
  assert.equal(await panelWidth(notes), right + 48);
  await notes.press('ArrowRight');
  assert.equal(await panelWidth(notes), right + 40);
  await projects.press('End');
  await page.waitForFunction(() => document.querySelector('.chat').offsetWidth >= 400);
  await projects.dblclick();
  await notes.dblclick();
  assert.equal(await panelWidth(projects), left);
  assert.equal(await panelWidth(notes), right);
  await page.getByRole('button', { name: 'Hide notes' }).click();
  await row.click({ button: 'right' });
  await menu('Project').waitFor();
  assert.equal(await menu('Remove project').count(), 0);
  await shot('combined');
  await menu('Project').focus();
  await page.keyboard.press('ArrowRight');
  await menu('Change icon').waitFor();
  await shot('project');
  await menu('Change icon').click();
  const picker = page.getByRole('dialog');
  const iconSearch = picker.getByPlaceholder('Search icons');
  await iconSearch.fill('rocket');
  await picker.getByRole('button', { exact: true, name: 'Rocket launch' }).click();
  await picker.getByRole('button', { name: 'purple' }).click();
  const selected = '.markBox[data-nkzw-accent="purple"] .projectGlyph';
  await picker.locator(selected).waitFor();
  await shot('icons');
  await picker.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('dialog').waitFor({ state: 'hidden' });
  await row.press('Shift+F10');
  await menu('Mark as unread').click();
  await page.mouse.move(500, 350);
  const dot = entry.locator('.unreadDot');
  await dot.waitFor();
  // The unread signal must stay blue even on a non-blue workspace.
  assert.deepEqual(
    await dot.evaluate((element) => {
      const root = element.closest('[data-nkzw]');
      const studio = element.closest('.studio');
      const accent = studio.dataset.nkzwAccent;
      const mode = root.dataset.nkzw;
      studio.dataset.nkzwAccent = 'red';
      const colors = ['light', 'dark'].map((scheme) => {
        root.dataset.nkzw = scheme;
        return getComputedStyle(element).backgroundColor;
      });
      studio.dataset.nkzwAccent = accent;
      root.dataset.nkzw = mode;
      return colors;
    }),
    ['rgb(1, 115, 245)', 'rgb(121, 175, 254)'],
  );
  await shot('unread');
  const filters = page.getByRole('button', { name: 'Filter chats' });
  await filters.locator('.unreadDot').waitFor();
  await filters.click();
  await page.getByRole('menuitemradio').first().waitFor();
  assert.equal(await page.getByRole('menuitemradio').count(), 5);
  await page.getByRole('menuitemradio', { name: /Unread/ }).click();
  await entry.waitFor();
  await page.locator('.threadSearch input').fill('Welcome');
  await page.locator('.groups[aria-busy="false"]').waitFor();
  await entry.waitFor();
  await page.locator('.threadSearch input').fill('');
  await filters.click();
  await page.getByRole('menuitemradio', { name: /All chats/ }).click();
  await page.reload();
  await entry.locator(selected).waitFor();
  await dot.waitFor();
  const editor = page.locator('.promptText [contenteditable=true]');
  await editor.click();
  await dot.waitFor({ state: 'detached' });
  await row.press('Shift+F10');
  await menu('Mark as unread').click();
  await dot.waitFor();
  await row.focus();
  await editor.evaluate((el) => el.focus());
  await dot.waitFor({ state: 'detached' });
  await row.press('Shift+F10');
  await menu('Mark as unread').click();
  await dot.waitFor();
  await page.locator('.chatTitle').click();
  await menu('Mark as read').click();
  await dot.waitFor({ state: 'detached' });
  // Move to the actual icon, so entering the row reveals it under the pointer.
  const add = await page.getByRole('button', { name: 'New chat in Example' }).boundingBox();
  await page.mouse.click(add.x + add.width / 2, add.y + add.height / 2);
  await page.locator('.chat .empty').waitFor();
  await row.click();
  await page.locator('.promptText [contenteditable=true]:focus').waitFor();
  await row.click();
  await page.locator('.promptText [contenteditable=true]:focus').waitFor();
  await page.keyboard.insertText('Wait for steer: background work');
  await page.keyboard.press('Enter');
  const spinner = entry.locator('.threadSpinner');
  await spinner.waitFor();
  const coords = await spinner.boundingBox();
  const archive = entry.getByRole('button', { name: 'Archive Welcome' });
  const button = await archive.boundingBox();
  assert(Math.abs(coords.x + coords.width / 2 - (button.x + button.width / 2)) < 1);
  // Sample the actual hover in the pointer event. On macOS another native
  // mouse event can leave the window between Playwright calls.
  const hit = await archive.evaluateHandle((el) => ({
    hover: new Promise((resolve) => {
      const parent = el.closest('.navEntry');
      parent.addEventListener(
        'mousemove',
        () => {
          const rect = el.getBoundingClientRect();
          resolve({
            hitsArchive: el.contains(
              document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
            ),
            statusOpacity: getComputedStyle(parent.querySelector('.threadStatus')).opacity,
          });
        },
        { once: true },
      );
    }),
  }));
  await row.hover();
  assert.deepEqual(await hit.evaluate((state) => state.hover), {
    hitsArchive: true,
    statusOpacity: '0',
  });
  await hit.dispose();
  await page.locator('.navButton[title]:not([title="Welcome"])').first().click();
  await page.mouse.move(500, 350);
  await shot('working');
  const group = page.locator('.groupEntry .navButton');
  await group.click();
  await group.locator('.threadSpinner').waitFor();
  // Finish only once we’ve observed the collapsed group spinner.
  await page.evaluate(() => window.gleam.codex('steer', { text: 'Finish', threadId: 'welcome' }));
  const hiddenDot = page.locator('.projectDot');
  await hiddenDot.hover();
  await page
    .getByRole('tooltip')
    .filter({ hasText: '1 hidden chat has unread messages' })
    .waitFor();
  const hiddenX = (await hiddenDot.locator('.unreadDot').boundingBox()).x;
  await hiddenDot.click();
  await dot.waitFor();
  assert(Math.abs((await dot.boundingBox()).x - hiddenX) < 1);
  await hiddenDot.waitFor({ state: 'detached' });
  await row.click();
  await dot.waitFor({ state: 'detached' });
  await spinner.waitFor({ state: 'detached' });
  // Exercise the project limit against real sidebar state, including an older selection.
  await page.evaluate(async (cwd) => {
    for (const title of ['Notes', 'Settings', 'Review project settings', 'Search', 'Reports']) {
      const { id } = await window.gleam.codex('create', { cwd, projectId: 'example' });
      await window.gleam.codex('rename', { threadId: id, title });
    }
  }, dir);
  await page.reload();
  const threads = page.locator('.threadEntry');
  const toggle = page.locator('.threadLimit');
  await page.mouse.move(500, 350);
  await toggle.waitFor();
  const count = toggle.locator('.threadCount');
  const caret = toggle.locator('svg');
  assert.equal(await count.isVisible(), false);
  assert.equal(await caret.isVisible(), false);
  assert.equal(await threads.count(), 5);
  const before = await toggle.boundingBox();
  await group.hover();
  await toggle.getByText('+2').waitFor();
  await caret.waitFor();
  await toggle.click();
  assert.equal(await threads.count(), 7);
  assert.deepEqual(await toggle.boundingBox(), before);
  await page.mouse.move(500, 350);
  await count.waitFor({ state: 'hidden' });
  await group.focus();
  await page.keyboard.press('Tab');
  await toggle.getByText('Less').waitFor();
  await page.reload();
  const older = page.locator('.navButton[title="Reports"]');
  for (const name of ['Reports', 'Search']) {
    await page.locator('.navButton[title="' + name + '"]').click({ button: 'right' });
    await menu('Mark as unread').click();
  }
  await toggle.click();
  await hiddenDot.hover();
  await page
    .getByRole('tooltip')
    .filter({ hasText: '2 hidden chats have unread messages' })
    .waitFor();
  const x = (await hiddenDot.boundingBox()).x;
  await group.hover();
  assert.equal((await hiddenDot.boundingBox()).x, x);
  await hiddenDot.click();
  assert.equal(await threads.count(), 7);
  await older.click();
  const currentReport = page.locator('.navButton[title="Reports"][aria-current="page"]');
  await currentReport.waitFor();
  await page.keyboard.press('ControlOrMeta+Alt+Shift+ArrowDown');
  await page.locator('.navButton[title="Search"][aria-current="page"]').waitFor();
  await page.keyboard.press('ControlOrMeta+Alt+ArrowDown');
  await currentReport.waitFor();
  await toggle.press('Enter');
  await threads.nth(5).waitFor({ state: 'detached' });
  assert.equal(await threads.count(), 5);
  assert.equal(await older.getAttribute('aria-current'), 'page');
  await editor.click();
  await page.keyboard.insertText('ask');
  await page.keyboard.press('Enter');
  await page.locator('.questionPanel').waitFor();
  await row.click();
  await page.mouse.move(500, 350);
  await toggle.locator('.threadBadge').waitFor();
  assert.equal(await caret.isVisible(), false);
  await toggle.click();
  const reply = older.locator('.threadBadge').filter({ hasText: 'Reply' });
  await reply.waitFor();
  const notesChat = page.locator('.navButton[title="Notes"]');
  await notesChat.click();
  await editor.click();
  await page.keyboard.insertText('Finish these notes');
  const draft = notesChat.locator('.threadBadge').filter({ hasText: 'Draft' });
  assert.equal(await draft.count(), 0);
  await row.click();
  await page.mouse.move(500, 350);
  await draft.waitFor();
  assert.equal(await draft.locator('.nkzw-text-shimmer').count(), 0);
  assert.equal(await reply.locator('.nkzw-text-shimmer').count(), 1);
  assert.deepEqual(await badgeStyle(draft), await badgeStyle(reply));
  await shot('thread-badges');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const switching = await notesChat.evaluateHandle((button) => ({
    snapshot: new Promise((resolve) => {
      const observer = new MutationObserver(async () => {
        observer.disconnect();
        await document.activeViewTransition?.ready;
        const root = document.documentElement;
        resolve([
          getComputedStyle(document.querySelector('#projects')).viewTransitionName,
          getComputedStyle(root, '::view-transition-old(projects)').display,
          getComputedStyle(root, '::view-transition').pointerEvents,
          !!button.querySelector('.threadBadge'),
        ]);
      });
      observer.observe(button, { attributeFilter: ['aria-current'] });
    }),
  }));
  await notesChat.click();
  assert.deepEqual(await switching.evaluate((state) => state.snapshot), [
    'projects',
    'none',
    'none',
    false,
  ]);
  await switching.dispose();
  await draft.waitFor({ state: 'detached' });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Backspace');
  await draft.waitFor({ state: 'detached' });
  await row.click();
  await toggle.click();
  await page.getByLabel('Settings', { exact: true }).click();
  await page.locator('.nkzw-settings nav').getByText('Projects').click();
  const archiveSearch = page.getByRole('searchbox', { name: 'Search archived chats' });
  await page
    .locator('#archived-chats')
    .getByRole('button', { exact: true, name: 'Show more' })
    .waitFor();
  await archiveSearch.fill('Apol');
  // Only the cold content index can find this match beyond the first 100 chats.
  const archiveResults = page.locator('#archived-chats[aria-busy="false"]');
  const original = await archiveResults
    .getByRole('button', { exact: true, name: 'Restore Design review' })
    .elementHandle({ timeout: 30_000 });
  for (const term of ['Apoll', 'Apollo']) {
    await archiveSearch.fill(term);
    await archiveResults.waitFor();
    assert.ok(
      await original.evaluate((button) => button.isConnected),
      'Keep the same archive row during refinements',
    );
  }
  await archiveSearch.fill('absent');
  await page.getByText('No matching chats').waitFor();
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.locator('.preferences').waitFor({ state: 'detached' });
  const search = page.locator('.threadSearch input');
  const shortcut = page.locator('.threadSearch kbd');
  await search.blur();
  await shortcut.waitFor();
  assert.equal(await shortcut.innerText(), process.platform === 'darwin' ? '⌘P' : 'Ctrl+P');
  await page.keyboard.press('ControlOrMeta+p');
  await shortcut.waitFor({ state: 'hidden' });
  assert(await search.evaluate((input) => input === document.activeElement));
  await page.keyboard.press('ControlOrMeta+l');
  await page.locator('.promptText [contenteditable=true]:focus').waitFor();
  await page.keyboard.press('ControlOrMeta+p');
  // The server also matches Welcome, which normally comes before Reports.
  await search.fill('reports');
  await older.waitFor();
  await page.locator('.groups[aria-busy="false"]').waitFor();
  await row.waitFor();
  assert.deepEqual(
    await threads.locator('.navButton').evaluateAll((rows) => rows.map((row) => row.title)),
    ['Reports', 'Welcome'],
  );
  await row.locator('.searchExcerpt mark').waitFor();
  await row.click();
  await page.locator('.navButton[title="Settings"]').waitFor();
  await page.locator('.message .prose').filter({ hasText: 'Ready to explore reports.' }).waitFor();
  const position = await page.locator('.scroll').evaluate((el) => {
    el.scrollTop = 24;
    const first = el.querySelector('[data-message-id]');
    return { id: first.dataset.messageId, top: first.getBoundingClientRect().top };
  });
  await page.waitForFunction(({ id, top }) => {
    const first = document.querySelector('[data-message-id]');
    const saved = document.querySelector('[data-message-id="' + id + '"]');
    return first.dataset.messageId !== id && Math.abs(saved.getBoundingClientRect().top - top) < 1;
  }, position);
  await search.fill('Answer 0');
  await row.locator('.searchExcerpt mark').filter({ hasText: 'Answer' }).waitFor();
  await search.press('Enter');
  const earlier = page.locator('.message .prose').filter({ hasText: 'Answer 0' });
  await earlier.waitFor();
  await page.waitForFunction(
    () => document.querySelector('.message .prose')?.getBoundingClientRect().top < 220,
  );
  assert.equal(await earlier.evaluate((el) => el.getBoundingClientRect().top > 0), true);
  // Filling the input can resolve before React commits the filtered list.
  // Wait for the full ordered result set, including removal of stale matches.
  async function expectSearch(query, titles) {
    await search.fill(query);
    await page.waitForFunction((expected) => {
      const rows = document.querySelectorAll('.groups[aria-busy="false"] .threadEntry .navButton');
      return (
        rows.length === expected.length && expected.every((title, i) => rows[i].title === title)
      );
    }, titles);
  }
  await expectSearch('set', ['Settings', 'Review project settings']);
  await expectSearch('proj set', ['Review project settings']);
  await search.fill('epo');
  await older.waitFor();
  await search.fill('Example');
  await threads.nth(6).waitFor();
  assert.equal(await toggle.count(), 0);
  await search.fill('');
  await toggle.waitFor();
  assert.equal(await threads.count(), 5);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await row.click({ button: 'right' });
  const layout = {
    active: 'Plan.md',
    pinned: ['Plan.md'],
    source: true,
    tabs: ['Plan.md', 'Tasks.md'],
  };
  await page.evaluate(
    (value) => localStorage.setItem('gleam.notes.v1:welcome', JSON.stringify(value)),
    layout,
  );
  await menu('Branch chat').click();
  const rename = page.locator('.threadNameEdit:focus');
  await rename.waitFor();
  const branchLayout = await page.evaluate(() => {
    const id = JSON.parse(localStorage.getItem('gleam:active'));
    return { id, layout: JSON.parse(localStorage.getItem('gleam.notes.v1:' + id)) };
  });
  assert.notEqual(branchLayout.id, 'welcome');
  assert.deepEqual(branchLayout.layout, layout);
  assert.deepEqual(await rename.evaluate((el) => [el.value, el.selectionStart, el.selectionEnd]), [
    'Welcome 1',
    0,
    'Welcome 1'.length,
  ]);
  await page.keyboard.press('ArrowRight');
  await page.keyboard.insertText(' follow-up');
  await page.keyboard.press('Enter');
  await page.locator('.chatTitle[title="Welcome 1 follow-up"]').waitFor();
  await page.locator('.promptText [contenteditable=true]:focus').waitFor();
  await row.waitFor();
  await page.keyboard.press('ControlOrMeta+Backslash');
  await page.getByRole('button', { name: 'Show projects' }).waitFor();
  await page.locator('.promptText [contenteditable=true]').click();
  await page.keyboard.press('ControlOrMeta+Alt+b');
  await rename.waitFor();
  await page.keyboard.insertText('Another direction');
  await page.keyboard.press('Enter');
  await page.locator('.chatTitle[title="Another direction"]').waitFor();
  await page.locator('.promptText [contenteditable=true]:focus').waitFor();
  // Hold automatic reconnect while exercising the manual controls.
  const now = Date.now();
  await page.clock.install({ time: now });
  await page.clock.pauseAt(now + 60_000);
  const showError = () =>
    app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].webContents.send('codex-event', {
        error: 'This thread already has an active writer.',
        type: 'disconnected',
      });
    });
  await showError();
  const alert = page.locator('.globalError');
  await alert.waitFor();
  const header = await page.locator('.chat .top').boundingBox();
  assert((await alert.boundingBox()).y >= header.y + header.height);
  assert.equal(
    await alert.evaluate((el) => getComputedStyle(el).getPropertyValue('app-region')),
    'no-drag',
  );
  await alert.getByRole('button', { name: 'Dismiss' }).click();
  await alert.waitFor({ state: 'detached' });
  await showError();
  await alert.getByRole('button', { name: 'Reconnect' }).click();
  await alert.waitFor({ state: 'detached' });
  await row.waitFor();
  await showError();
  await alert.waitFor();
  await page.clock.fastForward(1000);
  await alert.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
  console.log(
    'Sidebar passed: combined menu, read state, hover actions, background work, collapsed groups and project limits.',
  );
} finally {
  await app?.close();
  await rm(dir, { force: true, recursive: true });
}
