// Run after a build with `node scripts/codex-loopback.mjs`. Real Electron,
// real Codex, isolated home directories and a loopback-only model provider.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { zstdDecompressSync } from 'node:zlib';
import { readReviewPage, ReviewIndex } from '../codex/reviewIndex.ts';
import { ChatSession } from '../mobile/chat.mjs';
import { connect } from '../mobile/relay.mjs';
import { launchTestApp } from './test-app.mjs';

const root = resolve(import.meta.dirname, '..');
// The shared daemon socket must fit in macOS's 104-byte Unix socket path.
// Hosted runners can put TMPDIR under a long /private/var/folders path.
const temp = await realpath(await mkdtemp('/tmp/gleam-loopback-'));
const cwd = join(temp, 'Project');
const home = join(temp, 'codex');
const prompt = 'Check the local transport';
const text = 'Local transport **verified**.';
const requests = [];
const tools = [];
let ask = false;
let present;
let hold;
const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/v1/responses') {
    res.writeHead(404).end();
    return;
  }
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const body = Buffer.concat(chunks);
  requests.push(
    (req.headers['content-encoding'] === 'zstd' ? zstdDecompressSync(body) : body).toString(),
  );
  await hold?.promise;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (obj) => res.write('data: ' + JSON.stringify(obj) + '\n\n');
  if (ask || present || tools.length) {
    ask = false;
    const item = {
      arguments: JSON.stringify({
        questions: [
          { options: ['All', 'Unit'], title: 'Which tests should I run?' },
          { title: 'Where should I look?' },
        ],
      }),
      call_id: 'call_test',
      id: 'fc_test',
      name: 'request_user_input_async',
      status: 'completed',
      type: 'function_call',
    };
    if (present) {
      Object.assign(item, {
        arguments: JSON.stringify(present),
        call_id: 'call_present',
        id: 'fc_present',
        name: 'gleam_present',
      });
      present = undefined;
    } else if (tools.length) {
      const { input, name } = tools.shift();
      Object.assign(item, {
        arguments: JSON.stringify(input),
        call_id: 'call_' + name,
        id: 'fc_' + name,
        name,
      });
    }
    send({ response: { id: 'resp_0', status: 'in_progress' }, type: 'response.created' });
    send({
      item: { ...item, arguments: '', status: 'in_progress' },
      output_index: 0,
      type: 'response.output_item.added',
    });
    send({ item, output_index: 0, type: 'response.output_item.done' });
    send({
      response: { id: 'resp_0', output: [item], status: 'completed' },
      type: 'response.completed',
    });
    res.end();
    return;
  }
  const part = { annotations: [], text, type: 'output_text' };
  const item = {
    content: [part],
    id: 'msg_' + requests.length,
    phase: 'final_answer',
    role: 'assistant',
    status: 'completed',
    type: 'message',
  };
  const address = { content_index: 0, item_id: item.id, output_index: 0 };
  send({ response: { id: 'resp_1', status: 'in_progress' }, type: 'response.created' });
  send({
    item: { ...item, content: [], status: 'in_progress' },
    output_index: 0,
    type: 'response.output_item.added',
  });
  send({ type: 'response.content_part.added', ...address, part: { ...part, text: '' } });
  send({ type: 'response.output_text.delta', ...address, delta: 'Local transport ' });
  send({ type: 'response.output_text.delta', ...address, delta: '**verified**.' });
  send({ item, output_index: 0, type: 'response.output_item.done' });
  send({
    response: { id: 'resp_1', output: [item], status: 'completed' },
    type: 'response.completed',
  });
  res.end();
});
let app, second, daemon;
try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  await Promise.all([mkdir(home), mkdir(cwd)]);
  await writeFile(
    join(home, 'config.toml'),
    `model = "gpt-6.3-astra"
model_provider = "loopback"
cli_auth_credentials_store = "file"
[model_providers.loopback]
name = "loopback"
base_url = "http://127.0.0.1:${server.address().port}/v1"
wire_api = "responses"
request_max_retries = 0
stream_max_retries = 0
requires_openai_auth = false
[projects.${JSON.stringify(cwd)}]
trust_level = "trusted"
`,
  );
  const errors = [];
  const launch = async (folder, codexHome = home) => {
    const instance = await launchTestApp({
      args: ['.'],
      cwd: root,
      env: {
        CODEX_HOME: codexHome,
        GLEAM_DATA: join(temp, folder),
        HOME: temp,
        LANG: process.env.LANG || 'en_US.UTF-8',
        PATH: process.env.PATH,
      },
    });
    const window = await instance.firstWindow();
    window.on('pageerror', (e) => errors.push(folder + ': ' + e.message));
    return instance;
  };
  app = await launch('data');
  await app.evaluate(({ dialog }, cwd) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [cwd] });
  }, cwd);
  const page = await app.firstWindow();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(12_000);
  const button = (name) =>
    page.getByRole('button', { exact: true, name }).filter({ visible: true }).first();
  await button('New project').waitFor();
  const empty = await page.evaluate(async () => {
    const { threads } = await window.gleam.codex('list', {});
    const { requiresAuth } = await window.gleam.codex('account', {});
    return threads.length === 0 && !requiresAuth;
  });
  assert(empty, 'The isolated Codex provider is unavailable.');
  await button('New project').click();
  await button('Choose folders').click();
  await page.waitForFunction(
    () => document.querySelector('[aria-label="Project name"]')?.value === 'Project',
  );
  await button('Create project').click();
  const title = page.locator('.chatTitle:visible');
  await title.waitFor();
  await page.evaluate(() => {
    window.testTurn = { delta: '' };
    const stop = window.gleam.listen((event) => {
      if (event.type === 'delta') {
        window.testTurn.delta += event.text;
      }
      if (event.type === 'completed') {
        window.testTurn.status = event.status;
        stop();
      }
    });
  });
  const composer = page.locator('.promptText [contenteditable=true]:visible').last();
  await composer.click();
  await page.keyboard.insertText(prompt);
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.testTurn.status);
  assert.deepEqual(await page.evaluate(() => window.testTurn), {
    delta: text,
    status: 'completed',
  });
  await page
    .locator('strong,b')
    .filter({ hasText: /^verified$/ })
    .first()
    .waitFor();
  assert.equal(await title.innerText(), prompt);
  const turns = await page.evaluate(async () => {
    const { threads } = await window.gleam.codex('list', {});
    const thread = await window.gleam.codex('read', { threadId: threads[0].id });
    return thread.items.map((i) => i.text);
  });
  assert.deepEqual(turns, [prompt, text]);
  assert.equal(requests.length, 1);
  assert(requests[0].includes(prompt));
  assert(requests[0].includes('Gleam'));
  for (const skill of ['mockup', 'report', 'design', 'gleam', 'visualize']) {
    assert(requests[0].includes(skill + '/SKILL.md'), 'Missing bundled ' + skill + ' skill.');
  }
  // Confirm a manual mark goes through the native server, even for the open chat.
  const state = async () =>
    page.evaluate(async () => {
      const { threads } = await window.gleam.codex('list', {});
      return threads[0].readState?.firstUnread;
    });
  await page.locator('.navEntry .unreadDot').waitFor({ state: 'detached' });
  assert.equal(await state(), null);
  await title.click();
  await page.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await page.locator('.navEntry .unreadDot').waitFor();
  assert(await state());
  // Simulate another Codex client retaining the writer after a turn.
  second = await launch('other');
  const other = await second.firstWindow();
  await other.emulateMedia({ reducedMotion: 'reduce' });
  other.setDefaultTimeout(7500);
  await other.locator('.prose').first().waitFor();
  const unread = other.locator('.navEntry .unreadDot');
  await unread.waitFor();
  const draft = other.locator('.promptText [contenteditable=true]').first();
  await draft.click();
  await unread.waitFor({ state: 'detached' });
  assert.equal(await state(), null);
  await other.locator('.chatTitle').click();
  await other.getByRole('menuitem', { name: 'Mark as unread' }).click();
  await unread.waitFor();
  await other.locator('.navButton[title]').first().click();
  await unread.waitFor({ state: 'detached' });
  assert.equal(await state(), null);
  const followup = 'Continue in a branch';
  await draft.click();
  await other.keyboard.insertText(followup);
  await other.keyboard.press('Enter');
  await other.getByRole('button', { name: 'Branch and send' }).waitFor();
  assert.equal((await draft.innerText()).trim(), followup);
  assert.equal(requests.length, 1);
  const sourceTitle = await other.locator('.chatTitle').getAttribute('title');
  await other.getByRole('button', { name: 'Branch and send' }).click();
  await other.locator('.mine').filter({ hasText: followup }).waitFor();
  await other.waitForFunction(() => document.querySelectorAll('.prose').length === 2);
  assert.equal(requests.length, 2);
  assert(requests[1].includes(followup));
  assert.equal(await page.locator('.mine').count(), 1);
  const rename = other.locator('.navEntry[data-current] .threadNameEdit:focus');
  await rename.waitFor();
  assert(sourceTitle);
  const branchTitle = sourceTitle + ' 1';
  assert.deepEqual(await rename.evaluate((el) => [el.value, el.selectionStart, el.selectionEnd]), [
    branchTitle,
    0,
    branchTitle.length,
  ]);
  await other.keyboard.press('Escape');
  const original = other.locator('.navButton[aria-current="page"]').first();
  await original.waitFor();
  assert.equal(await original.getAttribute('title'), branchTitle);
  await other.locator('.navButton[title]:not([aria-current])').last().click();
  await other.waitForFunction(() => document.querySelectorAll('.prose').length === 1);
  const retry = 'Retry the original conversation';
  await draft.click();
  await other.keyboard.insertText(retry);
  await other.keyboard.press('Enter');
  await other.getByRole('button', { name: 'Branch and send' }).waitFor();
  await app.close();
  app = undefined;
  await other.getByRole('button', { exact: true, name: 'Send' }).click();
  await other.locator('.mine').filter({ hasText: retry }).waitFor();
  await other.waitForFunction(() => document.querySelectorAll('.prose').length === 2);
  assert.equal(requests.length, 3);
  assert(requests[2].includes(retry));
  assert(!requests[2].includes(followup));
  console.log(
    'Verified competing Codex clients, draft retention, opt-in branch and original thread retry',
  );
  // Exercise the real Codex tool, including the extra model turn while the panel stays open.
  ask = true;
  await draft.click();
  await other.keyboard.insertText('Ask me before running the tests');
  await other.keyboard.press('Enter');
  const panel = other.locator('.dock .questionPanel');
  await panel.getByText('Unit', { exact: true }).click();
  await panel.getByRole('button', { name: 'Next' }).click();
  await panel.getByPlaceholder('Your answer').fill('src');
  await other.waitForFunction(() => document.querySelectorAll('.prose').length === 3);
  await panel.getByRole('button', { name: 'Send answers' }).click();
  await panel.waitFor({ state: 'detached' });
  await other.locator('.mine').filter({ hasText: 'Unit' }).waitFor();
  await other.waitForFunction(() => document.querySelectorAll('.prose').length >= 5);
  const reply = JSON.parse(requests.at(-1)).input.findLast((i) => i.role === 'user').content[0]
    .text;
  assert.deepEqual(
    JSON.parse(reply.split('\n')[1]),
    ['Unit', 'src'].map((answer, index) => ({
      answer,
      questionItemId: JSON.stringify(['request_user_input_async', 'call_test', index]),
    })),
  );
  const folder = join(temp, 'other', 'reviews');
  await mkdir(folder, { recursive: true });
  present = { kind: 'report', path: join(folder, 'report.html'), title: 'Native report' };
  await writeFile(present.path, '<h1>Test report</h1>');
  const fresh = await other.evaluate(
    async (cwd) => (await window.gleam.codex('create', { cwd })).id,
    cwd,
  );
  await other.evaluate(async (threadId) => {
    const stop = window.gleam.listen((event) => {
      if (event.threadId === threadId && event.type === 'completed') {
        window.finishedReport = event.status;
        stop();
      }
    });
    await window.gleam.codex('send', { text: 'Show report', threadId });
  }, fresh);
  await other.waitForFunction(() => window.finishedReport);
  assert.equal(await other.evaluate(() => window.finishedReport), 'completed');
  const delivered = await other.evaluate(
    async (threadId) => (await window.gleam.codex('read', { threadId })).items,
    fresh,
  );
  assert(
    delivered.some((item) => item.type === 'assistant' && item.text.includes('[Native report]')),
    JSON.stringify(delivered),
  );
  console.log(
    'Codex loopback passed: native app-server, new project, skills, streaming, Markdown, title, persisted history and side questions.',
  );

  if (process.platform !== 'win32') {
    await second.close();
    second = await launch('other');
    const restored = await second.firstWindow();
    await restored.locator('.promptText').first().waitFor();
    const replay = await restored.evaluate(
      async (threadId) => (await window.gleam.codex('read', { threadId })).items,
      fresh,
    );
    assert(
      replay.some((item) => item.type === 'assistant' && item.text.includes('[Native report]')),
      JSON.stringify(replay),
    );
    await second.close();
    second = undefined;
    // Connect two clients to one real local daemon. Hold the model response
    // until the observer sees activity, without relying on response timing.
    const sharedHome = join(temp, 'shared');
    await mkdir(sharedHome);
    await copyFile(join(home, 'config.toml'), join(sharedHome, 'config.toml'));
    daemon = spawn('codex', ['app-server', '--listen', 'unix://'], {
      cwd,
      env: { CODEX_HOME: sharedHome, HOME: temp, PATH: process.env.PATH },
      stdio: 'ignore',
    });
    const socket = join(sharedHome, 'app-server-control', 'app-server-control.sock');
    for (let i = 0; i < 200 && !existsSync(socket); i++) {
      await delay(25);
    }
    assert(existsSync(socket), 'Isolated Codex daemon did not start');
    app = await launch('writer', sharedHome);
    const writer = await app.firstWindow();
    writer.setDefaultTimeout(8000);
    const create = () =>
      writer.evaluate(async (cwd) => (await window.gleam.codex('create', { cwd })).id, cwd);
    const run = async (threadId, text) => {
      hold = Promise.withResolvers();
      await writer.evaluate((params) => window.gleam.codex('send', params), { text, threadId });
    };
    const threadId = await create();
    await run(threadId, 'Running at launch');
    second = await launch('observer', sharedHome);
    const observer = await second.firstWindow();
    observer.setDefaultTimeout(8000);
    const spinner = observer.locator('.threadSpinner').first();
    await spinner.waitFor({ state: 'attached' });
    await observer.locator('.mine').filter({ hasText: 'Running at launch' }).waitFor();
    hold.resolve();
    await spinner.waitFor({ state: 'detached' });
    await observer.locator('.prose').first().waitFor();
    // Only advance the observer's renderer. The real daemon, writer and HTTP
    // server keep wall time. The observer must still fetch and display the data.
    await observer.clock.install();
    const pollObserver = async (target) => {
      for (let i = 0; i < 3 && !(await target.isVisible()); i++) {
        await observer.clock.fastForward(3600);
        await observer.evaluate(() => new Promise(requestAnimationFrame));
      }
      await target.waitFor();
    };
    const before = await observer.locator('.prose').count();
    await run(threadId, 'Running with Gleam open');
    await spinner.waitFor({ state: 'attached' });
    await pollObserver(observer.locator('.mine').filter({ hasText: 'Running with Gleam open' }));
    hold.resolve();
    await spinner.waitFor({ state: 'detached' });
    await observer.locator('.prose').nth(before).waitFor();
    assert(requests.at(-1).includes('mockup/SKILL.md'));
    const queuedTurn = requests.length;
    await run(threadId, 'Queue test');
    await spinner.waitFor({ state: 'attached' });
    // Wait until Codex has actually submitted this turn to the model and the
    // observer has joined it before checking a cross-client queue update.
    const deadline = Date.now() + 8000;
    while (requests.length === queuedTurn && Date.now() < deadline) {
      await delay(25);
    }
    assert(requests.at(-1).includes('Queue test'));
    await pollObserver(observer.locator('.mine').filter({ hasText: 'Queue test' }));
    const enqueue = (key) =>
      writer.evaluate((params) => window.gleam.codex('enqueue', params), {
        clientUserMessageId: 'gleam-desktop-' + key,
        text: 'Follow up',
        threadId,
      });
    assert(await enqueue('first'));
    const followUp = observer.locator('.queuedCard').filter({ hasText: 'Follow up' });
    await pollObserver(followUp);
    assert(await enqueue('first'));
    const listQueue = () =>
      observer.evaluate((threadId) => window.gleam.codex('queue', { threadId }), threadId);
    const entries = await listQueue();
    assert.equal(entries.length, 1);
    assert.equal(await followUp.count(), 1);
    assert(
      await observer.evaluate((params) => window.gleam.codex('dequeue', params), {
        queuedSubmissionId: entries[0].queuedId,
        threadId,
      }),
    );
    assert.equal((await listQueue()).length, 0);
    assert(await enqueue('second'));
    hold.resolve();
    await observer.locator('.mine').filter({ hasText: 'Follow up' }).waitFor();
    await observer.locator('.queuedCard').waitFor({ state: 'detached' });
    await spinner.waitFor({ state: 'detached' });
    assert.equal((await listQueue()).length, 0);
    const replyCount = await observer.locator('.prose').count();
    await run(await create(), 'New background chat');
    await spinner.waitFor({ state: 'attached' });
    assert.equal(await observer.locator('.prose').count(), replyCount);
    hold.resolve();
    await spinner.waitFor({ state: 'detached' });
    await observer.locator('.navButton[title="New background chat"]').click();
    await observer.locator('.mine').filter({ hasText: 'New background chat' }).waitFor();
    await second.close();
    second = undefined;
    // The phone enqueues through a separate connection, but Codex assigns
    // tool calls to the desktop while it owns the loaded thread.
    const relay = await connect(socket, new ChatSession(randomBytes(32), async () => ({})));
    const profile = join(temp, 'writer');
    const shared = new ReviewIndex(
      join(profile, 'reviews.sqlite'),
      [join(profile, 'reviews')],
      () => {},
    );
    try {
      const receipt = randomBytes(32).toString('hex');
      const revision = randomBytes(32).toString('hex');
      const clientUserMessageId = 'gleam-' + receipt;
      const mockup = join(profile, 'reviews', 'pending.html');
      await mkdir(join(profile, 'reviews'), { recursive: true });
      await writeFile(mockup, '<meta name="nkzw-mockup-server" content="local">');
      await shared.record(threadId, 'pending', '[Pending](<' + mockup + '>)');
      const [review] = shared.tokens(threadId);
      shared.sharePhoneInput(threadId, clientUserMessageId, {
        app: { id: 'packing', revision },
      });
      tools.push(
        { input: {}, name: 'gleam_feedback' },
        { input: {}, name: 'gleam_app' },
        { input: { token: review.token }, name: 'gleam_resolve_review' },
        { input: { reason: 'Waiting for review' }, name: 'gleam_blocked' },
      );
      await relay.rpc('thread/queue/add', {
        clientUserMessageId,
        input: [{ text: 'Review it', type: 'text' }],
        threadId,
      });
      let completed;
      for (let i = 0; i < 200 && !completed; i++) {
        const { data } = await relay.rpc('thread/turns/list', {
          itemsView: 'full',
          limit: 1,
          sortDirection: 'desc',
          threadId,
        });
        if (
          data[0]?.status === 'completed' &&
          data[0].items.some((item) => item.clientId === clientUserMessageId)
        ) {
          completed = data[0];
        } else {
          await delay(25);
        }
      }
      assert(completed, 'The queued phone turn did not finish');
      const result = (tool) =>
        JSON.parse(completed.items.find((item) => item.tool === tool).contentItems[0].text);
      assert.deepEqual(result('gleam_app').app, { id: 'packing', revision });
      assert.deepEqual(result('gleam_feedback').reviews, [review]);
      const read = () =>
        writer.evaluate((threadId) => window.gleam.codex('read', { threadId }), threadId);
      assert.equal((await read()).blocker, 'Waiting for review');
      await writer.evaluate(({ threadId, turn }) => window.gleam.dismissBlocker(threadId, turn), {
        threadId,
        turn: completed.id,
      });
      assert.equal((await read()).blocker, undefined);
      for (let i = 0; i < 100 && shared.tokens(threadId).length; i++) {
        await delay(25);
      }
      assert.deepEqual(shared.tokens(threadId), []);
    } finally {
      shared.close();
      relay.close();
    }
    await app.close();
    app = undefined;
    // The phone relay must also own calls in a desktop-created thread.
    const phoneRoot = join(temp, 'observer', 'reviews');
    await mkdir(phoneRoot, { recursive: true });
    const phone = new ChatSession(randomBytes(32), async () => ({}));
    const clientUserMessageId = 'gleam-' + randomBytes(32).toString('hex');
    let toolClient;
    phone.toolScope = (id, clientId) => {
      toolClient = [id, clientId];
      return { device: 'iphone', root: phoneRoot };
    };
    const client = await connect(socket, phone);
    try {
      await client.rpc('thread/resume', { excludeTurns: true, threadId });
      present = { kind: 'mockup', path: join(phoneRoot, 'routes.html'), title: 'Pick a route' };
      await writeFile(present.path, '<meta name="nkzw-mockup-server" content="local">');
      const reviewIndex = () => new ReviewIndex(':memory:', [phoneRoot], () => {});
      phone.reviews = reviewIndex();
      await client.rpc('thread/queue/add', {
        clientUserMessageId,
        input: [{ text: 'Present it on my phone', type: 'text' }],
        threadId,
      });
      let shown = false;
      for (let i = 0; i < 200 && !shown; i++) {
        const page = await client.rpc('thread/items/list', {
          limit: 8,
          sortDirection: 'desc',
          threadId,
        });
        shown = page.data.some(
          ({ item }) =>
            item.type === 'dynamicToolCall' && item.tool === 'gleam_present' && item.success,
        );
        if (!shown) {
          await delay(25);
        }
      }
      assert(shown, 'The relay did not receive the presentation after both desktops closed');
      assert.deepEqual(toolClient, [threadId, clientUserMessageId]);
      const expectReview = () => {
        const rows = [{ id: threadId, unread: true }];
        phone.shareReviews(rows);
        assert.equal(rows[0].mockups?.[0].label, 'Pick a route');
      };
      for (let i = 0; i < 100 && !phone.reviews.list(threadId).length; i++) {
        await delay(25);
      }
      expectReview();
      // Rebuild from provider history alone, as after missing the live event.
      phone.reviews.close();
      phone.reviews = reviewIndex();
      for (let i = 0; i < 60 && !phone.reviews.list(threadId).length; i++) {
        await phone.reviews.reconcile([{ id: threadId, updated: 1 }], (id, cursor) =>
          readReviewPage(id, cursor, (params) => client.rpc('thread/turns/list', params)),
        );
        if (!phone.reviews.list(threadId).length) {
          await delay(50);
        }
      }
      expectReview();
    } finally {
      phone.reviews?.close();
      client.close();
    }
    // This desktop missed the entire turn. Its own database has no live link.
    app = await launch('observer', sharedHome);
    const reopened = await app.firstWindow();
    reopened.setDefaultTimeout(10_000);
    const dot = reopened.locator('.choiceDot');
    await dot.waitFor();
    await dot.hover();
    await reopened.locator('.statusDetails').getByText('Pick a route').waitFor();
    console.log(
      'Shared Codex daemon passed: background turns, queue, phone tool delivery and desktop mockup recovery.',
    );
  }
  assert.deepEqual(errors, []);
} catch (error) {
  if (daemon && app) {
    console.error((await (await app.firstWindow()).locator('body').innerText()).slice(-600));
  }
  if (second) {
    console.error((await (await second.firstWindow()).locator('body').innerText()).slice(-600));
  }
  throw error;
} finally {
  await second?.close().catch(() => {});
  await app?.close().catch(() => {});
  hold?.resolve();
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    const exit = once(daemon, 'exit');
    daemon.kill();
    await exit;
  }
  server.closeAllConnections();
  server.close();
  await rm(temp, { force: true, maxRetries: 5, recursive: true });
}
