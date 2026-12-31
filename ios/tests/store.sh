#!/bin/bash
# Run with the bundled service or set GLEAM_SERVICE for a compatibility check.
set -eu
cd "$(dirname "$0")/.."
export GLEAM_SERVICE="${GLEAM_SERVICE:-$PWD/../mobile}"
node --input-type=module <<'JS'
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {randomUUID} from "node:crypto";
import {mkdtemp, rm} from "node:fs/promises";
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
const session=new ChatSession(Buffer.alloc(32,7),async()=>({}));
session.prompts=new PromptDrafts(join(root,'prompts.sqlite'));
const server = createGleamServer({db, token,chat: sealed=>session.handle(sealed,async method=>{
  assert.equal(method,'thread/list');
  return {data:[{id:thread}]};
})});
try {
  const executable = join(root, "store");
  await run("swiftc", [
    "-swift-version", "5", "Gleam/Store/Downloads.swift", "Gleam/Store/Models.swift",
    "Gleam/Store/GleamStore.swift", "Gleam/Chats/ChatClient.swift", "Gleam/Store/Server.swift", "tests/StoreSmoke.swift",
    "-o", executable,
  ]).catch(e => { throw Error(e.stderr || e.message) });
  const base = {icon:"square", subtitle:"", pinned:false};
  db.publish({...base, id:"checklist", title:"Checklist", kind:"native", pinned:true,
              files:{"index.js":"dGVzdA=="}});
  db.publish({...base, id:"stats", title:"Stats", kind:"report", files:{"index.html":"dGVzdA=="}});
  const save = db.save.bind(db);
  let lost = false;
  db.save = (...args) => {
    const result = save(...args);
    if (args[2] && !lost) {
      lost = true;
      throw new RequestError("Simulated lost acknowledgement", 503);
    }
    if (args[2]) db.acknowledge(result.receipt, "started");
    return result;
  };
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const result = await run(executable, [origin, root, thread], {env:{...process.env,GLEAM_TOKEN:token}});
  const {readCommand} = await service('messages.mjs');
  const message = db.pending().find(event => event.sealed);
  const command = readCommand(message, Buffer.alloc(32, 7));
  assert.equal(command.thread, 'new:unassigned');
  assert.equal(command.model, 'claude:opus');
  assert.equal(command.effort, 'high');
  assert.equal(db.inbox().length, 3);
  assert.equal(db.draft(db.item("stats")).note, "A");
  console.log(result.stdout.trim());
} finally {
  server.close();
  session.prompts.close();
  db.close();
  await rm(root, {recursive:true,force:true});
}
JS
