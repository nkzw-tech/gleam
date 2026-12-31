import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vite-plus/test';
import type { AgentEvent, Request } from '../agent/protocol.ts';
import { ClaudeEvents, visibleText } from './events.ts';
import { content } from './input.ts';
import { prompt } from './questions.ts';
import { ClaudeWorker, permissionMode } from './worker.ts';

const threadId = 'claude:' + randomUUID();

test.skipIf(process.platform === 'win32')(
  'only a private Claude host setting opts into bypassing permissions',
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'gleam-permissions-'));
    const path = join(dir, 'settings.json');
    const setting = JSON.stringify({ permissionMode: 'bypassPermissions' });
    try {
      assert.equal(permissionMode(dir), 'manual');
      await writeFile(path, '{', { mode: 0o600 });
      assert.equal(permissionMode(dir), 'manual');
      await writeFile(path, setting);
      assert.equal(permissionMode(dir), 'bypassPermissions');
      await chmod(path, 0o666);
      assert.equal(permissionMode(dir), 'manual');
      await rm(path);
      const external = join(dir, 'external.json');
      await writeFile(external, setting, { mode: 0o600 });
      await symlink(external, path);
      assert.equal(permissionMode(dir), 'manual');
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  },
);

test('Claude sends explicit tool decisions and keeps the input out of permission prompts', () => {
  const input = { file_path: '/test/file', new_string: 'private' };
  const control = { input, subtype: 'can_use_tool', tool_name: 'Edit' };
  assert.equal(prompt({ ...control, tool_name: 'Unknown' }, threadId, 'bad'), undefined);
  const pending = prompt(control, threadId, 'edit');
  assert(pending);
  assert.equal(pending.request.text, 'Edit\n/test/file');
  const { id } = pending.request;
  assert.throws(() => pending.answer({ approve: 'session', id }));
  assert.throws(() => pending.answer({ approve: true, id: 'bad' }));
  assert.equal(pending.answer({ dismiss: true, id }).behavior, 'deny');
  assert.deepEqual(pending.answer({ approve: true, id }), {
    behavior: 'allow',
    updatedInput: input,
  });
});

test('Claude round trips grouped questions and hides only attached reference blocks', async () => {
  const input = {
    questions: [
      { multiSelect: true, options: [{ label: 'A' }, { label: 'B' }], question: 'Pick' },
      { options: [], question: 'Why?' },
    ],
  };
  const pending = prompt(
    { input, subtype: 'can_use_tool', tool_name: 'AskUserQuestion' },
    threadId,
    'wire',
  );
  assert(pending);
  assert.equal(pending.request.questions[0].multiSelect, true);
  const { id } = pending.request;
  assert.throws(() => pending.answer({ answers: { 0: 'A' }, id }));
  assert.deepEqual(pending.answer({ answers: { 0: 'A, B', 1: 'Both' }, id }).updatedInput, {
    ...input,
    answers: { Pick: 'A, B', 'Why?': 'Both' },
  });
  const text = '<gleam_context>typed by user</gleam_context>';
  assert.equal(
    visibleText(
      await content({
        context: 'private',
        skills: [{ name: 'skill', path: '/test' }],
        text,
        threadId,
      }),
    ),
    text,
  );
  await assert.rejects(content({ images: ['relative.png'], text, threadId }));
});

// No network, real CLI or user profile required for the protocol regression.
const script = `#!/usr/bin/env node
import assert from 'node:assert/strict';
import {createInterface} from 'node:readline';
assert(!process.env.CODEX_THREAD_ID && !process.env.ELECTRON_RUN_AS_NODE);
assert(process.argv.includes('manual') && !process.argv.includes('--dangerously-skip-permissions'));
const emit=o=>console.log(JSON.stringify(o));
let user,model;
for await(const line of createInterface({input:process.stdin})){
 const {type,uuid,request,request_id,response,message}=JSON.parse(line);
 if(type==='control_request'){
   emit({type:'control_response',response:{subtype:'success',request_id}});
   if(request.subtype==='apply_flag_settings')model=request.settings.model;
   if(request.subtype==='interrupt')emit({type:'result',is_error:true});
 }else if(type==='user'){
   user=uuid;
   assert.equal(message.content.length,1);
   emit({type:'control_request',request_id:'hook',request:{subtype:'hook_callback',callback_id:'gleam'}});
   emit({type:'command_lifecycle',command_uuid:user,state:'queued'});
   if(model==='opus'){
     emit({type:'assistant',uuid:'late',message:{content:'unrelated'}});
     emit({type:'result',subtype:'success',origin:{kind:'task-notification'}});
   }
   emit({type:'command_lifecycle',command_uuid:user,state:'started'});
   emit({type,uuid,message});
   emit({type:'control_request',request_id:user,request:{subtype:'can_use_tool',tool_name:'Write',input:{file_path:'fixture'}}});
 }else if(type==='control_response'){
   if(response.request_id==='hook'){
     const context=response.response.hookSpecificOutput?.additionalContext;
     assert.equal(context,model==='opus'?undefined:'quoted reference');
     continue;
   }
   assert.equal(response.request_id,user);
   assert.equal(response.response.behavior,'deny');
   emit({type:'stream_event',event:{type:'message_start',message:{id:'msg'}}});
   emit({type:'stream_event',event:{type:'content_block_delta',index:0,delta:{type:'text_delta',text:'Hi'}}});
   emit({type:'assistant',uuid:'first',message:{id:'msg',content:'Hi there'}});
   emit({type:'result',subtype:'success'});
 }
}`;

test.skipIf(process.platform === 'win32')(
  'Claude maintains turn IDs across replay, late agent results and interruption',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'gleam-cli-'));
    const binary = join(cwd, 'cli.mjs');
    const events: Array<AgentEvent> = [];
    let ask = Promise.withResolvers<Request>();
    let done = Promise.withResolvers<void>();
    const worker = new ClaudeWorker({
      binary,
      cwd,
      emit(event) {
        events.push(event);
        if (event.type === 'request') {
          ask.resolve(event.request);
        }
        if (event.type === 'completed') {
          done.resolve();
        }
      },
      env: {
        CODEX_THREAD_ID: 'hidden',
        ELECTRON_RUN_AS_NODE: '1',
        HOME: cwd,
        PATH: process.env.PATH,
      },
      instructions: 'test',
      onExit() {
        ask.reject(Error('Unexpected exit'));
        done.resolve();
      },
      resume: false,
      skillRoot: cwd,
      threadId,
    });
    try {
      await writeFile(binary, script, { mode: 0o700 });
      const turnId = randomUUID();
      const params = { text: 'first', threadId };
      assert.deepEqual(await worker.send({ ...params, context: 'quoted reference' }, turnId), {
        turnId,
      });
      const { id } = await ask.promise;
      await assert.rejects(worker.send(params), /already working/);
      await worker.respond({ approve: false, id });
      await done.promise;
      await assert.rejects(worker.respond({ approve: true, id }), /no longer pending/);
      assert.deepEqual(
        worker.snapshot().items.map((i) => [i.turnId, i.text]),
        [
          [turnId, 'first'],
          [turnId, 'Hi there'],
        ],
      );
      ask = Promise.withResolvers<Request>();
      done = Promise.withResolvers<void>();
      await worker.send({ ...params, model: 'claude:opus', text: 'second' });
      await ask.promise;
      assert.equal(worker.snapshot().active, true);
      assert.equal(worker.snapshot().items.length, 3);
      await worker.interrupt();
      await done.promise;
      assert.deepEqual(
        events.flatMap((e) => (e.type === 'completed' ? [e.status] : [])),
        ['completed', 'interrupted'],
      );
      assert.equal(worker.snapshot().requests.length, 0);
    } finally {
      worker.close();
      await rm(cwd, { force: true, recursive: true });
    }
  },
);

test('Claude keeps filtered Bash output separate from stream events and chat history', () => {
  const events = new ClaudeEvents(threadId, 'live');
  const target = { itemId: 'tool', threadId, turnId: 'turn' };
  events.receive({ message: { content: 'Test' }, type: 'user', uuid: target.turnId });
  events.receive({
    message: {
      content: [
        { id: target.itemId, input: { command: 'vp test' }, name: 'Bash', type: 'tool_use' },
      ],
    },
    type: 'assistant',
  });
  const sent = events.receive({
    message: {
      content: [
        {
          content: [
            { text: 'FAIL test.ts\nExpected one row', type: 'text' },
            { text: 'private diagnostics\nAPI_KEY=hidden-value', type: 'text' },
            { data: 'not-text', type: 'image' },
          ],
          is_error: true,
          tool_use_id: target.itemId,
          type: 'tool_result',
        },
      ],
    },
    type: 'user',
  });
  assert.equal(events.snapshot().at(-1)?.failure, 'FAIL test.ts · Expected one row');
  assert.doesNotMatch(
    JSON.stringify([sent, events.snapshot()]),
    /diagnostics|hidden-value|not-text/,
  );
  assert.deepEqual(events.inspect(target), {
    output: 'FAIL test.ts\nExpected one row\nprivate diagnostics\n[hidden]',
  });
  assert.equal(events.inspect({ ...target, threadId: 'another' }), undefined);
  assert.equal(events.inspect({ ...target, turnId: 'another' }), undefined);
});

test('Claude keeps only the latest 64 bounded Bash excerpts', () => {
  const events = new ClaudeEvents(threadId, 'live');
  const turnId = 'turn';
  events.receive({ message: { content: 'Test' }, type: 'user', uuid: turnId });
  const text = 'Error: ' + 'Build failed 🌿 '.repeat(8000);
  for (let i = 0; i < 65; i++) {
    const id = String(i);
    events.receive({
      message: { content: [{ id, input: { command: 'vp test' }, name: 'Bash', type: 'tool_use' }] },
      type: 'assistant',
    });
    events.receive({
      message: {
        content: [{ content: text, is_error: true, tool_use_id: id, type: 'tool_result' }],
      },
      type: 'user',
    });
  }
  assert.equal(events.snapshot().at(-1)?.failure, text.slice(0, 220));
  assert.equal(events.inspect({ itemId: '0', threadId, turnId }), undefined);
  assert.equal(
    events.inspect({ itemId: '1', threadId, turnId })?.output,
    text.slice(0, 8000) + '…',
  );
});
