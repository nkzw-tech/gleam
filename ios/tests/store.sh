#!/bin/bash
# Run with the bundled service or set GLEAM_SERVICE for a compatibility check.
set -eu
cd "$(dirname "$0")/.."
export GLEAM_SERVICE="${GLEAM_SERVICE:-$PWD/../mobile}"
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {createHash, randomUUID} from "node:crypto";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {promisify} from "node:util";

const service = name => import(pathToFileURL(join(process.env.GLEAM_SERVICE, name)));
const {Registry, RequestError} = await service("registry.mjs");
const {createGleamServer} = await service("server.mjs");
const run = promisify(execFile);
const root = await mkdtemp(join(tmpdir(), "gleam-store-"));
const db = new Registry(root);
const token = randomUUID();
const {ChatSession} = await service('chat.mjs');
const {PromptDrafts} = await import(pathToFileURL(join(process.cwd(),'../codex/drafts.ts')));
const thread=randomUUID();
const branch=randomUUID();
let branchTitle;
const session=new ChatSession(Buffer.alloc(32,7),async()=>({}));
const second = new ChatSession(Buffer.alloc(32,9), async()=>({}));
second.prompts = new PromptDrafts(join(root, 'mini.sqlite'));
session.prompts=new PromptDrafts(join(root,'prompts.sqlite'));
const send = delta => session.receive({
  method: 'item/agentMessage/delta',
  params: { delta, itemId: 'answer', threadId: thread, turnId: 'turn' },
});
const fixture = JSON.parse(await readFile('../agent/fixtures/status.json', 'utf8'));
const {statuses} = fixture;
const failures = JSON.parse(await readFile('../agent/fixtures/failures.json','utf8'));
const local = join(process.env.GLEAM_SERVICE) === join(process.cwd(), '../mobile');
const replies=[];
const chart = join(root,'visualizations','chart.html');
if(local){
  const {thread:rootThread,child,leaf,approval,interrupted}=failures;
  process.env.CODEX_HOME = root;
  await mkdir(join(root, 'visualizations'));
  await writeFile(chart, '<meta name="gleam-presentation" content="workspace"><h1>Glacier depth</h1>');
  const {receiveUpload} = await service('uploads.mjs');
  session.upload = (key, file) => receiveUpload(root,key,file);
  const {RepositoryTracker} = await service('../agent/repositories.ts');
  session.repositories = new RepositoryTracker(root);
  const checkout = join(root, 'Forecast');
  await run('git',['init','-q','-b','main',checkout]);
  await writeFile(join(checkout,'forecast.txt'), 'Snow\n');
  session.repositories.bind(rootThread,[checkout]);
  session.receive({method:'turn/completed',params:{threadId:rootThread,turn:{id:interrupted.turnId,status:'interrupted'}}},assert.fail);
  session.receive({method:'item/agentMessage/delta',params:{threadId:rootThread,...interrupted}},assert.fail);
  assert.equal(session.streaming.get(rootThread),undefined);
  session.receive({method:'item/commandExecution/requestApproval',id:approval.id,
    params:{threadId:leaf,command:approval.command}},reply=>replies.push(reply));
  for(const [id,parentThreadId] of [[leaf,child],[child,rootThread]]){
    session.receive({method:'thread/started',params:{thread:{id,parentThreadId}}},assert.fail);
  }
}
let frames = 0;
let snapshots = 0;
let history = 0;
const pages = [];
const rpc = async (method, params) => {
  if(local && params?.includedThreadIds?.includes(failures.thread))return {data:[{id:failures.thread}]};
  if(local && params?.threadId===failures.thread){
    const {delivery,interrupted}=failures;
    if(method==='thread/read')return {thread:{id:failures.thread,status:statuses.idle}};
    if(method==='thread/queue/list')return {data:[]};
    assert.equal(method,'thread/items/list');
    if (params.cursor) {
      const key = params.cursor;
      pages.push(key);
      if (key === 'third' && pages.filter(page => page === key).length <= 2) {
        throw Error('History temporarily unavailable');
      }
      return {data: [{turnId:key,item:{id:'older',type:'agentMessage',text:key}}],
        nextCursor: {first:'second', second:'third'}[key]};
    }
    return {nextCursor:'first',data:[{turnId:interrupted.turnId,item:{id:'chart',type:'agentMessage',text:'[Chart](<'+chart+'>)'}},
      {turnId:interrupted.turnId,item:{id:'original',type:'userMessage',
      clientId:'gleam-'+delivery.receipt,content:[{type:'text',text:delivery.text}]}}]};
  }
  if (method === 'project/list') return { data: [] };
  if (method === 'thread/list') return { data: [{ id: thread, updatedAt: 1700000000,
    status: statuses.waitingApproval }] };
  if (method === 'thread/fork') return { thread: {id: branch} };
  if (method === 'thread/name/set') {
    assert.equal(params.threadId, branch);
    branchTitle = params.name;
    return {};
  }
  if (method === 'thread/read') return {
    thread: { id: thread, name: 'Draft', status: frames === 6 ? statuses.waitingInput : statuses.active },
  };
  if (method === 'thread/queue/list') return {data: [{
    id: 'queued', clientUserMessageId: 'gleam-desktop-1',
    input: [{type: 'text', text: 'Next'}, {type: 'skill', path: '/private/skill.md'}],
  }]};
  assert.equal(method, 'thread/items/list');
  if (params.cursor) {
    assert.equal(params.cursor, 'older');
    history++;
    // Same item ID, different turn. Neither streams nor queue previews belong here.
    return {data: [{item: {id: 'answer', type: 'agentMessage', text: 'Earlier'}, turnId: 'old'}]};
  }
  if (!snapshots++) send('Hello');
  return {nextCursor: 'older', data: [
    {item: {id: 'answer', type: 'agentMessage', text: 'Hello'}, turnId: 'turn'},
    {item: {id: 'prompt', type: 'userMessage', content: [{type: 'text', text: 'Where?'}]}, turnId: 'turn'},
  ]};
};
// Both paired devices must consume each frame before the next delta is sent.
// This exercises independent tickets without timing assumptions or sleeps.
const observer = Buffer.alloc(32, 8);
const ready = Promise.withResolvers();
let listeners = 0;
const server = createGleamServer({
  db, token,
  async chat(sealed, agent, emit) {
    if (agent === 'mini') return second.handle(sealed, rpc);
    if (emit) {
      if (++listeners === 2) {
        send(' 白馬');
        ready.resolve();
      }
      await ready.promise;
    }
    const frame = emit && (sealedFrame => {
      emit(sealedFrame);
      frames++;
      if (frames === 2) send(' [Route](</tmp/route.html>)');
      else if (frames === 4) send(' 🎿');
      else if (frames === 6) session.updates.signal(thread);
      return true;
    });
    // Same key selection as the Mac relay. The observer may only read.
    return session.handle(sealed, rpc, undefined, false, frame)
      .catch(() => session.handle(sealed, rpc, observer, true, frame));
  },
});
try {
  // Exercise the real Mac projection and encrypted directory with the native decoder.
  const {conversationDirectory, sealDirectory} = await service('messages.mjs');
  const {Routes} = await service('routes.mjs');
  const routes = new Routes(root);
  const directory = await conversationDirectory(rpc, routes);
  routes.close();
  if (join(process.env.GLEAM_SERVICE) === join(process.cwd(), '../mobile') || directory.protocolVersion != null) {
    assert.equal(directory.protocolVersion, fixture.protocolVersion);
    assert.deepEqual(directory.capabilities, fixture.capabilities);
  }
  const projection = join(process.env.GLEAM_SERVICE) === join(process.cwd(), '../mobile')
    ? (await service('../agent/workspace.ts')).createDirectory() : undefined;
  function project(source) {
    if (!projection) return source;
    projection.replace(source.projects, source.threads, []);
    return {...source, ...projection.read()};
  }
  directory.revision = 'before-branch';
  db.directory(sealDirectory(project(directory), Buffer.alloc(32, 7)));
  const post = db.message.bind(db);
  db.message = body => {
    const result = post(body);
    db.directory(sealDirectory(project({...directory, revision:'after-branch', rejected: [result.receipt],
      threads:[{id:branch, title:branchTitle ?? 'Synced branch', project:'Test', updated:1700000001}, ...directory.threads]
    }), Buffer.alloc(32, 7)));
    return result;
  };
  if (local) {
    const device = createHash('sha256').update('g1_' + '5'.repeat(64)).digest('hex');
    const mini = db.addAgent('mini', 'alex', 'studio');
    mini.pairing('register', { id: device, mode: 'control' });
    const alternate = {...directory, workspaceName: "Office", workspaceIcon: "tower", workspaceID: randomUUID(), threads: [{id: thread, title: 'On mini', project: '', updated: 1}]};
    mini.directory(JSON.stringify({ [device]: sealDirectory(alternate, Buffer.alloc(32, 9)) }));
    // A sleeping relay still has a valid encrypted directory on the host.
    const forDevice = db.forDevice.bind(db);
    let reads = 0;
    db.forDevice = id => {
      if (id !== device) return forDevice(id);
      const view = forDevice(id);
      const read = view.directory.bind(view);
      view.directory = (...args) => ({ ...read(...args), relayOnline: ++reads !== 2 });
      return view;
    };
  }
  const executable = join(root, "store");
  // Compile this single-use fixture as one module, without re-parsing every source per file.
  await run("swiftc", [
    "-whole-module-optimization", "-Onone",
    "-swift-version", "5", "Gleam/Store/SQLite.swift", "Gleam/Store/ChatCache.swift", "Gleam/Store/GleamDatabase.swift",
    "Gleam/Store/Downloads.swift", "Gleam/Store/Models.swift", "Gleam/Store/Uploads.swift", "Gleam/Chats/ChatHomeIndex.swift",
    "Gleam/Store/GleamStore.swift", "Gleam/Chats/ChatClient.swift", "WidgetShared/WidgetEdit.swift", "Gleam/Store/Server.swift", "tests/StorageSmoke.swift", "tests/StoreSmoke.swift",
    "-o", executable,
  ]).catch(e => { throw Error(e.stderr || e.message) });
  const base = {icon:"square", subtitle:"", pinned:false};
  db.publish({...base, id:"checklist", title:"Checklist", kind:"native", pinned:true,
              files:{"index.js":"dGVzdA=="}});
  db.publish({...base, id:"stats", title:"Stats", kind:"web", files:{"index.html":"dGVzdA=="}});
  // Lose one acknowledgement after committing a real encrypted chat message.
  const commitMessage = db.message.bind(db);
  const {readCommand} = await service("messages.mjs");
  let lost = false;
  db.message = body => {
    const result = commitMessage(body);
    if (readCommand({...body, receipt:result.receipt}, Buffer.alloc(32,7)).text !== "A") return result;
    if (!lost) {
      lost = true;
      throw new RequestError("Simulated lost acknowledgement", 503);
    }
    db.acknowledge(result.receipt, "started");
    return result;
  };
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const env = {...process.env,...(local && {GLEAM_TRACE:JSON.stringify(failures)}), GLEAM_TEST_TITLES: String(join(process.env.GLEAM_SERVICE) === join(process.cwd(), '../mobile')), GLEAM_TOKEN: token, GLEAM_PROTOCOL: String(directory.protocolVersion ?? 0)};
  const [result] = await Promise.all([
    run(executable, [origin, root, thread], {env}),
    run(executable, [origin, join(root, 'observer'), thread, 'observer'], {env}),
  ]);
  const message = db.pending().find(event => event.sealed);
  const command = readCommand(message, Buffer.alloc(32, 7));
  assert.equal(command.thread, 'new:unassigned');
  assert.equal(command.text, 'Compare the routes\n\n> Earlier reply\n> **Route**\n> Take the ridge.\n\n> Earlier screenshot\n> Image 2 of 2 · River');
  if (local) {
    const {resolveUploads} = await service('uploads.mjs');
    const {links} = await resolveUploads(root,Buffer.alloc(32,7),command.files);
    assert.equal(links.length,1);
    assert.match(links[0], /Trip-clip\.mov/);
    assert.deepEqual(await readFile(links[0].split('<')[1].split('>')[0]), Buffer.alloc(4*65536+25,255));
  }
  assert.equal(command.model, 'claude:opus');
  assert.equal(command.effort, 'high');
  if(local)assert.equal(replies.length,failures.approval.expectedReplies);
  assert.equal(frames, 6);
  assert.equal(listeners, 2);
  assert.equal(history, 1);
  if (local) assert.deepEqual(pages, ['first', 'second', 'third', 'third', 'third']);
  // Two snapshots plus one explicit refresh, with no polling during streaming.
  assert.equal(snapshots, directory.protocolVersion === 1 ? 3 : 2);
  assert.equal(lost, true);
  assert.equal(db.pending().filter(event => event.sealed).length, 1);
  console.log(result.stdout.trim());
} finally {
  server.close();
  session.prompts.close();
  second.prompts.close();
  db.close();
  await rm(root, {recursive:true,force:true});
}
JS
