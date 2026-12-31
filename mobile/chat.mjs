import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { answerText } from '../codex/blocker.ts';
import { toItem } from '../codex/protocol.ts';
import { Ancestry } from '../codex/reliability.ts';
import { question, sideQuestion, sideReply } from '../codex/requests.ts';
import { LiveUpdates } from './live.mjs';
import { isClaude, listThreads } from './messages.mjs';
import { phoneLink, PreviewError } from './phone-links.mjs';

/** @param {string} data */
const sha = (data) => createHash('sha256').update(data).digest('hex');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// The desktop can answer requests that only its own app-server connection received.
// There is no arbitrary RPC passthrough. The companion is optional and local.
/** @returns {Promise<{ok?:boolean,enabled?:{codex:boolean,claude:boolean},revision?:number,waiting?:string[],threads?:import("./contracts.ts").DesktopThread[],requests?:import("../codex/types.ts").Request[],projects?:import("./contracts.ts").Metadata[]}>} @param {object} payload @param {AbortSignal} [signal] */
export async function desktop(payload, signal) {
  const home = join(homedir(), '.gleam-mobile');
  let sockets;
  try {
    sockets = readdirSync(home, { withFileTypes: true });
  } catch {
    return {};
  }
  for (const entry of sockets) {
    if (!entry.isSocket() || !/^desktop-\d+\.sock$/.test(entry.name)) {
      continue;
    }
    try {
      return await new Promise((resolve, reject) => {
        const req = request(
          {
            agent: false,
            method: 'POST',
            path: '/',
            signal,
            socketPath: join(home, entry.name),
            timeout: 'watch' in payload ? 27_000 : 1200,
          },
          (res) => {
            let data = '';
            res.on('data', (part) => {
              data += part;
            });
            res.on('error', reject);
            res.on('end', () => {
              try {
                resolve(JSON.parse(data));
              } catch {
                reject(Error('Invalid reply'));
              }
            });
          },
        );
        req.once('timeout', () => req.destroy(Error('Timeout')));
        req.on('error', reject);
        req.end(JSON.stringify(payload));
      });
    } catch {
      /* The desktop may have exited. */
    }
  }
  return {};
}

/** @param {Parameters<typeof toItem>[0]} item @param {string} turnId */
function display(item, turnId) {
  const view = toItem(item, turnId, new Map());
  if (!view) {
    return;
  }
  const receipt =
    item.type === 'userMessage' &&
    'clientId' in item &&
    typeof item.clientId === 'string' &&
    /^gleam-[a-f0-9]{64}$/.test(item.clientId)
      ? item.clientId.slice(6)
      : undefined;
  return phoneRow(view, receipt);
}
/** @param {import('../codex/types.ts').Item} view @param {string} [receipt] */
function phoneRow(view, receipt) {
  const { id, paths, phase, status, text, turnId, type } = view;
  if (!text && !view.questions?.length) {
    return;
  }
  /** @type {Pick<typeof view,'id'|'phase'|'status'|'type'|'text'|'questions'> & {images?:{id:string,label:string}[],paths?:string[],receipt?:string,turnId:string,truncated:boolean}} */
  const row = {
    id,
    phase,
    status,
    text: type === 'agent' ? 'Agent activity' : text.slice(0, 96_000),
    truncated: text.length > 96_000,
    turnId,
    type,
  };
  if (paths) {
    row.paths = paths.slice(0, 40).map((p) => p.split('/').at(-1) ?? '');
  }
  if (type === 'user' && receipt && /^[a-f0-9]{64}$/.test(receipt)) {
    row.receipt = receipt;
  }
  if (type === 'user' && row.receipt && text.startsWith('I sent feedback from Gleam on “')) {
    row.text = text.split('. Continue our work')[0];
  }
  if (view.questions?.length) {
    row.questions = view.questions;
  }
  return row;
}
/** @param {import('../codex/types.ts').Request} req @param {Record<string,any>} input */
function validateAnswer(req, input) {
  if (input.dismiss === true) {
    if (req.kind !== 'questions') {
      throw Error('Decision required');
    }
    return { dismiss: true, id: req.id };
  }
  if (req.kind === 'approval') {
    if (typeof input.approve !== 'boolean') {
      throw Error('Decision required');
    }
    return { approve: input.approve, id: req.id };
  }
  if (
    !req.questions.length ||
    req.questions.some(
      (q) => q.secret || typeof input.answers?.[q.id] !== 'string' || !input.answers[q.id].trim(),
    )
  ) {
    throw Error('Answers required');
  }
  return {
    answers: Object.fromEntries(req.questions.map((q) => [q.id, input.answers[q.id]])),
    id: req.id,
  };
}

/** @typedef {typeof import('./claude-channel.mjs').connectClaude} ConnectClaude */
/** @param {ReturnType<ConnectClaude>['call']} call @param {string} threadId */
export async function listedClaude(call, threadId) {
  const { threads } = await call('list', { threadId });
  return /** @type {import('../codex/types.ts').Thread[]} */ (threads).find(
    (t) => t.id === threadId && !t.parentId,
  );
}

export class ChatSession {
  /** @type {ReturnType<ConnectClaude>['call'] | undefined} */
  claude;
  /** @param {import('../codex/types.ts').CodexEvent} event */
  receiveClaude(event) {
    if (!('threadId' in event) || !isClaude(event.threadId)) {
      return;
    }
    const { threadId, type } = event;
    if (type === 'delta') {
      const row = this.streaming.get(threadId);
      const prefix = row?.id === event.id ? row.text : '';
      this.streaming.set(threadId, {
        id: event.id,
        text: (prefix + event.text).slice(0, 96_000),
        turnId: event.turnId,
        type: 'assistant',
      });
    } else if (
      type === 'completed' ||
      type === 'started' ||
      (type === 'item' && event.item.id === this.streaming.get(threadId)?.id)
    ) {
      this.streaming.delete(threadId);
    }
    this.updates.signal(threadId, type === 'delta');
    if (type !== 'delta' && type !== 'item') {
      this.changed?.();
    }
  }
  /** @param {Record<string,any>} input @param {import('../codex/types.ts').Thread} source */
  async manageClaude(input, source) {
    const call = this.claude;
    if (!call) {
      throw Error('Unavailable');
    }
    const threadId = source.id;
    if (input.action === 'mark') {
      if (
        typeof input.unread !== 'boolean' ||
        !source.readState ||
        input.revision !== source.readState.revision
      ) {
        throw Error('Refresh first');
      }
      const next = await call('mark', {
        expectedRevision: input.revision,
        threadId,
        unread: input.unread,
      });
      return { readRevision: next.revision, unread: !!next.firstUnread };
    }
    if (input.action === 'rename') {
      if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 240) {
        throw Error('Invalid title');
      }
      await call('rename', { threadId, title: input.title.trim() });
    } else if (input.action === 'archive') {
      if (source.active) {
        throw Error('Working');
      }
      await call('archive', { threadId });
    } else if (input.action === 'branch') {
      if (
        input.turnId !== undefined &&
        (typeof input.turnId !== 'string' || !uuid.test(input.turnId))
      ) {
        throw Error('Invalid turn');
      }
      const fork = await call('branch', { lastTurnId: input.turnId, threadId });
      return { branchID: fork.id };
    }
    return {};
  }
  /** @type {import('../codex/blockers.ts').Blockers|undefined} */
  blockers;
  /** @type {import('../codex/drafts.ts').PromptDrafts|undefined} */
  prompts;
  ancestry = new Ancestry();
  requests = new Map();
  streaming = new Map();
  updates = new LiveUpdates();
  dismissed = new Set();
  seen = new Map();
  /** @type {Map<string,string>} */
  links = new Map();
  /** @type {((input:Record<string,unknown>)=>Promise<object>)|undefined} */
  exchange;
  /** @type {(()=>void)|undefined} */
  changed;
  /** @param {Buffer} key */
  constructor(key, companion = desktop) {
    this.key = key;
    this.companion = companion;
  }
  /** @param {string} thread @param {string} raw */
  registerPreview(thread, raw) {
    const id = sha(thread + String.raw`\n` + raw);
    const key = thread + ':' + id;
    this.links.delete(key);
    this.links.set(key, raw);
    if (this.links.size > 2048) {
      this.links.delete(this.links.keys().next().value ?? '');
    }
    return id;
  }
  /** @param {Array<{id:string}>} threads @param {import('./contracts.ts').DesktopThread[]} [rows] */
  shareReviews(threads, rows = []) {
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const thread of threads) {
      const row = byId.get(thread.id);
      if (row?.mockups.length) {
        Object.assign(thread, {
          mockups: row.mockups.map(({ label, path, revision }) => ({
            id: this.registerPreview(thread.id, path),
            label: label.slice(0, 200),
            revision: sha(revision),
          })),
        });
      }
    }
  }
  reroute() {
    for (const { request } of this.requests.values()) {
      if (this.ancestry.route(request)) {
        this.updates.signal(request.rootThreadId);
        this.changed?.();
      }
    }
  }
  disconnected() {
    this.updates.signal();
    this.ancestry = new Ancestry();
    this.requests.clear();
    this.streaming.clear();
    this.blockers?.disconnect();
  }
  /** @param {Record<string,any>} message @param {(result?:unknown,error?:unknown)=>void} reply */
  receive(message, reply) {
    const { id, method, params: p = {} } = message;
    const children =
      method === 'thread/started' && p.thread?.parentThreadId
        ? [p.thread.id]
        : method === 'item/started' || method === 'item/completed'
          ? p.item?.tool === 'spawnAgent'
            ? (p.item.receiverThreadIds ?? [])
            : p.item?.kind === 'started' && p.item.agentThreadId
              ? [p.item.agentThreadId]
              : []
          : [];
    for (const child of children) {
      this.ancestry.remember(child, p.thread?.parentThreadId ?? p.threadId);
    }
    if (children.length) {
      this.reroute();
    }
    if (id != null) {
      const pending = question(method, id, p);
      if (!pending) {
        reply(undefined, { code: -32_601, message: 'Unsupported request' });
        return;
      }
      this.ancestry.route(pending.request);
      this.updates.signal(pending.request.rootThreadId ?? pending.request.threadId);
      this.requests.set(pending.request.id, { ...pending, reply });
      this.changed?.();
      return;
    }
    if (method === 'item/agentMessage/delta') {
      this.updates.signal(p.threadId, true);
    } else if (
      [
        'item/started',
        'item/completed',
        'turn/started',
        'turn/completed',
        'thread/status/changed',
        'thread/queue/changed',
        'thread/closed',
        'thread/archived',
        'thread/unarchived',
        'thread/readState/changed',
        'serverRequest/resolved',
      ].includes(method)
    ) {
      this.updates.signal(p.threadId);
    }
    const change = this.blockers?.receive(method, p);
    if (change) {
      // The Mac may not be subscribed to a phone-initiated turn.
      void this.companion({ blockerChanged: true, threadId: change.threadId }).catch(() => {});
    }
    if (
      [
        'turn/started',
        'turn/completed',
        'thread/name/updated',
        'thread/status/changed',
        'thread/started',
        'thread/archived',
        'thread/unarchived',
        'thread/readState/changed',
        'serverRequest/resolved',
      ].includes(method)
    ) {
      this.changed?.();
    }
    if (method === 'serverRequest/resolved') {
      for (const [k, v] of this.requests) {
        if (v.wireId === p.requestId) {
          this.updates.signal(v.request.rootThreadId ?? v.request.threadId);
          this.requests.delete(k);
        }
      }
    }
    if (method === 'item/agentMessage/delta') {
      const row = this.streaming.get(p.threadId);
      const prefix = row?.id === p.itemId ? row.text : '';
      this.streaming.set(p.threadId, {
        id: p.itemId,
        text: (prefix + p.delta).slice(0, 96_000),
        turnId: p.turnId,
        type: 'assistant',
      });
    }
    if (method === 'item/completed' && this.streaming.get(p.threadId)?.id === p.item?.id) {
      this.streaming.delete(p.threadId);
    }
    if (method === 'turn/completed' || method === 'thread/closed') {
      this.streaming.delete(p.threadId);
      for (const [k, v] of this.requests) {
        if (v.request.threadId === p.threadId) {
          this.updates.signal(v.request.rootThreadId ?? v.request.threadId);
          this.requests.delete(k);
        }
      }
    }
  }
  /** @param {string} sealed @param {import('./contracts.ts').RPC} rpc */
  async handle(sealed, rpc, key = this.key, readOnly = false) {
    const bytes = Buffer.from(sealed, 'base64');
    const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
    cipher.setAAD(Buffer.from('gleam-chat-v1'));
    cipher.setAuthTag(bytes.subarray(-16));
    const input = JSON.parse(
      Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString(),
    );
    const { id, thread, time } = input;
    const now = Date.now();
    if (
      !(
        (typeof thread === 'string' && uuid.test(thread)) ||
        isClaude(thread) ||
        (thread === 'directory' && typeof input.directory === 'string' && !input.action)
      ) ||
      !uuid.test(id) ||
      !Number.isSafeInteger(time) ||
      Math.abs(now - time) > 60_000 ||
      this.seen.has(id)
    ) {
      throw Error('Expired');
    }
    for (const [k, v] of this.seen) {
      if (v < now) {
        this.seen.delete(k);
      }
    }
    this.seen.set(id, now + 125_000);
    let result;
    const claude = isClaude(thread);
    try {
      if (readOnly && input.action) {
        throw Error('Read only');
      }
      const source = claude && this.claude ? await listedClaude(this.claude, thread) : undefined;
      if (claude && !source) {
        result = { error: 'This chat is no longer available.' };
      } else if (thread === 'directory') {
        result = await this.updates.directoryChange(input.directory);
      } else if (typeof input.listen === 'string' && !input.action) {
        result = await this.updates.next(input.listen, thread, key, this.streaming);
      } else if (input.action === 'data' && !claude) {
        result = (await this.exchange?.(input)) ?? {};
      } else if (!claude && !(await listThreads(rpc, thread)).some((t) => t.id === thread)) {
        result = { error: 'This chat is no longer available.' };
      } else if (input.action === 'promptDraft' && this.prompts) {
        const promptDraft = this.prompts.sync(thread, input.promptChange, input.consumeDraft);
        result =
          !input.promptChange && !input.consumeDraft && input.version === promptDraft.revision
            ? { unchanged: true }
            : { promptDraft };
      } else if (input.action === 'dismissBlocker') {
        if (typeof input.turnId !== 'string' || !this.blockers?.dismiss(thread, input.turnId)) {
          throw Error('Blocker changed');
        }
        void this.companion({ blockerChanged: true, threadId: thread }).catch(() => {});
        result = { accepted: true };
        this.changed?.();
      } else if (input.action === 'preview') {
        if (!/^[a-f0-9]{64}$/.test(input.preview)) {
          throw Error('Invalid preview');
        }
        const handle = thread + ':' + input.preview;
        if (!this.links.has(handle)) {
          // A cached phone conversation can outlive the relay. Rebuild the
          // handles from this thread only, never from a phone-supplied path.
          await this.read({ thread }, rpc);
        }
        const raw = this.links.get(handle);
        if (!raw) {
          throw Error('Reopen the conversation.');
        }
        try {
          result = await phoneLink(
            raw,
            input.previewOffset,
            input.version,
            input.largeHTML === true,
          );
        } catch (error) {
          result = {
            error:
              error instanceof PreviewError
                ? error.message
                : raw.startsWith('http')
                  ? 'No matching Tailscale Serve route on the Mac.'
                  : 'The file is unavailable on your Mac. Ask for a new copy.',
          };
        }
      } else if (['branch', 'rename', 'archive', 'mark'].includes(input.action)) {
        if (source) {
          result = await this.manageClaude(input, source);
        } else {
          const threadId = thread;
          const { readState, thread: source } = await rpc('thread/read', {
            includeTurns: false,
            threadId,
          });
          if (source.id !== threadId || source.path?.includes('/archived_sessions/')) {
            throw Error('Unavailable');
          }
          if (input.action === 'mark') {
            if (
              typeof input.unread !== 'boolean' ||
              !readState ||
              input.revision !== readState.revision
            ) {
              throw Error('Refresh first');
            }
            const { readState: next } = await rpc('thread/readState/update', {
              expectedRevision: readState.revision,
              operation: { type: input.unread ? 'unread' : 'read' },
              threadId,
            });
            result = { readRevision: next.revision, unread: !!next.firstUnread };
          } else if (input.action === 'rename') {
            if (
              typeof input.title !== 'string' ||
              !input.title.trim() ||
              input.title.length > 240
            ) {
              throw Error('Invalid title');
            }
            await rpc('thread/name/set', { name: input.title.trim(), threadId });
          } else if (input.action === 'archive') {
            if (source.status.type === 'active') {
              throw Error('Working');
            }
            await rpc('thread/archive', { threadId });
          } else {
            if (
              input.turnId !== undefined &&
              (typeof input.turnId !== 'string' || !uuid.test(input.turnId))
            ) {
              throw Error('Invalid turn');
            }
            const { thread: fork } = await rpc('thread/fork', {
              ...(input.turnId ? { lastTurnId: input.turnId } : null),
              cwd: source.cwd,
              excludeTurns: true,
              threadId,
            });
            if (source.projectId && fork.projectId !== source.projectId) {
              await rpc('thread/metadata/update', {
                projectId: source.projectId,
                threadId: fork.id,
              }).catch(() => {});
            }
            result = { branchID: fork.id };
          }
        }
        result = { ...result, accepted: true };
        this.changed?.();
      } else {
        const live =
          input.subscribe && !input.action && !input.cursor
            ? this.updates.subscribe(thread, key)
            : undefined;
        const snapshot = await this.read(input, rpc, live);
        result = { ...snapshot, live };
      }
      if (input.action && result && 'accepted' in result && result.accepted) {
        this.updates.signal(thread);
      }
    } catch {
      result = {
        error: input.action
          ? 'This request may have changed. Refresh the chat before trying again.'
          : 'Couldn’t read this chat.',
      };
    }
    const nonce = randomBytes(12),
      out = createCipheriv('aes-256-gcm', key, nonce);
    out.setAAD(Buffer.from('gleam-page-v1'));
    return Buffer.concat([
      nonce,
      out.update(JSON.stringify({ id, ...result })),
      out.final(),
      out.getAuthTag(),
    ]).toString('base64');
  }
  /** @param {Record<string,any>} input @param {import('./contracts.ts').RPC} rpc @param {string} [subscription] */
  async read(input, rpc, subscription) {
    const { action, cursor, thread: threadId } = input;
    if (cursor && (action || typeof cursor !== 'string' || cursor.length > 4096)) {
      throw Error('Invalid page');
    }
    if (isClaude(threadId)) {
      if (!this.claude) {
        throw Error('Unavailable');
      }
      const source = /** @type {import('./contracts.ts').ClaudeThread} */ (
        await this.claude('phoneRead', { threadId })
      );
      if (source.id !== threadId || source.parentId) {
        throw Error('Unavailable');
      }
      const end = cursor ? source.items.findIndex((row) => row.id === cursor) : source.items.length;
      if (end < 0) {
        throw Error('Invalid cursor');
      }
      const start = Math.max(0, end - 40);
      const items = source.items.slice(start, end).flatMap((item) => {
        const row = phoneRow(item, item.receipt);
        if (!row) {
          return [];
        }
        delete row.questions;
        return [row];
      });
      const requests = cursor
        ? []
        : source.requests.filter(
            (r) => r.threadId === threadId && !r.questions.some((q) => q.secret),
          );
      if (action) {
        if (action === 'stop' && source.active && source.turnId && input.turnId === source.turnId) {
          await this.claude('interrupt', { threadId, turnId: source.turnId });
        } else if (action === 'respond') {
          const request = requests.find((r) => r.id === input.requestID);
          if (!request) {
            throw Error('Closed');
          }
          await this.claude('respond', { ...validateAnswer(request, input), threadId });
        } else {
          throw Error('Invalid action');
        }
        return { accepted: true };
      }
      return this.page(input, subscription, {
        active: source.active,
        cursor: start ? source.items[start].id : undefined,
        items,
        readRevision: source.readState?.revision,
        requests,
        turnId: source.turnId,
        unread: source.readState ? !!source.readState.firstUnread : undefined,
      });
    }
    const [{ readState, thread }, page, local, queue] = await Promise.all([
      rpc('thread/read', { includeTurns: false, threadId }),
      rpc('thread/items/list', {
        cursor,
        deferImages: true,
        limit: 40,
        sortDirection: 'desc',
        threadId,
      }),
      cursor ? { requests: [] } : this.companion({ threadId }),
      // Older phones use only their own delivery receipts. Keep queue
      // previews separate from transcript rows and off historical pages.
      input.showQueue && !cursor && !action
        ? rpc('thread/queue/list', { limit: 100, threadId }, 1500).catch(() => undefined)
        : undefined,
    ]);
    if (thread.id !== threadId || thread.path?.includes('/archived_sessions/')) {
      throw Error('Unavailable');
    }
    const active = thread.status.type === 'active';
    /** @type {NonNullable<ReturnType<typeof display>>[]} */
    const items = [];
    let side;
    for (const { item, turnId } of page.data.toReversed()) {
      const row = display(item, turnId);
      if (!row) {
        continue;
      }
      if (row.type === 'user') {
        side = undefined;
      }
      if (row.questions) {
        side = sideQuestion(threadId, row);
        if (side && (this.dismissed.has(side.id) || this.blockers?.questionDismissed(side.id))) {
          side = undefined;
        }
        delete row.questions;
      }
      items.push(row);
    }
    const live = this.streaming.get(threadId);
    if (live && active && !cursor) {
      const row = items.find((r) => r.id === live.id);
      if (!row) {
        items.push({ ...live, text: answerText(live.text, undefined, true) });
      } else if (row.text.length < live.text.length) {
        row.text = answerText(live.text, row.phase, true);
      }
    }
    const pending = cursor
      ? []
      : [...this.requests.values()].flatMap(({ request }) =>
          (request.rootThreadId ?? request.threadId) === threadId ? [request] : [],
        );
    const prompts = pending.concat(local.requests ?? []);
    if (!cursor && side && !prompts.some((r) => r.id === side.id)) {
      prompts.push(side);
    }
    if (side && prompts.some((r) => r.id === side.id)) {
      // The question card already shows the text and choices.
      const index = items.findIndex((row) => row.id === side.itemId);
      if (index >= 0) {
        items.splice(index, 1);
      }
    }
    const requests = prompts.filter(
      (r) =>
        (r.rootThreadId ?? r.threadId) === threadId &&
        !r.questions.some((/** @type {{secret?:boolean}} */ q) => q.secret),
    );
    const turnId = active ? (live?.turnId ?? page.data[0]?.turnId) : undefined;
    if (action) {
      if (action === 'stop' && turnId && input.turnId === turnId) {
        await rpc('turn/interrupt', { threadId, turnId });
      } else if (action === 'respond') {
        const req = requests.find((r) => r.id === input.requestID);
        if (!req) {
          throw Error('Closed');
        }
        const answer = validateAnswer(req, input);
        const localRequest = this.requests.get(req.id);
        if (localRequest) {
          if (!this.requests.delete(req.id)) {
            throw Error('Closed');
          }
          localRequest.reply(localRequest.answer(answer));
        } else if (local.requests?.some((r) => r.id === req.id)) {
          const result = await this.companion({ answer, threadId });
          if (!result.ok) {
            throw Error('Closed');
          }
        } else if (side?.id === req.id && input.dismiss === true) {
          this.dismissed.add(req.id);
          this.blockers?.dismissQuestion(req.id);
        } else if (side?.id === req.id) {
          const content = [
            {
              text: sideReply(req, /** @type {Record<string,string>} */ (answer.answers)),
              text_elements: [],
              type: 'text',
            },
          ];
          if (turnId) {
            await rpc('turn/steer', { expectedTurnId: turnId, input: content, threadId });
          } else {
            await rpc('thread/queue/add', {
              clientUserMessageId: 'gleam-question-' + sha(req.id),
              input: content,
              threadId,
            });
            if (thread.status.type === 'notLoaded') {
              await rpc('thread/resume', { excludeTurns: true, threadId });
            }
          }
        } else {
          throw Error('Closed');
        }
      } else {
        throw Error('Invalid action');
      }
      return { accepted: true };
    }
    const sharedQueue = queue?.data.flatMap(({ clientUserMessageId, id, input }) => {
      if (
        !clientUserMessageId?.startsWith('gleam-desktop-') ||
        page.data.some(({ item }) => item.clientId === clientUserMessageId)
      ) {
        return [];
      }
      const text = input.find((part) => part.type === 'text')?.text?.slice(0, 2000);
      return text ? [{ id, text }] : [];
    });
    const result = {
      active,
      cursor: page.nextCursor ?? undefined,
      items,
      readRevision: readState?.revision,
      requests,
      sharedQueue,
      turnId,
      unread: readState ? !!readState.firstUnread : undefined,
    };
    return this.page(input, subscription, result);
  }

  /** @param {Record<string,any>} input @param {string | undefined} subscription @param {{active:boolean, cursor?:string,items:NonNullable<ReturnType<typeof display>>[],readRevision?:string,requests:import('../codex/types.ts').Request[],turnId?:string,unread?:boolean}} result */
  page(input, subscription, result) {
    const { thread: threadId } = input;
    const { active, items } = result;
    for (const row of items) {
      if (row.type === 'assistant') {
        row.text = row.text.replaceAll(
          /(!?\[([^\]\n]*)\])\((?:<([^>\n]+)>(?:#[^)\n]*)?|((?:\/|~\/|file:\/\/)[^)\n]*?\.html?(?:[?#][^)\n]*)?|[^\s)]+))\)/gi,
          (match, prefix, label, quoted, plain) => {
            const raw = quoted ?? plain;
            const picture = /^(?:\/|file:\/\/).*\.(?:png|jpe?g|webp)$/i.test(raw);
            if (
              !picture &&
              !/^(?:\/|file:\/\/|~\/).*\.html?(?:[?#].*)?$|^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(
                raw,
              )
            ) {
              return match;
            }
            const id = this.registerPreview(threadId, raw);
            if (picture && prefix.startsWith('!') && input.inlineImages) {
              (row.images ??= []).push({ id, label: label || 'Image' });
              return '';
            }
            return (
              (picture ? prefix.replace(/^!/, '') : prefix) + '(gleam-preview://open/' + id + ')'
            );
          },
        );
      }
    }
    const version = sha(JSON.stringify(result));
    const ticket = subscription && this.updates.tickets.get(subscription);
    if (ticket) {
      const last = items.at(-1);
      ticket.active = active;
      ticket.row = last?.type === 'assistant' ? last : undefined;
    }
    return input.version === version ? { unchanged: true } : { ...result, version };
  }
}
