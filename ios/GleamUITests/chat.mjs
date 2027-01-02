import assert from 'node:assert/strict';
import { readFileSync, realpathSync } from 'node:fs';
// Run only from server.sh. The fake app server never connects to Codex or a real catalog.
import { createDirectory } from '../../agent/workspace.ts';
import { PromptDrafts } from '../../codex/drafts.ts';
import { ReviewIndex } from '../../codex/reviewIndex.ts';
import { chatChannel } from '../../mobile/chat-channel.mjs';
import { ChatSession } from '../../mobile/chat.mjs';
assert.match(process.env.GLEAM_HOME, /^\/tmp\/gleam-ui\.[\w-]+$/);
const threadId = process.env.CODEX_THREAD_ID;
const resumeThread = process.env.GLEAM_RESUME_THREAD;
let resumed = false;
let answering = false;
let queued;
const gallery = process.env.GLEAM_TEST_THREAD || '33333333-3333-4333-8333-333333333333';
const reviews = process.env.HOME + '/Library/Application Support/Gleam/reviews';
const journal = '77777777-7777-4777-8777-777777777777';
const notes = '88888888-8888-4888-8888-888888888888';
const directory = JSON.parse(readFileSync(process.env.GLEAM_HOME + '/fixture.json', 'utf8'));
const toolThread = directory.threads.find((row) => row.title === 'Route sharing');
const session = new ChatSession(Buffer.alloc(32, 7), async ({ drop }) => {
  if (!drop) {
    return {};
  }
  const snow = process.env.GLEAM_TEST_PROJECT || '22222222-2222-4222-8222-222222222222';
  if (drop.type === 'project' && drop.id === journal && (!drop.before || drop.before === snow)) {
    const projects = directory.projects;
    const [project] = projects.splice(
      projects.findIndex((p) => p.id === journal),
      1,
    );
    projects.splice(drop.before ? 0 : projects.length, 0, project);
  } else if (
    drop.type === 'thread' &&
    drop.id === notes &&
    [snow, journal].includes(drop.project)
  ) {
    const project = directory.projects.find((p) => p.id === drop.project);
    Object.assign(
      directory.threads.find((t) => t.id === notes),
      { project: project.name, projectID: project.id },
    );
  } else {
    return { ok: false };
  }
  db.directory(sealDirectory(directory, key));
  return { ok: true };
});
// Lose the first acknowledgement after the relay has persisted the counter.
// Replaying this exact tap with the following check must leave three socks.
const seal = session.sealPage.bind(session);
let droppedWidgetReply = false;
session.sealPage = (key, result) => {
  if (
    !droppedWidgetReply &&
    result.widget &&
    JSON.parse(result.widget).tile.controls?.some((row) => row.key === 'socks' && row.value === 3)
  ) {
    droppedWidgetReply = true;
    return seal(key, { error: 'Lost acknowledgement', id: result.id });
  }
  return seal(key, result);
};
// Simulate a Mac that went offline after acknowledging the draft.
const prompts = new PromptDrafts(':memory:');
session.prompts = {
  sync(thread, change, consume) {
    const current = prompts.sync(thread);
    if (thread === gallery && current.text && !change && !consume) {
      throw Error('Draft sync unavailable');
    }
    return prompts.sync(thread, change, consume);
  },
};
const failedCommand = (id) => ({
  item: {
    aggregatedOutput: 'Error: Route unavailable',
    command: 'check-route',
    exitCode: 1,
    id,
    status: 'failed',
    type: 'commandExecution',
  },
  turnId: id,
});
const message = (id, text) => ({ item: { id, text, type: 'agentMessage' }, turnId: 'turn' });
const rows = [
  message(
    'preview',
    `[Open forecast](<${process.env.HOME}/Library/Application Support/Gleam/reviews/test.html>)`,
  ),
  message(
    'reply',
    '**Saturday** looks best for fresh snow. Leave early for the first lift.\n\n- 18 cm overnight\n- Light winds before noon\n\n[Happo-one](https://www.happo-one.jp/)',
  ),
  { item: { id: 'activity', query: 'Hakuba snow forecast', type: 'webSearch' }, turnId: 'turn' },
  {
    item: {
      content: [{ text: 'Which day looks best for skiing?', type: 'text' }],
      id: 'prompt',
      type: 'userMessage',
    },
    turnId: 'turn',
  },
];
session.receive(
  {
    id: 4,
    method: 'item/commandExecution/requestApproval',
    params: { command: 'pnpm test', reason: 'Run the forecast tests?', threadId },
  },
  (answer) => {
    assert.equal(answer.decision, 'accept');
    rows.unshift(message('confirmed', 'The forecast tests passed.'));
  },
);
async function rpc(method, args) {
  if (method === 'thread/list') {
    return {
      data: [
        { id: threadId },
        { id: gallery },
        { id: toolThread.id },
        { id: process.env.GLEAM_REFERENCE_THREAD },
        { id: notes },
        { id: process.env.GLEAM_REVIEW_THREAD },
        { id: resumeThread },
        { id: process.env.GLEAM_WIDGET_THREAD },
        { id: process.env.GLEAM_STREAM_THREAD },
      ],
    };
  }
  if (args.threadId === toolThread.id) {
    if (method === 'thread/read') {
      return { thread: { id: args.threadId, status: { type: 'idle' } } };
    }
    if (method === 'thread/queue/list') {
      return { data: [] };
    }
    assert.equal(method, 'thread/items/list');
    return {
      data: [
        { item: presentation, turnId: 'present' },
        failedCommand('single'),
        { item: { id: 'search', query: 'Alternate routes', type: 'webSearch' }, turnId: 'group' },
        failedCommand('group'),
      ],
    };
  }
  if (args.threadId === process.env.GLEAM_WIDGET_THREAD) {
    if (method === 'thread/read') {
      return { thread: { id: args.threadId, status: { type: 'idle' } } };
    }
    if (method === 'thread/queue/list') {
      return { data: [] };
    }
    assert.equal(method, 'thread/items/list');
    return {
      data: ['packing', 'hakuba', 'github'].map((name) =>
        message(
          name,
          `[${name}](<~/Library/Application Support/Gleam/reviews/${name}.widget.json>)`,
        ),
      ),
    };
  }
  if (args.threadId === process.env.GLEAM_STREAM_THREAD) {
    if (method === 'thread/read') {
      return { thread: { id: args.threadId, status: { type: 'active' } } };
    }
    assert.equal(method, 'thread/items/list');
    const send = (delta) =>
      session.receive({
        method: 'item/agentMessage/delta',
        params: { delta, itemId: 'bag', threadId: args.threadId, turnId: 'turn' },
      });
    session.streaming.delete(args.threadId);
    send('Pack');
    setTimeout(() => send(' warm'), 500);
    setTimeout(() => send(' socks'), 850);
    // A polling client only ever sees the first word.
    return { data: [message('bag', 'Pack')] };
  }
  if (args.threadId === process.env.GLEAM_REFERENCE_THREAD) {
    if (method === 'thread/read') {
      return { thread: { id: args.threadId, status: { type: 'idle' } } };
    }
    if (method === 'thread/queue/list') {
      return { data: [] };
    }
    assert.equal(method, 'thread/items/list');
    return {
      data: [
        message(
          'icons',
          `**Compare the icons.**\n\n![Before](<${reviews}/inbox.png>)\n![After](<${reviews}/app.png>)`,
        ),
      ],
    };
  }
  if (args.threadId === resumeThread) {
    if (method === 'thread/read') {
      return { thread: { id: resumeThread, status: { type: 'idle' } } };
    }
    assert.equal(method, 'thread/items/list');
    const data = [message('start', 'Checking offline maps')];
    if (resumed) {
      for (let i = 0; i < 24; i++) {
        data.unshift(message('map-' + i, 'Downloaded region ' + i));
      }
      data.unshift(message('done', 'Offline maps are ready'));
    }
    resumed = true;
    return { data };
  }
  if (args.threadId === gallery || args.threadId === process.env.GLEAM_REVIEW_THREAD) {
    if (method === 'thread/read') {
      return { thread: { id: args.threadId, status: { type: 'idle' } } };
    }
    assert.equal(method, 'thread/items/list');
    if (args.threadId === process.env.GLEAM_REVIEW_THREAD) {
      if (args.cursor) {
        if (args.cursor === 'earliest') {
          // A tall page exposes jumps that a single prepended row can hide.
          const earlier = Array.from({ length: 14 }, (_, i) =>
            message('earlier-' + i, 'Earlier segment ' + (14 - i)),
          );
          return { data: [...earlier, message('first', 'Original route')] };
        }
        assert.equal(args.cursor, 'history');
        return { data: [message('old', 'Previous route')], nextCursor: 'earliest' };
      }
      const segments = Array.from({ length: 26 }, (_, i) =>
        message('route-' + i, 'Trail segment ' + (26 - i)),
      );
      // The same preview appears twice. Opening the earlier one must keep us in that message.
      segments.splice(-9, 0, message('early-review', `[Review trail](<${reviews}/gallery.html>)`));
      return {
        data: [message('large', `[Open gallery](<${reviews}/gallery.html>)`), ...segments],
        nextCursor: 'history',
      };
    }
    return {
      data: [
        message('images', `![Inbox](<${reviews}/inbox.png>)\n![In app](<${reviews}/app.png>)`),
        message('large', `[Open gallery](<${reviews}/gallery.html>)`),
        message(
          'chart',
          '| Route | Duration | Memory |\n|---|---|---|\n| River | 12 ms | 40 MB |\n| Ridge | 8 ms | 70 MB |',
        ),
        message('code', '```swift\nlet route = "River"\n```'),
        message('compare', `[Before](<${reviews}/inbox.png>) [After](<${reviews}/app.png>)`),
        ...(process.env.GLEAM_TEST_MOVIE
          ? [message('movie', `[Route preview](<${reviews}/route.mp4>)`)]
          : []),
      ],
    };
  }
  assert.equal(args.threadId, threadId);
  if (method === 'thread/name/set') {
    assert.equal(args.name, 'Ski conditions today');
    return {};
  }
  if (method === 'thread/queue/list') {
    return { data: queued ? [queued] : [] };
  }
  if (method === 'thread/queue/delete') {
    assert.equal(args.queuedSubmissionId, queued.id);
    queued = undefined;
    return { deleted: true };
  }
  if (method === 'turn/steer') {
    assert.equal(args.expectedTurnId, 'turn');
    assert.equal(args.input[0].text, 'Check Monday too');
    db.acknowledge(args.clientUserMessageId.slice(6), 'started');
    rows.unshift(message('steer', 'Checking Monday now.'));
    return { turnId: 'turn' };
  }
  if (method === 'thread/read') {
    return { thread: { id: threadId, status: { type: answering ? 'active' : 'idle' } } };
  }
  if (method === 'thread/items/list') {
    return args.cursor
      ? { data: [message('before', 'Older forecast')] }
      : { data: rows, nextCursor: 'previous' };
  }
  throw Error('Unexpected request');
}
let edited = false;
session.exchange = ({ app, reply }) => {
  if (app !== 'packing' || edited) {
    return {};
  }
  if (!reply) {
    return { job: { id: 'read' } };
  }
  if (reply.id === 'read') {
    const data = JSON.parse(reply.value);
    data.items.push({ checked: false, id: 3, name: 'Spare gloves' });
    return { job: { change: JSON.stringify(data), id: 'add', version: reply.version } };
  }
  edited = JSON.parse(reply.value).items.some((item) => item.name === 'Spare gloves');
  return {};
};
const bridge = chatChannel(async ({ chat, sealed, stream }) => {
  const emit = (frame) => {
    bridge.reply({ chat, more: true, sealed: frame });
    return true;
  };
  bridge.reply({
    chat,
    sealed: await session.handle(sealed, rpc, undefined, false, stream ? emit : undefined),
  });
});
process.once('SIGTERM', () => bridge.close());

import { readCommand, sealDirectory } from '../../mobile/messages.mjs';
// Simulate a private redeploy in the disposable registry while the sheet is open.
import { Registry } from '../../mobile/registry.mjs';
const db = new Registry();
const key = Buffer.alloc(32, 7);
// Exercise the Mac tool handler, review index and encrypted directory instead
// of supplying an indicator or link to the native client for this thread.
const projection = createDirectory();
toolThread.unread = true;
session.toolScope = () => ({ device: 'desktop', root: reviews });
session.reviews = new ReviewIndex(':memory:', [reviews, realpathSync(reviews)], () => {
  const threads = directory.threads.map((row) => ({ ...row }));
  session.shareReviews(threads);
  projection.replace(directory.projects, threads, []);
  const revision = crypto.randomUUID();
  db.directory(sealDirectory({ ...directory, ...projection.read(), revision }, key));
  session.updates.published(revision);
});
const params = {
  arguments: { kind: 'mockup', path: reviews + '/routes.html', title: 'Pick a route' },
  threadId: toolThread.id,
  tool: 'gleam_present',
  turnId: 'present',
};
const result = await new Promise((resolve) =>
  session.receive({ id: 10, method: 'item/tool/call', params }, resolve),
);
assert.equal(result.success, true);
const presentation = {
  id: 'routes',
  status: 'completed',
  tool: params.tool,
  type: 'dynamicToolCall',
  ...result,
};
session.receive({ method: 'item/completed', params: { ...params, item: presentation } });
session.receive({
  method: 'warning',
  params: { message: 'Using cached routes', threadId: toolThread.id, turnId: 'present' },
});
const changes = setInterval(() => {
  for (const event of db.pending()) {
    if (!event.sealed) {
      continue;
    }
    const command = readCommand(event, key);
    if (command.thread === threadId && command.text === 'Check Monday too') {
      queued = {
        clientUserMessageId: 'gleam-' + event.receipt,
        id: 'next',
        input: [{ text: command.text, type: 'text' }],
      };
      db.acknowledge(event.receipt, 'queued');
      continue;
    }
    if (command.thread === threadId && command.text === 'Please check Sunday too') {
      answering = true;
      db.acknowledge(event.receipt, 'started');
      continue;
    }
    if (command.thread === 'new:unassigned') {
      assert.equal(command.text, 'Plan a trip');
      assert.equal(command.model, 'gpt-6.3-astra');
      rows.unshift(message('unassigned', 'Where would you like to go?'));
      db.directory(
        sealDirectory(
          {
            ...directory,
            created: { [event.receipt]: threadId },
            threads: [
              ...directory.threads.filter((t) => t.id !== threadId),
              {
                id: threadId,
                project: '',
                title: 'Plan a trip',
                updated: Math.floor(Date.now() / 1000),
              },
            ],
          },
          key,
        ),
      );
      db.acknowledge(event.receipt, 'started');
      continue;
    }
    if (command.thread !== 'new:app:happo') {
      continue;
    }
    const previous = db.item('happo');
    assert.equal(command.appRevision, previous.revision);
    assert.equal(command.text, 'Add a wind chart');
    const html = '<meta name="viewport" content="width=device-width"><h1>Updated wind chart</h1>';
    db.publish({
      files: { 'index.html': Buffer.from(html).toString('base64') },
      icon: 'mountain.2.fill',
      id: 'happo',
      kind: 'web',
      pinned: true,
      subtitle: 'Snow forecast',
      title: 'Happo-one',
    });
    rows.unshift(message('updated', 'Wind chart published.'));
    db.directory(
      sealDirectory(
        {
          apps: { happo: threadId },
          created: { [event.receipt]: threadId },
          origins: {},
          projects: [],
          threads: [
            {
              id: threadId,
              project: 'Apps',
              title: 'Happo-one',
              updated: Math.floor(Date.now() / 1000),
            },
          ],
        },
        key,
      ),
    );
    db.acknowledge(event.receipt, 'started');
  }
}, 400);
process.once('SIGTERM', () => {
  clearInterval(changes);
  db.close();
});

// A fresh browser login and a bearer-protected API on a separate loopback origin.
import { createServer, request } from 'node:http';
const accessSession = crypto.randomUUID();
const access = createServer((req, res) => {
  if (req.url === '/v1/access') {
    assert(!req.headers.authorization);
    res.writeHead(200, {
      'content-type': 'text/html',
      'set-cookie': 'CF_Authorization=' + accessSession + '; Path=/; HttpOnly',
    });
    res.end('<p>Signed in</p>');
  } else if (req.headers['cf-access-token'] !== accessSession) {
    res.writeHead(302, { location: '/cdn-cgi/access/login/fixture' });
    res.end();
  } else {
    const proxy = request(
      {
        headers: {
          authorization: req.headers.authorization,
          'content-type': req.headers['content-type'] ?? '',
          'x-gleam-context-version': req.headers['x-gleam-context-version'] ?? '',
        },
        host: '127.0.0.1',
        method: req.method,
        path: req.url,
        port: 5914,
      },
      (upstream) => {
        res.writeHead(upstream.statusCode, upstream.headers);
        upstream.pipe(res);
      },
    );
    proxy.on('error', () => res.destroy());
    req.pipe(proxy);
  }
});
access.listen(5915, '127.0.0.1');
process.once('SIGTERM', () => access.close());
