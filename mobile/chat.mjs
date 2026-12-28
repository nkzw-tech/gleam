import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { answerText } from '../codex/blocker.ts';
import { toItem } from '../codex/protocol.ts';
import { question, sideQuestion, sideReply } from '../codex/requests.ts';
import { listThreads } from './messages.mjs';
import { phoneLink, PreviewError } from './phone-links.mjs';

/** @param {string} data */
const sha = (data) => createHash('sha256').update(data).digest('hex');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// The desktop can answer requests that only its own app-server connection received.
// There is no arbitrary RPC passthrough. The companion is optional and local.
/** @returns {Promise<{ok?:boolean,waiting?:string[],requests?:import("../codex/types.ts").Request[],projects?:import("./contracts.ts").Metadata[]}>} @param {object} payload */
export async function desktop(payload) {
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
            socketPath: join(home, entry.name),
            timeout: 1200,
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
  const { id, paths, phase, status, text, type } = view;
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
  if (
    item.type === 'userMessage' &&
    'clientId' in item &&
    typeof item.clientId === 'string' &&
    /^gleam-[a-f0-9]{64}$/.test(item.clientId)
  ) {
    row.receipt = item.clientId.slice(6);
  }
  if (
    item.type === 'userMessage' &&
    row.receipt &&
    text.startsWith('I sent feedback from Gleam on “')
  ) {
    row.text = text.split('. Continue our work')[0];
  }
  if (row.receipt && row.type === 'user') {
    row.text = row.text
      .replace(/^\[Gleam iPhone[^\n]*\]\n\n/, '')
      .replace(
        /^\[Gleam app [a-z0-9][a-z0-9_-]{0,63}(?: at revision [a-f0-9]{64})?\]\n(?:For local data edits,[^\n]*\n)?\n/,
        '',
      );
  }
  if (view.questions?.length) {
    row.questions = view.questions;
  }
  return row;
}
/** @param {import('../codex/types.ts').Request} req @param {Record<string,any>} input */
function validateAnswer(req, input) {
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

export class ChatSession {
  /** @type {import('../codex/blockers.ts').Blockers|undefined} */
  blockers;
  requests = new Map();
  streaming = new Map();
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
  disconnected() {
    this.requests.clear();
    this.streaming.clear();
    this.blockers?.disconnect();
  }
  /** @param {Record<string,any>} message @param {(result?:unknown,error?:unknown)=>void} reply */
  receive(message, reply) {
    const { id, method, params: p = {} } = message;
    if (id != null) {
      const pending = question(method, id, p);
      if (!pending) {
        reply(undefined, { code: -32_601, message: 'Unsupported request' });
        return;
      }
      this.requests.set(pending.request.id, { ...pending, reply });
      this.changed?.();
      return;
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
        'thread/readState/changed',
        'serverRequest/resolved',
      ].includes(method)
    ) {
      this.changed?.();
    }
    if (method === 'serverRequest/resolved') {
      for (const [k, v] of this.requests) {
        if (v.wireId === p.requestId) {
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
      !uuid.test(thread) ||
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
    try {
      if (readOnly && input.action) {
        throw Error('Read only');
      }
      if (input.action === 'data') {
        result = (await this.exchange?.(input)) ?? {};
      } else if (!(await listThreads(rpc, thread)).some((t) => t.id === thread)) {
        result = { error: 'This chat is no longer available.' };
      } else if (input.action === 'dismissBlocker') {
        if (typeof input.turnId !== 'string' || !this.blockers?.dismiss(thread, input.turnId)) {
          throw Error('Blocker changed');
        }
        void this.companion({ blockerChanged: true, threadId: thread }).catch(() => {});
        result = { accepted: true };
        this.changed?.();
      } else if (input.action === 'preview') {
        const raw = this.links.get(thread + ':' + input.preview);
        if (!raw) {
          throw Error('Reopen the conversation.');
        }
        try {
          result = await phoneLink(raw, input.previewOffset, input.version);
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
          if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 240) {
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
        result = { ...result, accepted: true };
        this.changed?.();
      } else {
        result = await this.read(input, rpc);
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
  /** @param {Record<string,any>} input @param {import('./contracts.ts').RPC} rpc */
  async read(input, rpc) {
    const { action, cursor, thread: threadId } = input;
    if (cursor && (action || typeof cursor !== 'string' || cursor.length > 4096)) {
      throw Error('Invalid page');
    }
    const [{ readState, thread }, page, local] = await Promise.all([
      rpc('thread/read', { includeTurns: false, threadId }),
      rpc('thread/items/list', {
        cursor,
        deferImages: true,
        limit: 40,
        sortDirection: 'desc',
        threadId,
      }),
      cursor ? { requests: [] } : this.companion({ threadId }),
    ]);
    if (thread.id !== threadId || thread.path?.includes('/archived_sessions/')) {
      throw Error('Unavailable');
    }
    const active = thread.status.type === 'active';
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
        delete row.questions;
      }
      if (row.type === 'assistant') {
        row.text = row.text.replaceAll(
          /(!?\[([^\]\n]*)\])\((?:<([^>\n]+)>|([^\s)]+))\)/g,
          (match, prefix, label, quoted, plain) => {
            const raw = quoted ?? plain;
            const picture = /^(?:\/|file:\/\/).*\.(?:png|jpe?g|webp)$/i.test(raw);
            if (
              !picture &&
              !/^(?:\/|file:\/\/).*\.html$|^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(
                raw,
              )
            ) {
              return match;
            }
            const id = sha(threadId + String.raw`\n` + raw);
            this.links.set(threadId + ':' + id, raw);
            if (this.links.size > 2048) {
              this.links.delete(this.links.keys().next().value ?? '');
            }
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
          request.threadId === threadId ? [request] : [],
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
        r.threadId === threadId &&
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
    const result = {
      active,
      cursor: page.nextCursor ?? undefined,
      items,
      readRevision: readState?.revision,
      requests,
      turnId,
      unread: readState ? !!readState.firstUnread : undefined,
    };
    const version = sha(JSON.stringify(result));
    return input.version === version ? { unchanged: true } : { ...result, version };
  }
}
