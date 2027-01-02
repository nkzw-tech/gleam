import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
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
  runChat,
  send,
  shot,
} from './chat-fixture.mjs';
const item = (name) => page.getByRole('menuitem', { exact: true, name });
const placeholder = () => prompt().evaluate((el) => getComputedStyle(el, '::before').content);
const tab = (i) => page.getByRole('button', { exact: true, name: notes[i] });
const pinOrder = () =>
  page
    .locator(
      '.fileTabGroup[data-pinned=true] button[aria-current], .fileTabGroup[data-pinned=true] button[draggable=true]',
    )
    .evaluateAll((list) => list.map((item) => item.getAttribute('aria-label')));
async function checkPromptFiles() {
  // Use a real File with an OS path for the drop and an in-memory bitmap for paste.
  const input = await page.evaluateHandle(() => {
    const file = document.createElement('input');
    file.type = 'file';
    return file;
  });
  await input.setInputFiles(note);
  await prompt().evaluate((el, field) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(field.files[0]);
    for (const type of ['dragover', 'drop']) {
      el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer }));
    }
  }, input);
  await input.dispose();
  await btn('Remove Plan.md').waitFor();
  await prompt().evaluate(async (el) => {
    const canvas = document.createElement('canvas');
    canvas.width = 1024;
    canvas.height = 2600;
    const bitmap = await new Promise((resolve) => canvas.toBlob(resolve));
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File([bitmap], 'image.png', { type: 'image/png' }));
    clipboardData.setData('text/html', '<img src="file:///missing.png" height="2600">');
    el.dispatchEvent(
      new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
    );
  });
  const thumbnail = page.locator('.promptImage img');
  // The attachment is ready before macOS finishes generating its first
  // Quick Look thumbnail on a fresh runner. Check both stages independently.
  await btn('Remove Clipboard.png').waitFor();
  await thumbnail.waitFor({ timeout: 15_000 });
  await thumbnail.evaluate((image) => image.decode());
  assert((await thumbnail.boundingBox()).height <= 64);
  assert.equal(await prompt().locator('img').count(), 0);
  await btn('Remove Plan.md').click();
  assert.equal(await thumbnail.count(), 1);
  await btn('Remove Clipboard.png').click();
  await page.locator('.promptAttachments').waitFor({ state: 'detached' });
}
async function checkChatClipboard() {
  // Check Electron's real policy before substituting the user's system clipboard.
  assert.equal(
    await page.evaluate(
      async () => (await navigator.permissions.query({ name: 'clipboard-write' })).state,
    ),
    'granted',
  );
  assert.equal(
    await page.evaluate(
      async () => (await navigator.permissions.query({ name: 'clipboard-read' })).state,
    ),
    'denied',
  );
  await app.evaluate(({ ipcMain }) => {
    globalThis.opened = [];
    globalThis.locations = [];
    ipcMain.removeHandler('openFolder');
    ipcMain.handle('openFolder', (_event, path) => globalThis.locations.push(path));
    ipcMain.removeHandler('open');
    ipcMain.handle('open', (_event, href, cwd) => {
      globalThis.opened.push({ cwd, href });
    });
  });
  await page.evaluate(() => {
    window.copies = [];
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copies.push(text);
        },
      },
    });
  });
  const url = 'https://example.org/a%20b?c=2&d=3#hash';
  await send(`[Guide](${url})`);
  await page.locator('.prose').getByRole('link', { name: 'Guide' }).click({ button: 'right' });
  await item('Copy link').click();
  await page.locator('.linkFeedback', { hasText: 'Copied' }).waitFor();
  await page
    .locator('.mine')
    .getByRole('link', { name: 'Guide' })
    .click({ modifiers: ['Shift'] });
  const href = './docs/My%20File.md:3:2';
  await send(`[Readme](${href})`);
  const reply = page.locator('.prose').getByRole('link', { name: 'Readme' });
  await reply.waitFor();
  await page.locator('.mine').getByRole('link', { name: 'Readme' }).click({ button: 'right' });
  await item('Copy path').click();
  await page.waitForFunction(() => window.copies.length === 3);
  assert.deepEqual(await page.evaluate(() => window.copies), [
    url,
    url,
    join(project, 'docs', 'My File.md'),
  ]);
  assert.deepEqual(await app.evaluate(() => globalThis.opened), []);
  const location = page.getByRole('group', { name: 'File location' });
  await reply.hover();
  await location.getByText('My File.md').waitFor();
  await location.getByRole('button', { name: 'Open folder docs' }).click();
  await location.waitFor({ state: 'hidden' });
  await page.locator('.mine').getByRole('link', { name: 'Readme' }).hover();
  await location.getByRole('button', { name: 'Show in folder' }).click();
  assert.deepEqual(await app.evaluate(() => globalThis.locations), [
    join(project, 'docs'),
    join(project, 'docs', 'My File.md'),
  ]);
  await reply.press('Shift+F10');
  await item('Open').click();
  assert.deepEqual(await app.evaluate(() => globalThis.opened), [
    { cwd: project, href: decodeURIComponent(href) },
  ]);

  const body =
    'An **important** [reference](https://example.org/guide).\n\nKeep `npm run build` in the plan.';
  await prompt().click();
  await prompt().evaluate(
    (el, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', text);
      el.dispatchEvent(
        new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }),
      );
    },
    'Review this\n\n' + body.replaceAll(/^/gm, '> ') + '\n\nWhat do you think?',
  );
  await page.keyboard.press('Enter');
  for (const selector of ['.prose', '.mine']) {
    const quote = page.locator(selector + ' blockquote').last();
    const copy = quote.getByRole('button', { name: 'Copy quote as Markdown' });
    await copy.click();
    await quote.getByRole('button', { name: 'Copied' }).waitFor();
  }
  assert.deepEqual(await page.evaluate(() => window.copies.slice(3)), [body, body]);
  const actions = page.locator('.replyMenu').last();
  const pinned = await actions.evaluate((button) => {
    const scroll = button.closest('.scroll');
    const prose = button.parentElement.querySelector('.prose');
    const before = scroll.scrollTop;
    const top = scroll.getBoundingClientRect().top;
    prose.style.minHeight = scroll.clientHeight * 2 + 'px';
    scroll.scrollTop += prose.getBoundingClientRect().top - top + 120;
    const offset = button.getBoundingClientRect().top - top;
    prose.style.removeProperty('min-height');
    scroll.scrollTop = before;
    return offset;
  });
  assert(Math.abs(pinned - 8) < 1, 'Reply actions stay visible while reading a long reply');
  const trigger = await actions.elementHandle();
  await page.mouse.move(0, 0);
  await page.waitForFunction((el) => getComputedStyle(el).opacity === '0', trigger);
  await page.locator('.prose').last().hover();
  await page.waitForFunction((el) => {
    const opacity = Number(getComputedStyle(el).opacity);
    return opacity >= 0.17 && opacity < 0.5;
  }, trigger);
  await actions.hover();
  await page.waitForFunction((el) => getComputedStyle(el).opacity === '1', trigger);
  await actions.click();
  await item('Copy as Markdown').click();
  await page.waitForFunction(() => window.copies.length === 6);
  assert.equal(
    await page.evaluate(() => window.copies[5]),
    'Received: Review this\n\n' +
      body.replaceAll(/^/gm, '> ').replaceAll('> \n', '>\n') +
      '\n\nWhat do you think?',
  );
  await actions.click();
  await item('Ask about this').click();
  const tags = page.locator('.promptReferences [data-tag]');
  await tags.first().waitFor();
  await actions.click();
  await item('Ask about this').click();
  assert.equal(await tags.count(), 1);
  await page.locator('.replyMenu').nth(-2).click();
  await item('Ask about this').click();
  await tags.nth(1).waitFor();
  assert.equal(await tags.count(), 2);
  await btn('Remove Received: Review this').click();
  await tags.nth(1).waitFor({ state: 'detached' });
  assert.equal(await tags.count(), 1);
  await tags.locator('button').click();
  await page.locator('.promptReferences').waitFor({ state: 'detached' });
  await page.locator('.promptText [contenteditable=true]:focus').waitFor();
}
await runChat(async () => {
  await shot('start');
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('folders');
    ipcMain.handle('folders', (_, prefix) =>
      ['~/Downloads', '~/Documents'].filter((path) => path.startsWith(prefix) && path !== prefix),
    );
  });
  await prompt().click();
  await checkPromptFiles();
  const hint = await placeholder();
  assert.match(hint, /next idea/);
  await page.keyboard.type('* ');
  await prompt().locator('li').waitFor();
  assert.equal(await placeholder(), 'none');
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  assert.equal(await placeholder(), hint);
  await page.keyboard.type('>');
  await prompt().locator('blockquote').waitFor();
  assert.equal(await placeholder(), 'none');
  await page.keyboard.type(' Quoted');
  assert.equal(await prompt().locator('blockquote').innerText(), 'Quoted');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('a > b');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.type('>Next');
  assert.deepEqual(await prompt().locator('blockquote').allTextContents(), ['Quoted', 'Next']);
  assert.equal(
    await page.evaluate(() => JSON.parse(localStorage.getItem('gleam:draft:welcome'))),
    '> Quoted\n\na > b\n\n> Next',
  );
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  await page.keyboard.insertText('Save in ~/D');
  await page.locator('.folderHint').waitFor();
  await page.keyboard.insertText(' please');
  for (let i = 0; i < ' please'.length; i++) {
    await page.keyboard.press('ArrowLeft');
  }
  const suggestion = page.getByRole('option', { name: /Downloads/ });
  await suggestion.waitFor();
  assert.equal(await prompt().innerText(), 'Save in ~/D please');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Tab');
  await page.waitForFunction(
    () =>
      document.querySelector('.promptText [contenteditable=true]').innerText ===
      'Save in ~/Documents please',
  );
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  const outline = page.getByRole('navigation', { name: 'Your messages' });
  const rail = outline.locator('.nkzw-contents-rail');
  await rail.hover();
  await outline.locator('[aria-current]').filter({ hasText: 'Hello' }).waitFor();
  assert.equal(await page.locator('.mine').count(), 30);
  await outline.getByRole('button', { exact: true, name: 'Question 0' }).click();
  await outline.locator('[aria-current]').filter({ hasText: 'Question 0' }).waitFor();
  assert.equal(await page.locator('.mine').first().innerText(), 'Question 0');
  await page.keyboard.press('Escape');
  await btn('Return to latest').click();
  await rail.hover();
  await outline.locator('[aria-current]').filter({ hasText: 'Hello' }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.groupEntry .navButton').filter({ hasText: 'Example' }).click();
  await btn('Settings').click();
  await page.locator('.nkzw-settings nav').getByText('Agents').click();
  await page.getByText('Allow per-chat overrides', { exact: true }).click();
  await page.getByText('1.5× speed', { exact: true }).click();
  await shot('models');
  await page.locator('.nkzw-settings nav').getByText('Projects').click();
  const searchArchive = page.getByRole('searchbox', { name: 'Search archived chats' });
  await btn('Restore Archived example').waitFor();
  await searchArchive.fill('DRAFT');
  await btn('Restore Archived example').waitFor({ state: 'hidden' });
  await btn('Delete Old draft').click();
  await page.getByText('No matching chats').waitFor();
  await searchArchive.fill('');
  await btn('Restore Archived example').click();
  await page.getByText('No archived chats').waitFor();
  await page.locator('.nkzw-settings nav').getByText('Agents').click();
  await page.locator('.nkzw-settings nav').getByText('Projects').click();
  await page.getByText('No archived chats').waitFor();
  await btn('Close settings').click();
  await page.locator('.navButton[title="Archived example"]').waitFor();
  await page.locator('.chatTitle').filter({ hasText: 'Welcome' }).waitFor();
  await btn('Chat model').click();
  await page.getByRole('slider', { name: 'Reasoning effort' }).press('ArrowRight');
  await page.keyboard.press('Escape');
  await page.locator('.threadModelCard').waitFor({ state: 'detached' });
  await page.keyboard.press('Meta+Alt+r');
  const field = page.getByRole('textbox', { name: 'Chat name' });
  await field.fill('Workspace');
  await field.press('Enter');
  await page.locator('.chatTitle').filter({ hasText: 'Workspace' }).waitFor();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const transcript = page.locator('.scroll');
  await readEarlier();
  // Fill multiple lines so clearing the composer and inserting the prompt both resize the chat.
  const longPrompt =
    'Wait for steer: ' + 'Check the async actions in the examples. '.repeat(12).trim();
  const watchOutline = await outline.evaluateHandle((nav) => {
    const samples = [];
    const observer = new MutationObserver(() => {
      samples.push(
        [
          nav.style.getPropertyValue('--nkzw-contents-count'),
          nav.style.getPropertyValue('--nkzw-contents-index'),
        ].map(Number),
      );
    });
    observer.observe(nav, { attributeFilter: ['style'], attributes: true });
    return { observer, samples };
  });
  await send(longPrompt);
  await page.locator('.mine').last().filter({ hasText: longPrompt }).waitFor();
  const thinking = page.locator('.thinking .nkzw-text-shimmer');
  await thinking.waitFor();
  await page.waitForFunction(
    () => !JSON.parse(localStorage.getItem('gleam:outbox:welcome') ?? '[]').length,
  );
  await expectLatest();
  const indices = await watchOutline.evaluate(({ observer, samples }) => {
    observer.disconnect();
    return samples;
  });
  assert(
    indices.length && indices.every(([count, index]) => index === count - 1),
    JSON.stringify(indices),
  );
  await watchOutline.dispose();
  assert(
    await thinking.evaluate(
      (el) =>
        getComputedStyle(el).color === 'rgba(0, 0, 0, 0)' &&
        el.getAnimations().length > 0 &&
        el.clientWidth < 120,
    ),
  );
  await page.emulateMedia({ reducedMotion: 'reduce' });
  assert(
    await thinking.evaluate(
      (el) => getComputedStyle(el).color !== 'rgba(0, 0, 0, 0)' && !el.getAnimations().length,
    ),
  );
  await readEarlier();
  await send('Another request');
  await expectLatest();
  await send('An extra request');
  await page.locator('.queuedCard').nth(1).waitFor();
  await shot('queue');
  await prompt().click();
  await page.keyboard.press('ArrowUp');
  await prompt().filter({ hasText: 'An extra request' }).waitFor();
  await page.locator('.queuedCard').nth(1).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.queuedCard').count(), 1);
  await page.keyboard.press('Enter');
  await page.locator('.queuedCard').nth(1).waitFor();
  await prompt().click();
  await page.keyboard.insertText('Unsent draft');
  await page.keyboard.press('ArrowUp');
  assert.equal(await page.locator('.queuedCard').count(), 2);
  await btn('Edit queued message').click();
  await page.locator('.queuedCard').nth(1).waitFor({ state: 'detached' });
  assert.equal(await page.locator('.queuedCard').count(), 1);
  await prompt().filter({ hasText: 'Another request' }).waitFor();
  await page.keyboard.press('Meta+Enter');
  await page.getByText('Received: An extra request', { exact: true }).waitFor();
  await expectLatest();
  await prompt().filter({ hasText: 'Unsent draft' }).waitFor();
  await prompt().click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  await send('activity');
  const activity = page.locator('.activity').last();
  await activity
    .locator('summary [data-variant="slide"] .nkzw-number-text')
    .filter({ hasText: /^3$/ })
    .waitFor({ state: 'attached' });
  const failure = page.getByText('Error: Check failed', { exact: true });
  assert.equal(await failure.count(), 0);
  await activity.locator('summary').click();
  await failure.waitFor();
  await activity.getByText('Exit 1').waitFor();
  await activity.locator('code span[style*="--hls-light"]').first().waitFor();
  assert.deepEqual(await activity.locator('code').allTextContents(), [
    'git status --short',
    'rg -n "activity" src/Chat.tsx',
    'pnpm exec vp check',
  ]);
  assert.equal(await activity.evaluate((el) => getComputedStyle(el).borderTopWidth), '0px');
  await activity.getByText('git status --short').first().click();
  const output = activity.locator('.actionInspector pre');
  await output.waitFor();
  assert.equal(await output.innerText(), 'Saved command output\n[hidden]');
  await activity.locator('.actionTarget').first().click();
  await output.waitFor({ state: 'detached' });
  await activity.locator('summary').press('Enter');
  await activity.locator('code').first().waitFor({ state: 'hidden' });
  await failure.waitFor({ state: 'detached' });
  await send('single failure');
  const single = page.locator('.activity summary').filter({ hasText: /^1 action$/ });
  await single.waitFor();
  assert.equal(await failure.count(), 0);
  await single.click();
  await failure.waitFor();
  await single.click();
  await failure.waitFor({ state: 'detached' });
  const notice = page.locator('.activity summary').filter({ hasText: 'Agent notice' });
  await notice.waitFor();
  const warning = page.getByText('Using cached results', { exact: true });
  assert.equal(await warning.isVisible(), false);
  await notice.click();
  await warning.waitFor();
  await send('ask');
  const badge = page.locator('.navEntry [aria-label="Needs input"] .threadBadge');
  await badge.waitFor();
  assert.equal(await badge.innerText(), 'Reply');
  assert.equal(
    await badge.locator('.nkzw-text-shimmer').evaluate((el) => getComputedStyle(el).animationName),
    'none',
  );
  await page.getByText('Yes', { exact: true }).click();
  await btn('Send answer').click();
  await page.getByText('Answer: Yes', { exact: true }).waitFor();
  await badge.waitFor({ state: 'detached' });
  await send('ask');
  await btn('Dismiss question').click();
  await page.getByText('Question skipped', { exact: true }).waitFor();
  await badge.waitFor({ state: 'detached' });
  await send('side questions');
  const panel = page.locator('.dock .questionPanel');
  await panel.getByText('1 of 2').waitFor();
  assert(await panel.getByRole('radio').first().isChecked());
  await prompt().click();
  await page.keyboard.insertText('Keep my draft');
  await panel.getByText('Run the full suite').click();
  await btn('Next').click();
  assert(await btn('Send answers').isDisabled());
  await panel.getByPlaceholder('Your answer').fill('Checks.md');
  await readEarlier();
  await page.locator('.navButton[title="Archived example"]').click();
  await panel.waitFor({ state: 'detached' });
  await badge.waitFor();
  await page.locator('.navButton[title="Workspace"]').click();
  await panel.getByText('2 of 2').waitFor();
  await btn('Return to latest').waitFor();
  assert(Math.abs((await transcript.evaluate((el) => el.scrollTop)) - 250) < 2);
  assert.equal(await panel.getByPlaceholder('Your answer').inputValue(), 'Checks.md');
  await btn('Previous question').click();
  assert(await panel.getByRole('radio').first().isChecked());
  await panel.getByPlaceholder('Or type your own answer').fill('Run lint');
  assert(!(await panel.getByRole('radio').first().isChecked()));
  await btn('Next').click();
  assert.equal(await panel.getByPlaceholder('Your answer').inputValue(), 'Checks.md');
  await panel.getByPlaceholder('Your answer').press('Enter');
  await page.getByText('Answers: Run lint / Checks.md', { exact: true }).waitFor();
  await panel.waitFor({ state: 'detached' });
  assert.equal(await prompt().innerText(), 'Keep my draft');
  await prompt().click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  await send('agents');
  await page.locator('.agentTrigger[aria-description="0 of 1 working"]').waitFor();
  assert.deepEqual(await btn('Subagents').locator('.nkzw-number-text').allTextContents(), [
    '0',
    '1',
  ]);
  await btn('Subagents').click();
  assert.equal(await page.locator('.messages .agentRow').count(), 0);
  await page.locator('.agentRow').filter({ hasText: 'Completed' }).click();
  await page.locator('.agentDetailTitle').filter({ hasText: 'Scout' }).waitFor();
  await btn('Back to subagents').click();
  await page.locator('.agentList').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('.agentGroup').waitFor({ state: 'hidden' });
  await btn('Open notes').click();
  await btn('Open Markdown file').click();
  await page.getByText('Release plan', { exact: true }).first().waitFor();
  for (const selector of ['.ProseMirror', '.cm-content']) {
    const content = page.locator('.notePaper ' + selector);
    await content.waitFor();
    const paper = await page.locator('.notePaper').boundingBox();
    assert((await content.boundingBox()).height >= paper.height - 1);
    await page.mouse.click(paper.x + 30, paper.y + paper.height - 30);
    await page.locator('.notePaper [contenteditable=true]:focus').waitFor();
    await btn(selector === '.ProseMirror' ? 'Markdown source' : 'Document').click();
  }
  for (const i of [0, 1]) {
    await tab(i).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Pin to thread' }).click();
  }
  await tab(1).dragTo(tab(0));
  assert.deepEqual(await pinOrder(), [notes[1], notes[0]]);
  await btn('Hide notes').click();
  await btn('Open notes').click();
  await tab(0).waitFor();
  assert.deepEqual(await pinOrder(), [notes[1], notes[0]]);
  await shot('notes');
  await tab(0).click();
  await page.locator('.notePaper .ProseMirror').waitFor();
  await prompt().click();
  await page.keyboard.insertText('Record the intro.');
  await page.keyboard.press('Meta+Alt+ArrowRight');
  await page.locator('.notePaper').getByText('Record the intro.', { exact: true }).waitFor();
  assert.equal((await prompt().innerText()).trim(), '');
  assert.equal(
    await readFile(note, 'utf8'),
    '# Release plan\n\nRecord the intro.\n\nReview the latest changes.',
  );
  await btn('Settings').click();
  const sections = page.locator('.nkzw-settings nav');
  await sections.getByText('Shortcuts').click();
  await btn('Record shortcut for Move draft to pinned note').click();
  await page.keyboard.press('Meta+p');
  await btn('Confirm shortcut').click();
  await page.getByText(/Already assigned/).waitFor();
  await page.keyboard.press('Meta+Alt+g');
  await btn('Confirm shortcut').click();
  await sections.getByText('Chat', { exact: true }).click();
  await page.getByRole('radio', { name: 'Append' }).click();
  await btn('Close settings').click();
  await btn('Hide notes').waitFor();
  await page.keyboard.press('Meta+Alt+n');
  await btn('Open notes').waitFor();
  await prompt().click();
  await page.keyboard.insertText('Review the ending.');
  await page.keyboard.press('Meta+Alt+g');
  await page.waitForFunction(
    () => !document.querySelector('.promptText [contenteditable=true]')?.innerText.trim(),
  );
  assert((await readFile(note, 'utf8')).endsWith('latest changes.\n\nReview the ending.\n'));
  assert.equal(await readFile(notes[1], 'utf8'), '# Checklist');
  await prompt().click();
  await send('Reject after acceptance');
  await page.getByText('Provider unavailable').first().waitFor();
  const blocker = page.getByRole('button', { name: 'Blocked · Provider unavailable' });
  await blocker.waitFor();
  await blocker.hover();
  await page.locator('.statusDetails').getByText('Provider unavailable').waitFor();
  await shot('blocked-popover');
  await page.locator('.statusDetails').getByText('Dismiss').click();
  await blocker.waitFor({ state: 'detached' });
  // The response failed, but Codex already recorded the prompt.
  assert.equal(await btn('Restore message').count(), 0);
  assert.equal(
    await page.locator('.mine').filter({ hasText: 'Reject after acceptance' }).count(),
    1,
  );
  await send('Reject before acceptance');
  const echo = page.locator('.mine').filter({ hasText: 'Reject before acceptance' });
  await echo.waitFor();
  await expectLatest();
  await page.keyboard.insertText('Newer draft');
  await prompt().filter({ hasText: 'Newer draft' }).waitFor();
  await writeFile(env.GLEAM_TEST_REJECTION_GATE, 'reject');
  await page.getByText('Submission refused').waitFor();
  await echo.waitFor({ state: 'detached' });
  assert.equal((await prompt().innerText()).trim(), 'Newer draft');
  await btn('Restore message').waitFor();
  await app.close();
  await launch();
  await btn('Restore message').click();
  assert.equal((await prompt().innerText()).trim(), 'Reject before acceptance');
  await btn('Restore draft').click();
  assert.equal((await prompt().innerText()).trim(), 'Newer draft');
  await prompt().click();
  await page.keyboard.press('Meta+a');
  await page.keyboard.insertText('Draft across restarts');
  await app.close();
  await launch();
  await prompt().filter({ hasText: 'Draft across restarts' }).waitFor();
  await page.keyboard.press('Meta+n');
  await page.locator('.empty').waitFor();
  await prompt().click();
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await shot('empty-dark');
  await page.keyboard.insertText('Before first turn');
  await app.close();
  await launch();
  await prompt().filter({ hasText: 'Before first turn' }).waitFor();
  await prompt().click();
  await page.keyboard.press('Enter');
  await page.getByText('Received: Before first turn', { exact: true }).waitFor();
  await checkChatClipboard();
  const links = [
    ['GitHub', 'https://github.com/nkzw-tech'],
    ['Preview the app', 'http://localhost:5173/'],
    ['Timeline', 'http://127.0.0.1:4189/'],
    ['Local notes', '/tmp/README.MD#intro'],
    ['Source file', './src/App.tsx:12:3'],
    ['Public', 'https://localhost.example.org/README.md'],
  ];
  // The editor recognizes Markdown links as each closing parenthesis is typed.
  await prompt().click();
  for (const [name, url] of links) {
    await page.keyboard.insertText('[' + name + '](' + url + ')');
    await page.keyboard.press('Space');
  }
  await prompt().press('Enter');
  for (const selector of ['.mine', '.prose']) {
    const message = page.locator(selector);
    for (const name of ['Preview the app', 'Timeline', 'Local notes', 'Source file']) {
      await message.getByRole('link', { exact: true, name }).locator('svg.domainIcon').waitFor();
    }
    const external = message.getByRole('link', { exact: true, name: 'Public' });
    await external.waitFor();
    assert.equal(await external.locator('svg.domainIcon').count(), 0);
    const link = message.getByRole('link', { name: 'GitHub' });
    assert(
      await link.locator('svg.domainIcon').evaluate((icon) => {
        const range = document.createRange();
        range.selectNodeContents(icon.parentElement.firstChild);
        return icon.getBoundingClientRect().right < range.getBoundingClientRect().left;
      }),
    );
    await link.hover();
    assert.equal(await link.evaluate((el) => getComputedStyle(el).textDecorationLine), 'underline');
  }
  for (const mode of ['inline', 'card', 'workspace']) {
    await writeFile(
      join(data, 'reviews', mode + '.html'),
      `<!doctype html><meta name="gleam-presentation" content="${mode}"><style>body{margin:0;height:116px}</style><button onclick="document.body.style.height='271px';this.textContent='Changed'">Change</button>`,
    );
    await send(mode);
    const frame = page.locator('iframe[title="' + mode + '"]');
    if (mode === 'inline') {
      await frame.contentFrame().getByText('Change').waitFor();
      await page.waitForFunction(
        () => document.querySelector('.inlineVisual iframe')?.clientHeight === 116,
      );
      await frame.contentFrame().getByText('Change').click();
      await page.waitForFunction(
        () => document.querySelector('.inlineVisual iframe')?.clientHeight === 271,
      );
    } else {
      const card = page.locator('.artifact').filter({ has: page.getByText(mode, { exact: true }) });
      const expand = card.getByText('Expand');
      await expand.waitFor();
      if (mode === 'workspace') {
        assert.equal(await frame.count(), 0);
      } else {
        await frame.waitFor();
      }
      await expand.click();
      // The embedded surface can still be moving under the pointer as it expands.
      const preview = frame.contentFrame();
      await preview.getByRole('button', { exact: true, name: 'Change' }).press('Enter');
      await preview.getByRole('button', { name: 'Changed' }).waitFor();
      await btn('Back to chat').click();
      if (mode === 'workspace') {
        await frame.waitFor({ state: 'hidden' });
        await expand.click();
        await preview.getByRole('button', { name: 'Changed' }).waitFor();
        await btn('Back to chat').click();
      }
    }
  }

  console.log(
    'Composer, settings, queue, questions, notes, draft recovery, links and quotes passed.',
  );
});
