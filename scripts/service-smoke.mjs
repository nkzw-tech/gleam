import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, writeFile, rm, realpath } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { launchTestApp } from './test-app.mjs';
const root = resolve(import.meta.dirname, '..');
const project = await realpath(await mkdtemp(join(tmpdir(), 'gleam-preview-')));
const server = createServer((s) => s.destroy());
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const port = server.address().port;
const url = 'http://127.0.0.1:' + port + '/guide#demo';
const site = join(project, 'site');
await mkdir(site);
const env = {
  ...process.env,
  GLEAM_CODEX_BIN: join(root, 'codex/fixture.mjs'),
  GLEAM_DATA: join(project, 'profile'),
  GLEAM_TEST_PREVIEW: `/bin/zsh -lc 'cd site && vp build && vp preview --port ${port} --host 127.0.0.1'`,
  GLEAM_TEST_PROJECT: project,
};
await writeFile(
  join(site, 'package.json'),
  JSON.stringify({
    name: 'demo',
    scripts: { dev: 'node missing.cjs', preview: 'node server.cjs' },
  }),
);
await writeFile(
  join(site, 'server.cjs'),
  `require('node:http').createServer((req,res)=>{if(req.url==='/favicon.ico'){res.writeHead(200,{'content-type':'image/svg+xml'});res.end('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20"><circle cx="10" cy="10" r="10" fill="blue"/></svg>')}else res.end(String(process.pid))}).listen(+process.env.PORT,'127.0.0.1')`,
);
const errors = [];
let app, page;
async function launch() {
  app = await launchTestApp({ args: [root], env });
  await app.evaluate(({ shell }) => {
    shell.openExternal = async (href) => {
      globalThis.opened = href;
    };
    shell.openPath = async (path) => {
      globalThis.folder = path;
      return '';
    };
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(6500);
  page.on('pageerror', (err) => errors.push(err.message));
  await page.locator('.promptText [contenteditable=true]').first().click();
  await page.keyboard.insertText('[Preview](' + url + ')');
  await page.keyboard.press('Enter');
  await page.locator('.prose .serviceBadge').waitFor();
}
const badge = () => page.locator('.prose .serviceBadge').last();
const click = (name) => page.getByRole('button', { exact: true, name }).click();
const pid = async () => (await fetch(url)).text();
try {
  await launch();
  await badge().click();
  await page.getByText('This server started outside Gleam.').waitFor();
  assert.equal(await page.locator('.serviceButtons').count(), 0);
  await page.keyboard.press('Escape');
  await new Promise((resolve) => server.close(resolve));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.locator('.prose [aria-label^="Start server on port"]').waitFor();
  await badge().click();
  assert.equal(await badge().innerText(), 'Start');
  await page.locator('.serviceCommand').getByText('preview', { exact: false }).first().waitFor();
  await click('Remember and start');
  await page.locator('.prose [aria-label^="Server on port"]').waitFor();
  assert.equal(await app.evaluate(() => globalThis.opened), url);
  const first = await pid();
  await badge().click();
  await page.locator('.serviceAddress img').waitFor();
  if (process.env.SNAP) {
    await page.locator('.servicePopup').screenshot({ path: join(process.env.SNAP, 'service.png') });
  }
  const reveal = page.getByRole('button', { name: 'Show all folders' });
  if (await reveal.count()) {
    await reveal.click();
  }
  await click('Show in folder');
  assert.equal(await app.evaluate(() => globalThis.folder), site);
  await badge().click();
  await click('Restart');
  await page.getByRole('button', { disabled: false, exact: true, name: 'Restart' }).waitFor();
  assert.notEqual(await pid(), first);
  // Closing the app must stop the managed process, but keep its launch settings.
  await app.close();
  await launch();
  assert.equal(await badge().innerText(), 'Start');
  await badge().click();
  await page.locator('.prose [aria-label^="Server on port"]').waitFor();
  await badge().click();
  await click('Stop');
  await badge().getByText('Start').waitFor();
  assert.deepEqual(errors, []);
  console.log('Local preview passed');
} finally {
  await app?.close();
  server.close();
  await rm(project, { force: true, recursive: true });
}
