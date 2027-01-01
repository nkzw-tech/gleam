import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  copyFile,
  mkdtemp,
  readFile,
  writeFile,
  mkdir,
  realpath,
  rm,
  symlink,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite-plus';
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
const report = join(data, 'reviews', 'report.html');
async function fixtures() {
  const sample = join(temp, 'latency');
  execFileSync(process.execPath, [
    join(root, 'dist/skills/report/scripts/create.mjs'),
    sample,
    'comparison',
  ]);
  await symlink(join(root, 'node_modules'), join(sample, 'node_modules'), 'dir');
  execFileSync(process.execPath, ['build.mjs'], { cwd: sample });
  await writeFile(report, await readFile(join(sample, 'report.html')));
  const mockup = join(data, 'reviews', 'mockup.html');
  const result = await build({
    build: {
      lib: { entry: join(root, 'scripts/mockup-fixture.tsx'), formats: ['iife'], name: 'Mockup' },
      write: false,
    },
    configFile: false,
    define: { 'process.env.NODE_ENV': '"production"' },
    logLevel: 'error',
    resolve: { dedupe: ['react', 'react-dom'] },
  });
  const { output } = Array.isArray(result) ? result[0] : result;
  const style = output.find((file) => file.fileName.endsWith('.css')).source;
  // Exercise the real tool size limit with the standalone Apollo bundle.
  const script = gzipSync(output.find((file) => file.type === 'chunk').code).toString('base64');
  const html = `<!doctype html><meta charset="utf-8"><meta name="nkzw-mockup-server" content="local"><title>Design review</title><style>body{margin:0}${style}</style><div id="root"></div><script>
    const bytes = Uint8Array.fromBase64('${script}');
    const source = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    new Response(source).text().then(text => {
      const script = document.createElement('script');
      script.textContent = text;
      document.body.append(script);
    });
  </script>`;
  assert(Buffer.byteLength(html) <= 2_000_000);
  await writeFile(mockup, html);
}
const env = {
  ...process.env,
  GLEAM_CODEX_BIN: join(root, 'codex/fixture.mjs'),
  GLEAM_DATA: data,
  GLEAM_TEST_PROJECT: project,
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
async function send(text, steer = false) {
  await prompt().click();
  await page.keyboard.insertText(text);
  await page.keyboard.press(steer ? 'Meta+Enter' : 'Enter');
  await page.waitForFunction(
    () => !document.querySelector('.promptText [contenteditable=true]').innerText.trim(),
  );
}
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
  await thumbnail.waitFor();
  assert((await thumbnail.boundingBox()).height <= 64);
  assert.equal(await prompt().locator('img').count(), 0);
  await btn('Remove Plan.md').click();
  assert.equal(await thumbnail.count(), 1);
  await btn('Remove Clipboard.png').click();
  await page.locator('.promptAttachments').waitFor({ state: 'detached' });
}
async function checkInlineWidth(preview) {
  const bounds = await preview.boundingBox();
  const messages = await page.locator('.messages').boundingBox();
  const chat = await page.locator('main.chat').boundingBox();
  const width = Math.max(messages.width, Math.min(1280, chat.width - 80));
  assert(
    Math.abs(bounds.width - width) < 1 &&
      Math.abs(bounds.x + bounds.width / 2 - messages.x - messages.width / 2) < 1,
    JSON.stringify({ bounds, chat, messages }),
  );
}
async function checkVideoOverlay(gallery) {
  await copyFile(join(root, 'site/public/details.mp4'), join(project, 'demo.mp4'));
  await send('[Watch demo](./demo.mp4)');
  await page.locator('.prose').getByRole('link', { name: 'Watch demo' }).click();
  const video = gallery.locator('video');
  await page.waitForFunction(() => document.querySelector('.chatImages video')?.readyState >= 1);
  const original = await video.elementHandle();
  await checkInlineWidth(gallery);
  await video.evaluate((el) => (el.currentTime = 1));
  await btn('Expand video').click();
  await checkImageOverlay(gallery);
  await btn('Close review').click();
  await btn('Expand video').waitFor();
  assert(await original.evaluate((el) => el.isConnected && el.currentTime >= 0.99));
  await btn('Close video preview').click();
}
async function checkImageOverlay(gallery) {
  await gallery.locator('.reviewHead').waitFor();
  const bounds = await gallery.boundingBox();
  const chat = await page.locator('main.chat').boundingBox();
  assert(
    bounds.width >= chat.width - 36 && bounds.height >= chat.height - 110,
    JSON.stringify({ bounds, chat }),
  );
}
async function checkFilmstrip(gallery) {
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('codex-event', {
      item: {
        id: 'colors',
        text: '[Blue](./old.svg) [Green](./new.svg)',
        turnId: 'colors',
        type: 'assistant',
      },
      threadId: 'welcome',
      type: 'item',
    });
  });
  await page.locator('.prose').getByRole('link', { exact: true, name: 'Blue' }).click();
  await gallery.getByRole('button', { name: 'Green' }).click();
  const photo = gallery.locator('.filmPhoto img[alt="Green"]');
  await photo.waitFor();
  await checkInlineWidth(gallery);
  await photo.locator('..').click();
  const frame = gallery.locator('.filmFrame');
  const position = () => frame.evaluate((el) => el.scrollTop);
  const start = await position();
  assert(start > 0);
  const box = await frame.boundingBox();
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  assert.equal(await position(), start);
  await page.mouse.down();
  await page.mouse.move(x, y - 40, { steps: 4 });
  await page.mouse.up();
  assert.equal(await position(), start + 40);
  await btn('Expand image').click();
  await checkImageOverlay(gallery);
  await btn('Back to chat').click();
  const scale = gallery.getByRole('spinbutton', { name: 'Image zoom' });
  assert.equal(await scale.getAttribute('aria-valuenow'), '300');
  await scale.press('Home');
  await frame.evaluate((el) =>
    el.dispatchEvent(new WheelEvent('wheel', { cancelable: true, ctrlKey: true, deltaY: -40 })),
  );
  await gallery.locator('[aria-valuenow="162"]').waitFor();
  await scale.press('Home');
  await btn('Close image preview').click();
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
  const item = (name) => page.getByRole('menuitem', { exact: true, name });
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
try {
  await fixtures();
  await launch();
  await shot('start');
  await app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler('folders');
    ipcMain.handle('folders', (_, prefix) =>
      ['~/Downloads', '~/Documents'].filter((path) => path.startsWith(prefix) && path !== prefix),
    );
  });
  await prompt().click();
  await checkPromptFiles();
  const placeholder = () => prompt().evaluate((el) => getComputedStyle(el, '::before').content);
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
  async function readEarlier() {
    await transcript.evaluate((el) => {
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
  const tab = (i) => page.getByRole('button', { exact: true, name: notes[i] });
  for (const i of [0, 1]) {
    await tab(i).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Pin to thread' }).click();
  }
  await tab(1).dragTo(tab(0));
  const pinOrder = () =>
    page
      .locator(
        '.fileTabGroup[data-pinned=true] button[aria-current], .fileTabGroup[data-pinned=true] button[draggable=true]',
      )
      .evaluateAll((list) => list.map((item) => item.getAttribute('aria-label')));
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
  for (const [name, color] of [
    ['old', 'blue'],
    ['new', 'green'],
  ]) {
    await writeFile(
      join(project, name + '.svg'),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="48" fill="' +
        color +
        '"/></svg>',
    );
  }
  await send('Compare screenshots');
  await page.locator('.prose').getByRole('link', { exact: true, name: 'After' }).click();
  const gallery = page.locator('.chatImages');
  const overview = gallery.locator('.zoomOverview');
  await overview.waitFor();
  await checkInlineWidth(gallery);
  const details = gallery.locator('figure img');
  const offsets = () => details.evaluateAll((images) => images.map((image) => image.style.left));
  const initial = await offsets();
  await overview.press('ArrowRight');
  const moved = await offsets();
  assert.equal(moved.length, 2);
  assert.equal(moved[0], moved[1]);
  assert.notEqual(moved[0], initial[0]);
  await gallery.getByLabel('After', { exact: true }).check();
  await gallery.getByAltText('After').waitFor();
  await gallery.getByLabel('Before', { exact: true }).check();
  await gallery.getByAltText('Before').waitFor();
  for (const mode of ['Split', 'Side by side']) {
    await btn('Compare screenshots').click();
    await page.getByText(mode, { exact: true }).last().click();
    await gallery
      .locator(mode === 'Split' ? '.nkzw-comparison-lens' : '.imageStage[data-mode="pair"]')
      .waitFor();
    await page.waitForFunction(() => {
      const imgs = document.querySelectorAll('.chatImages img');
      return imgs.length === 2 && Array.from(imgs).every((img) => img.naturalWidth > 0);
    });
  }
  await btn('Expand comparison').click();
  await checkImageOverlay(gallery);
  await gallery.getByRole('spinbutton').press('ArrowRight');
  await page.waitForFunction(
    () => document.querySelectorAll('.gallerySlide [data-zoom="true"]').length === 2,
  );
  await btn('Back to chat').click();
  await btn('Close image preview').click();
  await checkFilmstrip(gallery);
  await checkVideoOverlay(gallery);
  await send('Compare forecast');
  const chart = page.locator('.prose .metricChart').last();
  await chart.getByLabel('Wind', { exact: true }).first().check();
  await checkInlineWidth(chart.locator('..'));
  await chart.getByRole('button', { name: 'Saturday 6 km/h' }).click();
  await chart.getByText('Table', { exact: true }).click();
  await page.locator('.prose table').last().waitFor();
  await checkInlineWidth(chart.locator('..'));
  await chart.getByText('Chart', { exact: true }).click();
  async function changeAccent(color) {
    await btn('Settings').click();
    await page.locator('.nkzw-settings nav').getByText('Appearance').click();
    await page
      .getByRole('group', { name: 'Top accent' })
      .getByRole('button', { name: color })
      .click();
    await btn('Close settings').click();
  }
  await changeAccent('teal');
  await send('report');
  const frame = page.frameLocator('.artifactFrame iframe').first();
  await frame.locator('html[data-nkzw-accent=teal][data-gleam-accent-end=purple]').waitFor();
  const reportReply = page.locator('.message:has(> .artifact)').first();
  await reportReply.locator(':scope > .replyMenu').waitFor({ state: 'attached' });
  const reportParts = await reportReply
    .locator(':scope > :is(.prose, .artifact)')
    .evaluateAll((elements) =>
      elements.map((element) => {
        const { bottom, top } = element.getBoundingClientRect();
        return { bottom, top };
      }),
    );
  assert.equal(reportParts.length, 3);
  assert(
    reportParts[0].bottom < reportParts[1].top && reportParts[1].bottom < reportParts[2].top,
    JSON.stringify(reportParts),
  );
  await checkInlineWidth(page.locator('.artifact').first());
  await frame.getByRole('button', { exact: true, name: '10%' }).click();
  await changeAccent('pink');
  await frame.locator('html[data-nkzw-accent=pink]').waitFor();
  const recommendation = frame.getByText('A · Search directly to save 10 ms per search.', {
    exact: true,
  });
  await recommendation.waitFor();
  const normalComposer = await page.locator('.chat .compose').boundingBox();
  await page.locator('.artifact').first().getByText('Expand').click();
  await recommendation.waitFor();
  await shot('latency');
  const size = await page
    .locator('.artifactFrame[data-expanded="true"] iframe')
    .first()
    .boundingBox();
  const chatBounds = await page.locator('.chat[data-full="true"]').boundingBox();
  assert.equal(size.x, chatBounds.x);
  assert.equal(size.width, chatBounds.width);
  assert(size.height > 460, JSON.stringify(size));
  const composer = page.locator('.chat[data-full="true"] .compose');
  const resting = await composer.boundingBox();
  const gap = resting.y - (size.y + size.height);
  assert(gap >= 0 && gap <= 8, JSON.stringify({ gap, resting, size }));
  assert.equal(resting.width, normalComposer.width);
  assert.equal(resting.x, normalComposer.x);
  await prompt().click();
  await page.keyboard.insertText('First line\nSecond line\nThird line\nFourth line');
  await page.waitForFunction(
    (y) => document.querySelector('.compose').getBoundingClientRect().top < y - 30,
    resting.y,
  );
  const grown = await composer.boundingBox();
  assert.equal(grown.y + grown.height, resting.y + resting.height);
  assert.deepEqual(await page.locator('.artifactFrame iframe').first().boundingBox(), size);
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Backspace');
  assert.equal(await frame.locator('body').evaluate(() => typeof window.gleam), 'undefined');
  assert.equal(
    await frame
      .locator('body')
      .evaluate(async () => (await navigator.permissions.query({ name: 'clipboard-write' })).state),
    'denied',
  );
  await btn('Back to chat').click();
  {
    await send('mockup');
    await btn('Show report').click();
    await recommendation.waitFor();
    await page.locator('.artifact').first().getByText('Collapse').click();
    await page.locator('.artifactFrame iframe').first().waitFor({ state: 'hidden' });
    const marker = page.locator('[data-nkzw-marker]');
    await marker.waitFor();
    await marker.click();
    const dot = page.locator('.navEntry:has([title="Workspace"]) .choiceDot');
    await dot.waitFor();
    assert.ok(
      ['rgb(229, 170, 0)', 'rgb(255, 218, 86)'].includes(
        await dot
          .locator('.unreadDot')
          .evaluate((element) => getComputedStyle(element).backgroundColor),
      ),
    );
    await prompt().click();
    await page.keyboard.insertText('Follow up');
    await page.locator('.navButton[title="Archived example"]').click();
    await page.locator('.empty').waitFor();
    await dot.locator('.threadBadge[data-status="choices"]').waitFor();
    assert.equal(await dot.locator('.unreadDot').count(), 0);
    await dot.hover();
    await page.getByRole('button', { name: 'Archive Workspace' }).click({ trial: true });
    await dot.hover();
    await page.locator('.statusDetails').getByText('Open mockup').waitFor();
    await shot('choices-popover');
    await dot.click();
    await marker.waitFor();
    await dot.locator('.unreadDot').waitFor();
    await prompt().click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
    await page.mouse.move(18, 32);
    await dot.hover();
    await page.locator('.statusDetails').getByText('Mark as resolved').click();
    await dot.waitFor({ state: 'detached' });
    await marker.waitFor({ state: 'detached' });
    const reopen = async () => {
      await btn('Mockup actions').click();
      await page.getByText('Reopen review', { exact: true }).click();
      await dot.waitFor();
      await marker.waitFor();
    };
    // A branch can reopen an inherited dismissal without changing its parent.
    await page.locator('.chatTitle').click();
    const branch = page.getByRole('menuitem', { name: /^Branch chat/ });
    assert.equal(await branch.locator('kbd').innerText(), '⌘⌥B');
    await branch.click();
    await page.locator('.threadNameEdit:focus').waitFor();
    await page.keyboard.insertText('Review branch');
    await page.keyboard.press('Enter');
    await page.locator('.chatTitle[title="Review branch"]').waitFor();
    await btn('Mockup actions').click();
    await page.getByText('Reopen review', { exact: true }).click();
    await marker.waitFor();
    assert.equal(await dot.count(), 0);
    await page.locator('.chatTitle').click();
    await page.getByRole('menuitem', { exact: true, name: 'Archive chat' }).click();
    await page.locator('.navButton[title="Workspace"]').click();
    await page.locator('.chatTitle[title="Workspace"]').waitFor();
    await reopen();
    await prompt().fill('Implement the agreed design');
    await prompt().filter({ hasText: 'Implement the agreed design' }).press('Enter');
    await page.getByText('Applied the design.', { exact: true }).waitFor();
    await dot.waitFor({ state: 'detached' });
    await marker.waitFor({ state: 'detached' });
    const file = join(data, 'reviews', 'mockup.html');
    await writeFile(file, (await readFile(file, 'utf8')) + '<!-- revised -->');
    await dot.waitFor();
    await marker.waitFor();
    await dot.click();
    const preview = page.locator('.artifactFrame iframe').last();
    const mock = preview.contentFrame();
    await mock.locator('.mock-host').waitFor();
    await mock.locator('html[data-nkzw-accent=pink]').waitFor();
    await changeAccent('green');
    await mock.locator('html[data-nkzw-accent=green]').waitFor();
    await mock.locator('html').evaluate((el) => (el.dataset.nkzwAccent = 'orange'));
    await changeAccent('blue');
    assert.equal(await mock.locator('html').getAttribute('data-nkzw-accent'), 'orange');
    const bounds = await preview.boundingBox();
    assert(bounds.height >= 540);
    assert(bounds.width > (await page.locator('.messages').boundingBox()).width);
    assert(
      await mock.locator('html').evaluate((root) => root.scrollHeight <= root.clientHeight + 1),
    );
    await page
      .locator('.artifact')
      .filter({ hasText: 'mockup' })
      .last()
      .getByText('Expand')
      .click();
    await mock.getByRole('button', { name: 'Open A · Rows' }).first().click();
    await mock.getByRole('button', { name: 'Choose A · Rows' }).first().click();
    const apply = btn('Apply choices');
    await apply.waitFor();
    const action = await apply.elementHandle();
    const boundsBefore = await action.boundingBox();
    assert.equal(boundsBefore.width, 136);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await prompt().click();
    await page.keyboard.insertText('One more thing');
    await btn('Send').waitFor();
    await page.waitForFunction((el) => el.getBoundingClientRect().width === 32, action);
    await page.keyboard.press('Meta+a');
    await page.keyboard.press('Backspace');
    await apply.waitFor();
    await page.waitForFunction((el) => el.getBoundingClientRect().width === 136, action);
    assert.deepEqual(await action.boundingBox(), boundsBefore);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('.choiceDot[aria-label*="One choice left"]').waitFor();
    await shot('inline');
    assert.equal(
      JSON.parse(await readFile(join(data, 'reviews', 'mockup.decisions.json'), 'utf8'))
        .decisions[0].choice,
      'rows',
    );
    assert.equal(await marker.count(), 1);
    await mock.getByText('Next', { exact: true }).click();
    await mock.getByRole('button', { name: 'Choose A · Rows' }).first().click();
    await marker.waitFor({ state: 'detached' });
    await dot.waitFor({ state: 'detached' });
    await shot('decided');
    await btn('Apply choices').click();
    await page
      .getByText('Received: Apply my mockup choices and address my comments.', { exact: true })
      .waitFor();
  }
  // Remounting an inline mockup grows the transcript after the first paint.
  await readEarlier();
  await page.locator('.navButton[title="Archived example"]').click();
  await page.locator('.empty').waitFor();
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send('codex-event', {
      item: { id: 'result', text: 'The video is ready.', turnId: 'result', type: 'assistant' },
      threadId: 'welcome',
      type: 'item',
    });
  });
  await page.locator('.navButton[title="Workspace"]').click();
  await page.getByText('The video is ready.').waitFor();
  await page.locator('.artifactFrame iframe').last().waitFor();
  await expectLatest();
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
  for (const [name, url] of [
    ['GitHub', 'https://github.com/nkzw-tech'],
    ['Preview the app', 'http://localhost:5173/'],
    ['Timeline', 'http://127.0.0.1:4189/'],
    ['Local notes', '/tmp/README.MD#intro'],
    ['Source file', './src/App.tsx:12:3'],
    ['Public', 'https://localhost.example.org/README.md'],
  ]) {
    await send('[' + name + '](' + url + ')');
    await page.locator('.prose').getByRole('link', { exact: true, name }).waitFor();
  }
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
  assert.deepEqual(errors, []);
  console.log(
    'Electron smoke passed: settings, archive, rename, queue, edit, steer, questions, agents, notes, interactive report, saved mockup choices, draft recovery, chat links and quotes',
  );
} catch (error) {
  if (page) {
    console.error(error);
    console.error((await page.locator('body').innerText()).slice(-600));
    await shot('error');
  }
  throw error;
} finally {
  await app?.close().catch(() => {});
  await rm(temp, { force: true, recursive: true });
}
