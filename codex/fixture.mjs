#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { existsSync, watch } from 'node:fs';
import { dirname } from 'node:path';
import { createInterface } from 'node:readline';
import parity from '../agent/fixtures/status.json' with { type: 'json' };

// Local app-server fixture for Electron and IPC tests.
const cwd = process.env.GLEAM_TEST_PROJECT ?? process.cwd();
const rpc = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const notify = (method, params) => rpc({ method, params });
const threads = new Map();
// A quota refresh returns the same window until it expires.
const quotaStart = Math.floor(Date.now() / 1000);
function make(name, extra = {}) {
  const thread = {
    cwd,
    id: randomUUID(),
    name,
    projectId: 'example',
    status: { type: 'idle' },
    turns: [],
    updatedAt: Math.floor(Date.now() / 1000),
    ...extra,
  };
  threads.set(thread.id, thread);
  return thread;
}
const user = (text) => ({
  content: [{ text, type: 'text' }],
  id: randomUUID(),
  type: 'userMessage',
});
const reply = (text) => ({ id: randomUUID(), phase: 'final_answer', text, type: 'agentMessage' });
make('Welcome', {
  id: 'welcome',
  turns: [
    ...Array.from({ length: Number(process.env.GLEAM_TEST_TURNS ?? 0) }, (_, index) => ({
      id: 'turn-' + index,
      items: [user('Question ' + index), reply('Answer ' + index)],
      status: 'completed',
    })),
    {
      id: 'intro',
      items: [
        user('Hello'),
        reply(process.env.GLEAM_TEST_ARCHIVE ? 'Ready to explore reports.' : 'Ready to explore.'),
      ],
      status: 'completed',
    },
  ],
});
for (let i = 0; i < Number(process.env.GLEAM_TEST_SIBLINGS ?? 0); i++) {
  make('Sibling ' + i, { id: 'sibling-' + i });
}
make('Old draft', { archived: true, id: 'old-draft' });
make('Archived example', { archived: true, id: 'archived' });
if (process.env.GLEAM_TEST_ARCHIVE) {
  for (let i = 0; i < 100; i++) {
    make('Archive ' + i, { archived: true });
  }
  make('Design review', {
    archived: true,
    id: 'design-review',
    preview: 'apollo',
    turns: [{ id: 'review', items: [user('Apollo design')], status: 'completed' }],
  });
}
const queues = new Map();
const waiting = new Map();
function complete(thread, turn, text, stop = false) {
  if (turn.status !== 'inProgress') {
    return;
  }
  const p = { threadId: thread.id, turnId: turn.id };
  if (!stop) {
    const item = reply('');
    notify('item/started', { ...p, item });
    for (const delta of [text.slice(0, 5), text.slice(5)]) {
      notify('item/agentMessage/delta', { ...p, delta, itemId: item.id });
    }
    item.text = text;
    turn.items.push(item);
    notify('item/completed', { ...p, item });
  }
  thread.status = { type: 'idle' };
  turn.status = stop ? 'interrupted' : 'completed';
  notify('turn/completed', { threadId: thread.id, turn: { ...turn, items: [] } });
  const next = !stop && queues.get(thread.id)?.shift();
  if (next) {
    notify('thread/queue/changed', { threadId: thread.id });
    const queued = { id: randomUUID(), items: [], status: 'inProgress' };
    thread.status = { type: 'active' };
    thread.turns.push(queued);
    notify('turn/started', { threadId: thread.id, turn: queued });
    start(thread, queued, next);
  }
}
function start(thread, turn, params) {
  const text = params.input[0].text;
  const p = { threadId: thread.id, turnId: turn.id };
  const item = { ...user(text), clientId: params.clientUserMessageId, content: params.input };
  turn.items.push(item);
  notify('item/completed', { ...p, item });
  // Hold the turn until the test steers or interrupts it.
  if (text.startsWith('Wait for steer: ')) {
    return;
  }
  if (text === 'Reject after acceptance') {
    turn.status = 'failed';
    turn.error = { message: 'Provider unavailable' };
    thread.status = { type: 'idle' };
    notify('turn/completed', { threadId: thread.id, turn });
    return;
  }
  if (text === 'side questions' || text === 'side idle') {
    const item = {
      ...reply('Which checks should I run?'),
      delivery: 'async',
      questions: [
        {
          options: ['Run the full suite', 'Only check changed files', 'Skip tests for now'],
          title: 'Which checks should I run?',
        },
        { options: null, title: 'Where should I save the results?' },
      ],
    };
    turn.items.push(item);
    notify('item/completed', { ...p, item });
    if (text === 'side idle') {
      complete(thread, turn, 'Ready for your answers.');
    }
    return;
  }
  if (text.startsWith('<send_user_message_question_reply>')) {
    const rows = JSON.parse(text.split('\n')[1]);
    const source = thread.turns.flatMap((t) => t.items).findLast((i) => i.questions);
    const matched =
      rows.length === source.questions.length &&
      rows.every(
        ({ questionItemId }, i) =>
          questionItemId === JSON.stringify(['request_user_input_async', source.id, i]),
      );
    complete(
      thread,
      turn,
      matched ? 'Answers: ' + rows.map((r) => r.answer).join(' / ') : 'Invalid question IDs',
    );
    return;
  }
  if (text.startsWith('[Preview](') && process.env.GLEAM_TEST_PREVIEW) {
    const item = {
      command: process.env.GLEAM_TEST_PREVIEW,
      cwd: process.env.GLEAM_TEST_PROJECT,
      id: randomUUID(),
      status: 'completed',
      type: 'commandExecution',
    };
    turn.items.push(item);
    notify('item/completed', { ...p, item });
  }
  if (text === 'activity' || text === 'single failure') {
    const commands =
      text === 'activity'
        ? ['git status --short', 'rg -n "activity" src/Chat.tsx', 'pnpm exec vp check']
        : ['pnpm exec vp check'];
    for (const command of commands) {
      const failed = command === 'pnpm exec vp check';
      const item = {
        aggregatedOutput: failed
          ? 'Error: Check failed'
          : 'Saved command output\nAuthorization: Bearer secret-value',
        command: "/bin/zsh -lc '" + command + "'",
        exitCode: failed ? 1 : 0,
        id: randomUUID(),
        status: failed ? 'failed' : 'completed',
        type: 'commandExecution',
      };
      turn.items.push(item);
      notify('item/completed', { ...p, item });
    }
  }
  if (text === 'single failure') {
    notify('warning', { ...p, message: 'Using cached results' });
  }
  if (/^crash/i.test(text)) {
    process.exit(12);
  }
  if (/^ask|^approve/i.test(text)) {
    const id = randomUUID();
    const ask = /^ask/i.test(text);
    const status = (value) => {
      thread.status = value;
      notify('thread/status/changed', { status: thread.status, threadId: thread.id });
    };
    status(ask ? parity.statuses.waitingInput : parity.statuses.waitingApproval);
    waiting.set(id, (result) => {
      status(parity.statuses.active);
      complete(
        thread,
        turn,
        ask
          ? result.answers.choice.answers.length
            ? 'Answer: ' + result.answers.choice.answers[0]
            : 'Question skipped'
          : 'Decision: ' + result.decision,
      );
    });
    rpc({
      id,
      method: ask ? 'item/tool/requestUserInput' : 'item/commandExecution/requestApproval',
      params: {
        ...p,
        command: 'pwd',
        questions: [
          { id: 'choice', options: [{ label: 'Yes' }, { label: 'No' }], question: 'Continue?' },
        ],
      },
    });
    return;
  }
  if (/^agents/i.test(text)) {
    const child = make('Scout', { agentNickname: 'Scout', parentThreadId: thread.id });
    notify('thread/started', { thread: child });
    const item = {
      agentPath: 'Scout',
      agentThreadId: child.id,
      id: randomUUID(),
      kind: 'started',
      type: 'subAgentActivity',
    };
    turn.items.push(item);
    notify('item/completed', { ...p, item });
    notify('turn/completed', {
      threadId: child.id,
      turn: { id: randomUUID(), items: [], status: 'completed' },
    });
  }
  if (
    text === 'Implement the agreed design' ||
    text === 'mockup' ||
    text === 'Improve workspace filters'
  ) {
    const call = (tool, args, done) => {
      const id = randomUUID();
      waiting.set(id, (result) => {
        const item = { id, status: 'completed', tool, type: 'dynamicToolCall', ...result };
        turn.items.push(item);
        notify('item/completed', { ...p, item });
        done(JSON.parse(result.contentItems[0].text));
      });
      rpc({ id, method: 'item/tool/call', params: { ...p, arguments: args, callId: id, tool } });
    };
    if (text === 'Improve workspace filters') {
      call('gleam_set_title', { title: 'Workspace filters' }, () =>
        complete(
          thread,
          turn,
          params.additionalContext.gleam_title?.value.includes('set_title')
            ? 'requested'
            : 'not requested',
        ),
      );
      return;
    }
    if (text === 'mockup') {
      setTimeout(
        () =>
          call(
            'gleam_present',
            {
              kind: 'mockup',
              path: process.env.GLEAM_DATA + '/reviews/mockup.html',
              title: 'Project sidebar mockup',
            },
            () => complete(thread, turn, 'Choose the layout.'),
          ),
        0,
      );
      return;
    }
    setTimeout(
      () =>
        call('gleam_feedback', {}, ({ reviews }) =>
          call('gleam_resolve_review', { token: reviews[0].token }, () =>
            complete(thread, turn, 'Applied the design.'),
          ),
        ),
      0,
    );
    return;
  }
  if (
    text === 'Use to improve @Sidebar.tsx $inspect' &&
    params.input.length === 2 &&
    params.input[1].type === 'skill' &&
    params.input[1].path === '/fixture/inspect/SKILL.md' &&
    params.additionalContext.workspace?.value.includes('src/Sidebar.tsx')
  ) {
    complete(thread, turn, 'Verified mention delivery');
    return;
  }
  const response =
    ['report', 'inline', 'card', 'workspace'].includes(text) && process.env.GLEAM_DATA
      ? '[' + text + '](<' + process.env.GLEAM_DATA + '/reviews/' + text + '.html>)'
      : text === 'Compare screenshots'
        ? '[After](./new.svg) [Before](./old.svg)'
        : text === 'Compare forecast'
          ? 'Compare\n\n| Day | Snow | Wind |\n| --- | --- | --- |\n| Friday | 39 cm | 82 km/h |\n| Saturday | 26 cm | 6 km/h |'
          : 'Received: ' + text;
  const answer =
    text === 'report'
      ? '**The investigation is ready.**\n\n' +
        response +
        '\n\nCompare the captures below.\n\n## Findings\n\n- All tests passed.'
      : response;
  setImmediate(() => complete(thread, turn, answer));
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params: p = {}, result } = JSON.parse(line);
  if (!method) {
    waiting.get(id)?.(result);
    waiting.delete(id);
    return;
  }
  if (id == null) {
    return;
  }
  const ok = (result) => rpc({ id, result });
  const fail = (message) => rpc({ error: { code: -32_602, message }, id });
  if (p.threadId === 'restored-question' && !threads.has(p.threadId)) {
    make('Restored question', {
      archived: true,
      id: 'restored-question',
      status: { type: 'active' },
      turns: [
        {
          id: 'ongoing',
          items: [
            user('Check the app'),
            {
              ...reply('Which checks?'),
              delivery: 'async',
              id: 'which-checks',
              questions: [{ options: ['All'], title: 'Which checks?' }],
            },
          ],
          status: 'inProgress',
        },
      ],
    });
  }
  const t = threads.get(p.threadId);
  if (p.threadId && !t) {
    return fail('Thread not found');
  }
  if (
    ['thread/start', 'thread/resume', 'thread/fork'].includes(method) &&
    (p.sandbox !== 'danger-full-access' || p.approvalPolicy !== 'never')
  ) {
    return fail('Missing configured thread permissions');
  }
  if (
    method === 'turn/start' &&
    (p.sandboxPolicy?.type !== 'dangerFullAccess' || p.approvalPolicy !== 'never')
  ) {
    return fail('Missing configured turn permissions');
  }
  switch (method) {
    case 'config/read':
      return ok({ config: { approval_policy: 'never', sandbox_mode: 'danger-full-access' } });
    case 'initialize':
      return ok({ userAgent: 'fixture' });
    case 'skills/extraRoots/set':
      return ok({});
    case 'account/rateLimits/read':
      return ok({
        rateLimits: {
          limitId: 'codex',
          primary: {
            resetsAt: quotaStart + 7200,
            usedPercent: 37,
            windowDurationMins: 300,
          },
          secondary: {
            resetsAt: quotaStart + 345_600,
            usedPercent: 18,
            windowDurationMins: 10_080,
          },
        },
      });
    case 'account/read':
      return ok({ account: { type: 'chatgpt' }, requiresOpenaiAuth: true });
    case 'skills/list':
      return ok({
        data: [
          {
            skills: [
              {
                description: 'Inspect changes',
                enabled: true,
                name: 'inspect',
                path: '/fixture/inspect/SKILL.md',
                scope: 'repo',
              },
              {
                description: 'Inspect a pet',
                enabled: true,
                name: 'pets',
                path: '/fixture/pets/SKILL.md',
                pluginId: 'work-pets@openai-curated-remote',
                scope: 'user',
              },
              {
                description: 'Create a pet',
                enabled: true,
                name: 'work-pets:create-pet',
                path: '/fixture/create-pet/SKILL.md',
              },
            ],
          },
        ],
      });
    case 'fuzzyFileSearch':
      return ok({ files: [{ path: 'src/Sidebar.tsx', root: cwd }] });
    case 'model/list':
      return ok({
        data: ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6.1-terra'].map((model, i) => ({
          defaultReasoningEffort: 'medium',
          displayName: ['GPT-6.3-Astra', 'GPT-6.2-Sol', 'GPT-6.1-Terra'][i],
          id: model,
          isDefault: !i,
          model,
          serviceTiers: [{ id: 'priority' }],
          supportedReasoningEfforts: [
            'low',
            'medium',
            'high',
            'xhigh',
            'max',
            'ultra',
            ...(i ? [] : ['persistent']),
          ].map((reasoningEffort) => ({ reasoningEffort })),
        })),
      });
    case 'project/list':
      return ok({
        data: [
          {
            id: 'example',
            name: 'Example',
            roots: [cwd, process.env.GLEAM_TEST_SECOND_ROOT].flatMap((path) =>
              path ? [{ path }] : [],
            ),
          },
        ],
      });
    case 'thread/list': {
      const matches = Array.from(threads.values()).filter(
        (t) =>
          !!t.archived === !!p.archived &&
          (!p.includedThreadIds || p.includedThreadIds.includes(t.id)) &&
          (!p.parentThreadId || (!p.sourceKinds && t.parentThreadId === p.parentThreadId)) &&
          (!p.searchTerm ||
            t.name?.includes(p.searchTerm) ||
            t.preview?.includes(p.searchTerm) ||
            (t.id === 'welcome' && p.searchTerm === 'reports')),
      );
      // Deliberately shorter pages than requested, as in a sparse local index.
      const start = Number(p.cursor ?? 0);
      const end = start + Math.min(2, p.limit);
      return ok({
        data: matches.slice(start, end).map((t) => ({ ...t, turns: [] })),
        nextCursor: end < matches.length ? String(end) : null,
      });
    }
    case 'thread/start':
      return ok({ thread: make(null, { cwd: p.cwd, model: p.model, projectId: p.projectId }) });
    case 'thread/read':
    case 'thread/resume':
      return ok({ thread: { ...t, turns: [] } });
    case 'thread/items/read': {
      const turn = t.turns.find((row) => row.id === p.turnId);
      return ok({
        data: (turn?.items ?? [])
          .filter((item) => p.itemIds.includes(item.id))
          .map((item) => ({ item, turnId: turn.id })),
      });
    }
    case 'thread/turns/list': {
      const start = Number(p.cursor ?? 0);
      const end = start + (p.limit ?? 30);
      return ok({
        data: [...t.turns].reverse().slice(start, end),
        nextCursor: end < t.turns.length ? String(end) : null,
      });
    }
    case 'thread/fork': {
      const end = p.lastTurnId
        ? t.turns.findIndex((turn) => turn.id === p.lastTurnId) + 1
        : t.turns.length;
      if (p.lastTurnId && (!end || t.turns[end - 1].status === 'inProgress')) {
        return fail('Expected a completed turn');
      }
      return ok({
        thread: make(t.name + ' · Branch', { turns: structuredClone(t.turns.slice(0, end)) }),
      });
    }
    case 'thread/name/set':
      t.name = p.name;
      notify('thread/name/updated', { threadId: t.id, threadName: t.name });
      return ok({});
    case 'thread/archive':
      t.archived = true;
      notify('thread/archived', { threadId: t.id });
      return ok({});
    case 'thread/unarchive':
      t.archived = false;
      notify('thread/unarchived', { threadId: t.id });
      return ok({ thread: t });
    case 'thread/delete':
      threads.delete(t.id);
      notify('thread/deleted', { threadId: t.id });
      return ok({});
    case 'thread/metadata/update':
      t.projectId = p.projectId || null;
      notify('thread/project/updated', { projectId: t.projectId, threadId: t.id });
      return ok({ thread: t });
    case 'thread/queue/list':
      return ok({ data: queues.get(p.threadId) ?? [], nextCursor: null });
    case 'thread/queue/add': {
      const queuedSubmission = { ...p, id: randomUUID() };
      queues.set(p.threadId, [...(queues.get(p.threadId) ?? []), queuedSubmission]);
      ok({ queuedSubmission });
      notify('thread/queue/changed', { threadId: p.threadId });
      return;
    }
    case 'thread/queue/delete': {
      const entries = queues.get(p.threadId) ?? [];
      const filtered = entries.filter((m) => m.id !== p.queuedSubmissionId);
      queues.set(p.threadId, filtered);
      ok({ deleted: entries.length !== filtered.length });
      notify('thread/queue/changed', { threadId: p.threadId });
      return;
    }
    case 'turn/start': {
      if (p.input[0].text === 'Reject before acceptance') {
        const gate = process.env.GLEAM_TEST_REJECTION_GATE;
        if (!gate) {
          return fail('Submission refused');
        }
        // Let the UI test edit the next draft before rejecting the pending turn.
        const watcher = watch(dirname(gate), { persistent: false }, release);
        function release() {
          if (existsSync(gate)) {
            watcher.close();
            fail('Submission refused');
          }
        }
        release();
        return;
      }
      if (t.status.type === 'active') {
        return fail('Thread is running');
      }
      t.preview ||= p.input[0].text;
      t.status = { type: 'active' };
      const turn = { id: randomUUID(), items: [], status: 'inProgress' };
      t.turns.push(turn);
      // Deliver the acknowledgement and first tool call in one pipe write.
      const batch = p.input[0].text === 'Improve workspace filters';
      if (batch) {
        process.stdout.cork();
      }
      ok({ turn });
      notify('turn/started', { threadId: t.id, turn });
      start(t, turn, p);
      if (batch) {
        process.stdout.uncork();
      }
      return;
    }
    case 'turn/interrupt':
      complete(t, t.turns.at(-1), '', true);
      return ok({});
    case 'turn/steer': {
      const turn = t.turns.at(-1);
      if (turn?.status !== 'inProgress' || p.expectedTurnId !== turn.id) {
        return fail('No active turn');
      }
      ok({ turnId: turn.id });
      start(t, turn, p);
      return;
    }
    default:
      return fail('Unknown method ' + method);
  }
});
