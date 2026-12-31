import assert from 'node:assert/strict';
// Run only from server.sh. The fake app server never connects to Codex or a real catalog.
import { chatChannel } from '../../mobile/chat-channel.mjs';
import { ChatSession } from '../../mobile/chat.mjs';
assert.match(process.env.GLEAM_HOME, /^\/tmp\/gleam-ui\.[\w-]+$/);
const threadId = process.env.CODEX_THREAD_ID;
const resumeThread = process.env.GLEAM_RESUME_THREAD;
let resumed = false;
let answering = false;
const gallery = process.env.GLEAM_TEST_THREAD || '33333333-3333-4333-8333-333333333333';
const reviews = process.env.HOME + '/Library/Application Support/Gleam/reviews';
const session = new ChatSession(Buffer.alloc(32, 7), async () => ({}));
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
        { id: process.env.GLEAM_REVIEW_THREAD },
        { id: resumeThread },
        { id: process.env.GLEAM_STREAM_THREAD },
      ],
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
    setTimeout(() => send(' warm socks'), 800);
    // A polling client only ever sees the first word.
    return { data: [message('bag', 'Pack')] };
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
        assert.equal(args.cursor, 'history');
        await new Promise((resolve) => setTimeout(resolve, 450));
        return { data: [message('old', 'Previous route')] };
      }
      return {
        data: [
          message('large', `[Open gallery](<${reviews}/gallery.html>)`),
          ...Array.from({ length: 32 }, (_, i) =>
            message('route-' + i, 'Trail segment ' + (32 - i)),
          ),
        ],
        nextCursor: 'history',
      };
    }
    return {
      data: [
        message('images', `![Inbox](<${reviews}/inbox.png>)\n![In app](<${reviews}/app.png>)`),
        message('large', `[Open gallery](<${reviews}/gallery.html>)`),
      ],
    };
  }
  assert.equal(args.threadId, threadId);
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
const bridge = chatChannel(async ({ chat, sealed }) =>
  bridge.reply({ chat, sealed: await session.handle(sealed, rpc) }),
);
process.once('SIGTERM', () => bridge.close());

import { readCommand, sealDirectory } from '../../mobile/messages.mjs';
// Simulate a private redeploy in the disposable registry while the sheet is open.
import { Registry } from '../../mobile/registry.mjs';
const db = new Registry();
const key = Buffer.alloc(32, 7);
const changes = setInterval(() => {
  for (const event of db.pending()) {
    if (!event.sealed) {
      continue;
    }
    const command = readCommand(event, key);
    if (command.thread === threadId && command.text === 'Please check Sunday too') {
      answering = true;
      db.acknowledge(event.receipt, 'started');
      continue;
    }
    if (command.thread === 'new:unassigned') {
      assert.equal(command.text, 'Plan a trip');
      rows.unshift(message('unassigned', 'Where would you like to go?'));
      db.directory(
        sealDirectory(
          {
            created: { [event.receipt]: threadId },
            origins: {},
            projects: [],
            threads: [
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
        headers: { authorization: req.headers.authorization },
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
