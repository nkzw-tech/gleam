import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFile, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { build } from 'vite-plus';
import {
  btn,
  data,
  expectLatest,
  page,
  project,
  prompt,
  readEarlier,
  root,
  runChat,
  send,
  shot,
  temp,
} from './chat-fixture.mjs';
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
  await page.evaluate(() =>
    window.gleam.codex('send', {
      text: '[Blue](./old.svg) [Green](./new.svg)',
      threadId: 'welcome',
    }),
  );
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

async function changeAccent(color) {
  await btn('Settings').click();
  await page.locator('.nkzw-settings nav').getByText('Appearance').click();
  await page
    .getByRole('group', { name: 'Top accent' })
    .getByRole('button', { name: color })
    .click();
  await btn('Close settings').click();
}
const choices = async () =>
  JSON.parse(await readFile(join(data, 'reviews', 'mockup.decisions.json'), 'utf8')).decisions.map(
    ({ choice }) => choice,
  );
await runChat(async () => {
  await fixtures();
  await page.locator('.chatTitle').filter({ hasText: 'Welcome' }).waitFor();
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
    const dot = page.locator('.navEntry:has([title="Welcome"]) .choiceDot');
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
    await page.locator('.navButton[title="Sibling 0"]').click();
    await page.locator('.empty').waitFor();
    await dot.locator('.threadBadge[data-status="choices"]').waitFor();
    assert.equal(await dot.locator('.unreadDot').count(), 0);
    await dot.hover();
    await page.getByRole('button', { name: 'Archive Welcome' }).click({ trial: true });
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
    await page.locator('.navButton[title="Welcome"]').click();
    await page.locator('.chatTitle[title="Welcome"]').waitFor();
    await reopen();
    await send('Implement the agreed design');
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
    assert.equal((await choices())[0], 'rows');
    assert.equal(await marker.count(), 1);
    await mock.getByText('Next', { exact: true }).click();
    await mock.getByRole('radio', { name: 'B · Cards' }).click();
    await mock.getByRole('button', { name: 'Choose B · Cards' }).first().click();
    await marker.waitFor({ state: 'detached' });
    await dot.waitFor({ state: 'detached' });
    assert.deepEqual(await choices(), ['rows', 'cards']);
    await shot('decided');
    await btn('Apply choices').click();
    await page
      .getByText('Received: Apply my mockup choices and address my comments.', { exact: true })
      .waitFor();
  }
  // Remounting an inline mockup grows the transcript after the first paint.
  await readEarlier();
  await page.locator('.navButton[title="Sibling 0"]').click();
  await page.locator('.empty').waitFor();
  await page.evaluate(() =>
    window.gleam.codex('send', { text: 'The video is ready.', threadId: 'welcome' }),
  );
  await page.locator('.navEntry:has([title="Welcome"]) .unreadDot').waitFor();
  await page.locator('.navButton[title="Welcome"]').click();
  await page.getByText('Received: The video is ready.', { exact: true }).waitFor();
  await page.locator('.artifactFrame iframe').last().waitFor();
  await expectLatest();

  console.log('Media, reports, mockup choices, branching and transcript restoration passed.');
});
