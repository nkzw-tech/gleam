import { randomInt, randomUUID } from 'node:crypto';
import {
  existsSync,
  statSync,
  realpathSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
} from 'node:fs';
import { hostname, homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import { createInterface as prompt } from 'node:readline/promises';
import { ClaudeClient } from '../claude/client.ts';
import { Codex } from '../codex/index.ts';
import { detectAgents, disabledCodex } from '../electron/agents.ts';
import { parseUploads, resolveUploads, receiveUpload } from '../mobile/uploads.mjs';
import { workspaceIdentity } from './machineHub.ts';
import { projectOrigins } from './projectOrigins.ts';
import type { AgentEvent, AgentAPI } from './protocol.ts';
import { RemoteArtifacts } from './remoteArtifacts.ts';
import { RemoteReview } from './remoteReview.ts';
import { workspaceNote } from './workspaceFiles.ts';

process.umask(0o077);
const home = homedir();
process.env.PATH = [
  process.env.PATH,
  '/opt/homebrew/bin',
  '/usr/local/bin',
  join(home, '.local/bin'),
  join(home, 'Library/pnpm'),
].join(delimiter);
const data =
  process.env.GLEAM_DATA ||
  join(home, process.platform === 'darwin' ? 'Library/Application Support/Gleam' : '.config/Gleam');
const folder = join(data, 'workspaces');
mkdirSync(folder, { mode: 0o700, recursive: true });
const invite = join(folder, 'invite');
const action = process.argv[3];
const send = (message: unknown) => process.stdout.write(JSON.stringify(message) + '\n');
type Invitation = { agent?: string; name: string; root: string };
const defaultName = hostname().replace(/\.local$/, '');
if (action === 'pair' || action === 'add') {
  const settings: Invitation = { name: defaultName, root: home };
  if (action === 'add') {
    const { config } = await detectAgents('auto');
    const providers = ['codex', 'claude'].filter((a) =>
      a === 'codex' ? config.codex : config.claude,
    );
    if (!providers.length) {
      throw Error('Install Codex or Claude Code first.');
    }
    const input = prompt({ input: process.stdin, output: process.stdout });
    try {
      settings.name =
        (await input.question('Workspace name (' + defaultName + ') ')).trim() || defaultName;
      const path =
        (await input.question('Default folder (' + process.cwd() + ') ')).trim() || process.cwd();
      settings.root = realpathSync(path.replace(/^~(?=\/|$)/, home));
      if (!statSync(settings.root).isDirectory()) {
        throw Error('Choose a directory.');
      }
      if (providers.length > 1) {
        const choice = (await input.question('Agents (both, codex or claude) '))
          .trim()
          .toLowerCase();
        if (choice && choice !== 'both') {
          if (!providers.includes(choice)) {
            throw Error('Choose both, codex or claude.');
          }
          settings.agent = choice;
        }
      }
    } finally {
      input.close();
    }
  }
  const code = String(randomInt(100_000, 1_000_000));
  writeFileSync(invite, JSON.stringify({ code, expires: Date.now() + 300_000, settings }), {
    mode: 0o600,
  });
  process.stdout.write(
    'Enter ' +
      code +
      ' in Gleam with your SSH destination for ' +
      hostname() +
      '. This code expires in five minutes.\n',
  );
} else if (action === 'serve') {
  const lines = createInterface({ input: process.stdin });
  const reviews = new RemoteReview(data);
  const artifacts = new RemoteArtifacts(data, (event) => send({ event }));
  const events = (event: AgentEvent) => {
    reviews.event(event);
    artifacts.event(event);
    send({ event });
  };
  let codex: Codex | undefined, claude: ClaudeClient | undefined, reader: Codex | undefined;
  async function open(params: { agents?: Array<string>; code?: string; key?: string }) {
    let key = params.key;
    let settings: Invitation;
    if (params.code) {
      const { code, expires, settings: initial } = JSON.parse(readFileSync(invite, 'utf8'));
      if (code !== params.code || expires < Date.now()) {
        throw Error('Invalid or expired code.');
      }
      key = randomUUID();
      renameSync(invite, join(folder, key));
      settings = initial;
      writeFileSync(join(folder, key), JSON.stringify(settings), { mode: 0o600 });
    } else {
      if (!key || !/^[-a-f0-9]{36}$/.test(key)) {
        throw Error('Pair the workspace again.');
      }
      settings = JSON.parse(readFileSync(join(folder, key), 'utf8'));
    }
    const { binary, config } = await detectAgents('auto');
    const agents = ['codex', 'claude'].filter(
      (a) =>
        (!settings.agent || settings.agent === a) &&
        (a === 'codex' ? config.codex : binary) &&
        (!params.agents || params.agents.includes(a)),
    );
    const instructions =
      'You are working in Gleam on a remote machine. Work in the selected checkout. Keep pinned notes read-only unless explicitly asked to edit them. Write standalone mockups and reports in ' +
      artifacts.roots[0] +
      ' and link them with absolute Markdown links.';
    if (agents.includes('codex')) {
      codex = new Codex(events, {
        binary: process.env.GLEAM_CODEX_BIN,
        instructions,
        reviewRoot: join(data, 'reviews'),
        reviews: artifacts.index,
        skillRoots: [join(import.meta.dirname, '..', 'skills')],
      });
    }
    if (codex) {
      // Keep history catch-up off the writer socket, just like the desktop.
      reader =
        process.env.GLEAM_TEST === '1' && process.env.GLEAM_CODEX_BIN
          ? codex
          : new Codex(() => {}, { binary: process.env.GLEAM_CODEX_BIN });
    }
    if (binary && agents.includes('claude')) {
      claude = new ClaudeClient({
        binary,
        data,
        dir: import.meta.dirname,
        emit: events,
        instructions,
      });
    }
    const base = codex ? codex.call.bind(codex) : disabledCodex;
    const call = claude?.with(base) ?? base;
    return { agents, call, key, settings };
  }
  let ready: ReturnType<typeof open> | undefined;
  async function request(
    id: number,
    method: keyof AgentAPI | 'resource' | 'origins' | 'hello' | 'revoke' | 'review',
    params: import('./protocol.ts').Send &
      Parameters<typeof open>[0] &
      Parameters<RemoteReview['read']>[0] & { params?: unknown },
  ) {
    if (method === 'hello' && !ready) {
      ready = open(params);
      const { agents, key, settings } = await ready;
      return {
        agents,
        home: settings.root,
        key,
        name: settings.name,
        reviewRoots: artifacts.roots,
        workspaceID: workspaceIdentity(data),
      };
    }
    if (!ready || method === 'hello' || !Number.isSafeInteger(id)) {
      throw Error('Pair this device first.');
    }
    const { call, key, settings } = await ready;
    // Revocation on a different SSH session invalidates this connection too.
    if (!existsSync(join(folder, key))) {
      throw Error('Pair the workspace again.');
    }
    const uploadKey = () => Buffer.from(key);
    if (method === 'resource') {
      const resource = params;
      if (!params.threadId) {
        throw Error('Missing thread.');
      }
      switch (resource.method) {
        case 'note':
          return workspaceNote(
            settings.root,
            resource.params as Parameters<typeof workspaceNote>[1],
          );
        case 'artifact':
          return artifacts.call(params.threadId, resource.params);
        case 'upload':
          return receiveUpload(
            data,
            uploadKey(),
            resource.params as Parameters<typeof receiveUpload>[2],
          );
        default:
          throw Error('Unknown workspace request.');
      }
    }
    if (params.images?.length) {
      throw Error('Attach files using the workspace upload channel.');
    }
    if (params.uploads?.length) {
      if (!['send', 'enqueue', 'steer'].includes(method)) {
        throw Error('Unexpected attachment.');
      }
      const { images, links } = await resolveUploads(
        data,
        uploadKey(),
        parseUploads(JSON.stringify(params.uploads)),
      );
      params.images = images;
      params.text = [params.text, ...links].filter(Boolean).join('\n\n');
      if (!params.text.trim()) {
        params.text = images.map((path) => basename(path)).join(', ');
      }
      delete params.uploads;
    }
    if (method === 'revoke') {
      rmSync(join(folder, key));
      return;
    }
    if (method === 'origins') {
      return projectOrigins(await call('projects', {}));
    }
    if (method === 'review') {
      return reviews.read(params);
    }
    if ((method === 'send' || method === 'enqueue') && params.device === 'iphone') {
      params.reviews = artifacts.index.tokens(params.threadId);
      if (
        params.clientUserMessageId?.startsWith('gleam-') &&
        !params.threadId.startsWith('claude:')
      ) {
        artifacts.index.sharePhoneInput(params.threadId, params.clientUserMessageId, {
          app: params.app,
        });
      }
    }
    if (method === 'send') {
      await reviews.track(params.threadId, 'begin');
    }
    try {
      if (claude && params.threadId?.startsWith('claude:')) {
        if (
          method === 'send' &&
          params.device === 'iphone' &&
          params.clientUserMessageId?.startsWith('gleam-')
        ) {
          return await claude.workspacePhone('phoneSend', {
            ...params,
            receipt: params.clientUserMessageId.slice(6),
          });
        }
        if (method === 'read') {
          const page = await claude.workspacePhone('phoneRead', { threadId: params.threadId });
          for (const item of page.items) {
            if (item.receipt) {
              item.clientId = 'gleam-' + item.receipt;
            }
          }
          reviews.observe(method, page);
          artifacts.observe(method, page, params);
          return page;
        }
      }
      const result = await call(method, params);
      reviews.observe(method, result);
      artifacts.observe(method, result, params);
      if (method === 'list' && reader) {
        const threads = (result as AgentAPI['list']['result']).threads;
        void artifacts.index.reconcile(
          threads
            .filter((t) => !t.parentId && !t.active && !t.id.startsWith('claude:'))
            .map((t) => ({ id: t.id, updated: t.updatedAt })),
          (id, cursor) => reader!.reviewPage(id, cursor),
        );
      }
      return result;
    } catch (error) {
      if (method === 'send') {
        await reviews.track(params.threadId, 'cancel');
      }
      throw error;
    }
  }
  async function dispatch(line: string) {
    const { id, method, params } = JSON.parse(line);
    try {
      send({ id, result: await request(id, method, params) });
    } catch (error) {
      send({
        // Preserve explicit provider refusals separately from lost acknowledgements.
        ...(error instanceof Error && error.cause === 'rpc-rejected'
          ? { code: 'code' in error ? error.code : undefined, refused: true }
          : null),
        error:
          method === 'hello'
            ? 'Could not pair. Check the workspace code and SSH account.'
            : error instanceof Error
              ? error.message
              : String(error),
        id,
      });
    }
  }
  // Slow reads cannot block replies to a pending approval.
  lines.on('line', (line) => {
    void dispatch(line);
  });
  await new Promise<void>((resolve) => lines.once('close', resolve));
  if (reader !== codex) {
    reader?.close();
  }
  artifacts.close();
  reviews.close();
  codex?.close();
  claude?.close();
} else {
  process.stdout.write('Run gleam workspace pair on the machine you want to add.\n');
}
