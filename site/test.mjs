import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
const engine = process.argv[2] === 'webkit' ? webkit : chromium;
const origin = process.env.SITE_URL || 'http://127.0.0.1:4617';
await Promise.all(
  ['/', '/setup', '/guide'].map(async (path) => {
    const response = await fetch(origin + path);
    assert(response.ok, path + ' returned ' + response.status);
    const html = await response.text();
    assert.match(html, /<h1[ >]/, path);
    assert.match(html, /gleam.nakazawa.tech\/og.png/);
  }),
);
const browser = await engine.launch();
async function checkTour(width) {
  const page = await browser.newPage({
    colorScheme: width === 390 ? 'dark' : 'light',
    reducedMotion: 'reduce',
    viewport: { height: 870, width },
  });
  try {
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(origin);
    assert.equal(await page.locator('header a[href*="#"][aria-current="page"]').count(), 0);
    async function thread(name) {
      if (width === 390) {
        await page.getByRole('button', { exact: true, name: 'Threads' }).click();
      }
      await page.locator('.desk aside').getByText(name, { exact: true }).click();
    }
    async function assertInlineWidth(selector) {
      await page.locator(selector).first().waitFor();
      const room = await page.locator('.room').boundingBox();
      const turn = await page.locator('.turn').boundingBox();
      const preview = await page.locator(selector).first().boundingBox();
      assert(Math.abs(preview.width - Math.max(turn.width, Math.min(room.width - 80, 1280))) < 1);
      assert(Math.abs(preview.x + preview.width / 2 - (turn.x + turn.width / 2)) < 1);
    }
    const unread = page.locator('.thread i[aria-label="Unread"]');
    const pending = page.locator('.thread i[aria-label="Awaiting choice"]');
    assert.equal(await unread.count(), 2);
    assert.equal(await pending.count(), 1);
    await thread('Launch video');
    await page.getByText('The launch video is ready.').waitFor();
    assert.equal(await unread.count(), 1);
    await assertInlineWidth('.turn video');
    await thread('Forecast designs');
    await assertInlineWidth('.gsArtifact');
    const notes = page.getByRole('textbox', { name: 'Trip notes' });
    if (width === 390) {
      await page.getByRole('button', { exact: true, name: 'Open notes' }).click();
    }
    const toggle = page.locator('.notesToggle');
    const position = await toggle.boundingBox();
    await notes.fill('Meet at the lift');
    await page.getByRole('button', { exact: true, name: 'Trip.md' }).click();
    await notes.getByText('First tracks').waitFor();
    await page.getByRole('button', { exact: true, name: 'Ideas.md' }).click();
    await page.getByRole('button', { name: 'Hide notes' }).click();
    assert.deepEqual(await toggle.boundingBox(), position);
    await page.getByRole('button', { exact: true, name: 'Open notes' }).click();
    await notes.getByText('Meet at the lift').waitFor();
    await page.getByRole('button', { name: 'Hide notes' }).click();
    assert.equal(await pending.count(), 1);
    const preview = page.getByRole('button', { name: /See .* on iPhone/ });
    assert.equal(await preview.count(), 0);
    const request = page.getByRole('button', { name: 'Request changes' });
    const feedback = page.getByRole('button', { exact: true, name: 'Send feedback' });
    await request.click();
    await feedback.waitFor();
    await page.getByRole('button', { name: 'Withdraw request' }).click();
    await feedback.waitFor({ state: 'detached' });
    await request.click();
    await feedback.click();
    await page.getByText('Compare snowfall and wind side by side for each day.').waitFor();
    assert.equal(await page.locator('.turn .gsArtifact').count(), 2);
    await page.locator('.gsArtifact[inert] .gsForecast').first().waitFor();
    await page.locator('.gsArtifact:not([inert]) .forecastCompare').first().waitFor();
    assert.equal(await preview.count(), 0);
    const revised = page.locator('.gsArtifact:not([inert])');
    await revised.getByRole('button', { name: 'Choose A · Snowfall' }).click();
    await pending.waitFor({ state: 'detached' });
    await revised.getByRole('radio', { name: 'B · Wind' }).click();
    await revised.getByRole('button', { name: 'Choose B · Wind' }).click();
    assert.equal(await preview.count(), 0);
    const apply = page.getByRole('button', { exact: true, name: 'Apply choices' });
    await apply.click();
    await page.getByText('Apply my mockup choices and address my comments.').waitFor();
    await page.getByText('See wind on iPhone', { exact: false }).waitFor();
    await page.getByRole('button', { name: 'Which day should I go skiing?' }).click();

    await page.getByText('Ride on Saturday.').waitFor();
    await assertInlineWidth('.gsReport');
    await page.getByRole('radio', { name: 'Wind' }).click();
    await page.getByRole('img', { name: 'Summit wind' }).waitFor();
    const prompt = page.getByRole('textbox', { exact: true, name: 'Prompt' });
    await prompt.fill('Review changes');
    await prompt.press('Enter');
    const expandChanges = page.getByRole('button', { exact: true, name: 'Expand' });
    await expandChanges.waitFor();
    assert.equal(await page.locator('iframe[title="Codiff"]').count(), 0);
    const composer = page.locator('.compose');
    await expandChanges.click();
    const review = page.frameLocator('iframe[title="Codiff"]');
    await review.getByText('Viewed', { exact: true }).last().waitFor();
    await page.getByRole('button', { name: 'Back to chat' }).click();
    await page.getByTitle('src/ForecastView.tsx', { exact: true }).first().click();
    await review.getByText('Viewed', { exact: true }).last().waitFor();
    await page.getByRole('button', { name: 'Back to chat' }).click();
    await page.getByRole('button', { name: 'Dismiss changes summary' }).click();
    await page.getByRole('button', { name: 'Show changes' }).click();
    await page.getByText('2 files changed').waitFor();
    await thread('iOS apps');
    await unread.waitFor({ state: 'detached' });
    await page.locator('.gsPhone').getByRole('button', { name: 'Sat 6 km/h' }).waitFor();
    await page.getByRole('button', { name: 'Chat with app' }).first().click();
    await page.getByText('also add a weather forecast').click();
    const weather = page.getByRole('region', { name: 'Hourly forecast' });
    const hours = weather.getByRole('group', { name: 'Hourly temperatures' });
    const firstHour = hours.locator('span').first();
    await firstHour.getByText('−11°').waitFor();
    await hours.press('ArrowRight');
    await page.waitForFunction(() => document.querySelector('.gsHours').scrollLeft > 0);
    await page.locator('.gsPhone .gsBars button').first().click();
    await firstHour.getByText('−12°').waitFor();
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.getByRole('button', { name: 'Where does my data go?' }).click();
    const diagram = page.getByRole('region', { name: 'How Gleam works' });
    await diagram.waitFor();
    const height = () => diagram.evaluate((section) => section.offsetHeight);
    const initialHeight = await height();
    await diagram.getByRole('button', { name: 'Mark my gloves as packed' }).click();
    await diagram.locator('[data-packed="true"]').waitFor();
    assert.equal(await height(), initialHeight);
    await diagram.getByRole('button', { name: 'Unpack my gloves' }).click();
    await diagram.locator('[data-packed="false"]').waitFor();
    await diagram.getByRole('radio', { name: 'Privacy' }).click();
    await diagram.getByText(/Keep secrets/).waitFor();
    assert.equal(await height(), initialHeight);
    await diagram.getByRole('radio', { name: 'Install' }).click();
    await diagram.getByText('Installed', { exact: true }).waitFor();
    assert.equal(await height(), initialHeight);
    await page.getByRole('link', { name: 'Get started' }).click();
    await page.getByRole('heading', { name: 'Install Gleam on your Mac' }).waitFor();
    await page.getByText('claude auth login', { exact: true }).waitFor();
    await page.getByText('Explore the workspace', { exact: false }).click();
    await page.getByRole('heading', { name: 'Work with Codex or Claude Code' }).waitFor();
    const header = page.locator('.tour > header');
    const selected = page.locator('.thread[aria-pressed="true"]');
    await prompt.fill('Keep my draft');
    for (const [id, title] of [
      ['launch', 'Launch video'],
      ['review', 'Review in chat'],
      ['phone', 'iOS apps'],
      ['architecture', 'How it works'],
      ['guide', 'Workspace guide'],
    ]) {
      await header.locator('a[href="#' + id + '"]').click();
      await header.locator('a[aria-current="location"][href="#' + id + '"]').waitFor();
      assert.equal(await header.locator('a[aria-current]').count(), 1);
      assert.equal(await selected.textContent(), title);
      assert.equal(new URL(page.url()).hash, '#' + id);
    }
    await page.goBack();
    await diagram.waitFor();
    await page.goForward();
    await page.getByRole('heading', { name: 'Work with Codex or Claude Code' }).waitFor();
    await prompt.getByText('Keep my draft').waitFor();
    await thread('Forecast designs');
    await preview.waitFor();
    await page.reload();
    await page.getByRole('button', { name: 'Choose A · Snowfall' }).waitFor();
    assert.equal(await preview.count(), 0);
    assert.equal(await pending.count(), 1);
    await page.goto(origin + '/setup');
    await page.waitForURL(origin + '/#setup');
    await page.getByRole('heading', { name: 'Install Gleam on your Mac' }).waitFor();
    const setup = await page.locator('.instructions').innerText();
    assert.ok(
      await page
        .locator('.instructions pre')
        .first()
        .evaluate((el) => el.scrollWidth <= el.clientWidth),
    );
    assert.match(setup, /brew install --cask nkzw-tech\/tap\/gleam[\s\S]*npm install/);
    assert.equal(
      await page.getByRole('link', { name: 'GitHub Releases' }).getAttribute('href'),
      'https://github.com/nkzw-tech/gleam/releases',
    );
    assert.match(setup, /npm install -g @nkzw\/gleam\s+gleam setup/);
    assert.doesNotMatch(setup, /git clone|mobile\/bin|once .*published|\.tgz/i);
    await page.getByRole('link', { name: /Pair your iPhone/ }).click();
    await page.getByRole('heading', { name: 'Pair an iPhone' }).waitFor();
    assert.equal(page.url(), origin + '/#iphone');
    await page.goto(origin + '/guide');
    await page.waitForURL(origin + '/#guide');
    if (width === 390) {
      await page.setViewportSize({ height: 600, width });
      await page.getByRole('heading', { name: 'Work with Codex or Claude Code' }).waitFor();
      const feed = page.locator('.feed');
      await feed.evaluate((element) => element.scrollTo(0, 100));
      await page.waitForFunction(() => document.querySelector('.feed').scrollTop === 100);
      await header.locator('a[href="#phone"]').click();
      await page.locator('.gsPhone').waitFor();
      await page.goBack();
      await page.getByRole('heading', { name: 'Work with Codex or Claude Code' }).waitFor();
      assert.equal(await feed.evaluate((element) => element.scrollTop), 100);
    }
    await page.getByRole('link', { name: /Inspect the changes/ }).click();
    await expandChanges.waitFor();
    const composerPosition = await composer.boundingBox();
    await expandChanges.click();
    await review.getByText('Viewed', { exact: true }).last().waitFor();
    assert.deepEqual(await composer.boundingBox(), composerPosition);
    await page.getByRole('button', { name: 'Close review' }).click();
    await thread('Trip ideas');
    const idea = 'Check the last shuttle back to Hakuba.';
    await prompt.getByText(idea).waitFor();
    await page.getByRole('button', { name: 'Try Command Option Right Arrow' }).click();
    await notes.getByText(idea).waitFor();
    assert.equal(await notes.locator('h1 + p').innerText(), idea);
    assert.equal(
      await page.locator('.compose').getByRole('button', { name: 'Move to note' }).count(),
      0,
    );
    await page.getByRole('button', { name: 'Hide notes' }).click();
    assert.equal(await prompt.innerText().then((text) => text.trim()), '');
    await prompt.fill('Save in ~/P');
    await page.locator('.folderHint').waitFor();
    await prompt.press('Tab');
    await prompt.getByText('Save in ~/Projects/').waitFor();
    await page.getByRole('button', { name: 'Try Command Option Right Arrow' }).click();
    await notes.getByText('Save in ~/Projects/').waitFor();
    await page.getByRole('button', { name: 'Hide notes' }).click();
    await thread('Preview the app');
    await page.getByRole('button', { exact: true, name: 'Start server on port 4617' }).click();
    await page.locator('.runningPreview').waitFor();
    await page.getByRole('button', { name: 'Server on port 4617' }).click();
    const oldPreview = await page.locator('.runningPreview').elementHandle();
    await page.getByRole('button', { exact: true, name: 'Restart' }).click();
    await page.waitForFunction((el) => !el.isConnected, oldPreview);
    await page.locator('.runningPreview').waitFor();
    await page.locator('.servicePopup').getByTitle('vp dev --port 4617').waitFor();
    await page.getByRole('button', { exact: true, name: 'Stop' }).click();
    await page.locator('.runningPreview').waitFor({ state: 'detached' });
    await thread('Compare designs');
    await assertInlineWidth('.chatImages');
    const overview = page.locator('.zoomOverview');
    await overview.waitFor();
    const offsets = () =>
      page
        .locator('.linkedZoom figure img')
        .evaluateAll((images) => images.map((image) => image.style.left));
    const initial = await offsets();
    await overview.press('ArrowRight');
    const moved = await offsets();
    assert.notDeepEqual(moved, initial);
    assert.equal(moved[0], moved[1]);
    const modes = page.getByRole('button', { name: 'Compare screenshots' });
    await modes.click();
    await page.getByText('Split', { exact: true }).click();
    await page.locator('.nkzw-comparison-lens').waitFor();
    await modes.click();
    await page.getByText('Side by side', { exact: true }).click();
    await page.getByRole('button', { name: 'Inspect image' }).first().click();
    assert.equal(await page.getByRole('button', { name: 'Fit photo' }).count(), 2);
    await page.getByRole('button', { exact: true, name: 'Expand' }).click();
    await page.getByRole('button', { name: 'Back to chat' }).click();
    await page.keyboard.press('Control+p');
    const search = page.getByRole('searchbox', { name: 'Search threads' });
    await search.fill('Cloud runner');
    await search.press('Enter');
    await page.getByText('Void on Cloudflare').waitFor();
    await page.getByText('Codex or Claude Code · Container checkout').waitFor();
    await page.getByRole('radio', { exact: true, name: 'Mac' }).click();
    await page.getByText('Mac relay', { exact: true }).waitFor();
    await page.getByText('Codex or Claude Code · Local checkout').waitFor();
    await prompt.fill('Can I use Claude Code?');
    await prompt.press('Enter');
    await page.getByRole('heading', { name: 'Work with Codex or Claude Code' }).waitFor();
    assert.deepEqual(errors, []);
  } catch (error) {
    throw new Error(`Tour failed at ${width}px on ${page.url()}`, { cause: error });
  } finally {
    await page.close();
  }
}
try {
  await Promise.all([390, 1280].map(checkTour));
} finally {
  await browser.close();
}
