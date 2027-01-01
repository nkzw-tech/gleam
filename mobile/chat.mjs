import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { machineId } from '../agent/machines.ts';
import { capabilitiesFor, protocolVersion, readReceipt, resetsThread } from '../agent/protocol.ts';
import {
  dynamicCall,
  codexEffect,
  FirstTitles,
  ReviewResolutions,
  toolItem,
} from '../agent/tools.ts';
import {
  closedTurns,
  createRelayGraph,
  nextBranchTitle,
  sameItem,
  visibleQueue,
} from '../agent/workspace.ts';
import { ActivityState } from '../codex/activity.ts';
import { answerText } from '../codex/blocker.ts';
import { inspector, picture } from '../codex/inspection.ts';
import { lifecycleEvent, previewTitle, threadStatus, toItem } from '../codex/protocol.ts';
import { Ancestry } from '../codex/reliability.ts';
import { question, sideQuestion, sideReply } from '../codex/requests.ts';
import { reviewLinks } from '../codex/reviewLinks.ts';
import { usage, usageSnapshot } from '../codex/usage.ts';
import { LiveUpdates } from './live.mjs';
import { isClaude, listThreads } from './messages.mjs';
import { phoneLink, PreviewError, previewID, previewMetadata } from './phone-links.mjs';
import { readWidget, widgetPath } from './widgets.mjs';
import { destinationMachine } from './workspacePhone.mjs';

/** @param {string} data */
const sha = (data) => createHash('sha256').update(data).digest('hex');
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

// The desktop can answer requests that only its own app-server connection received.
// There is no arbitrary RPC passthrough. The companion is optional and local.
/** @typedef {import('../agent/protocol.ts').Usage} Usage */
/** @typedef {{claude?:Usage,codex?:Usage}} PhoneUsage */
/**
 * @typedef {{
 *   enabled?: {codex:boolean,claude:boolean},
 *   extras?: import('../agent/protocol.ts').Item[],
 *   insight?: import('../agent/protocol.ts').Insight,
 *   limits?: Usage,
 *   ok?: boolean,
 *   projects?: import('./contracts.ts').Metadata[],
 *   requests?: import('../agent/protocol.ts').Request[],
 *   revision?: number,
 *   threads?: import('./contracts.ts').DesktopThread[],
 *   usage?: PhoneUsage,
 *   waiting?: string[],
 *   workspace?: {icon:import("../agent/machines.ts").MachineIcon,name:string}
 * }} Companion
 */
/** @returns {Promise<Companion>} @param {object} payload @param {AbortSignal} [signal] */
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
            timeout: 'watch' in payload ? 27_000 : 'drop' in payload ? 9000 : 1200,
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
/** @param {import('../agent/protocol.ts').Item} view @param {string} [receipt] */
function phoneRow(view, receipt) {
  const { id, paths, phase, status, text, turnId, type } = view;
  if (!text && !view.pictures?.length && !view.questions?.length) {
    return;
  }
  /** @type {Pick<typeof view,'pictures'|'standalone'|'inspector'|'detail'|'failure'|'exitCode'|'id'|'phase'|'status'|'type'|'text'|'questions'> & {previews?:{id:string,label:string,kind:string}[],images?:{id:string,label:string}[],paths?:string[],receipt?:string,turnId:string,truncated:boolean}} */
  const row = {
    detail: view.detail,
    exitCode: view.exitCode,
    failure: view.failure,
    id,
    inspector: view.inspector,
    phase,
    pictures: view.pictures,
    standalone: view.standalone,
    status,
    text:
      type === 'agent'
        ? (
            view.agents
              ?.map((agent) =>
                [agent.name, agent.status, agent.message?.slice(0, 2000)]
                  .filter(Boolean)
                  .join(' · '),
              )
              .join('\n') || 'Agent activity'
          ).slice(0, 12_000)
        : (view.command || text).slice(0, 96_000),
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
  if (view.questions?.length) {
    row.questions = view.questions;
  }
  return row;
}
/** @param {import('../agent/protocol.ts').Request} req @param {Record<string,any>} input */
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
  return /** @type {import('../agent/protocol.ts').Thread[]} */ (threads).find(
    (t) => t.id === threadId && !t.parentId,
  );
}

/** @param {Usage|undefined} limits @param {number} now */
function expired(limits, now) {
  return [limits?.primary, limits?.secondary].some(
    (window) => window?.reset && window.reset <= now,
  );
}

export class ChatSession {
  /** @param {string} thread @param {string} version @param {string|{name:string,html:string,version:string,sourceID:string}} source */
  async installPreview(thread, version, source) {
    const { spawn } = await import('node:child_process');
    const { fileURLToPath } = await import('node:url');
    const cli = fileURLToPath(new URL('./cli.mjs', import.meta.url));
    const child = spawn(
      process.execPath,
      [
        cli,
        'publish',
        '--from-chat',
        '--thread',
        thread,
        '--version',
        version,
        ...(typeof source === 'string' ? ['--', source] : ['--snapshot']),
      ],
      { stdio: ['pipe', 'pipe', 'ignore'], timeout: 25_000 },
    );
    const output = await new Promise((resolve, reject) => {
      let response = '';
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        response += chunk;
      });
      child.once('error', reject);
      child.once('close', (code) => {
        if (code === 0) {
          resolve(response);
        } else {
          reject(Error('Could not add app.'));
        }
      });
      child.stdin.on('error', reject);
      child.stdin.end(typeof source === 'string' ? undefined : JSON.stringify(source));
    });
    const { id, revision } = JSON.parse(output);
    return { installedApp: { id, revision } };
  }
  /** @type {import('./workspacePhone.mjs').Hub|undefined} */
  hub;

  /** @type {Map<string,import('../agent/protocol.ts').IndexedReview[]>} */
  workspaceReviews = new Map();

  /** @param {import('../agent/protocol.ts').AgentEvent} event */
  workspaceEvent(event) {
    if (!('threadId' in event)) {
      return;
    }
    const { threadId, type } = event;
    if (type === 'reviewIndex') {
      this.workspaceReviews.set(threadId, event.reviews);
    }
    if (type === 'threadChange' && event.change === 'delete') {
      this.workspaceReviews.delete(threadId);
    }
    if (type === 'completed') {
      this.closed.close(threadId, event.turnId);
    }
    if (type === 'delta') {
      if (this.closed.has(threadId, event.turnId)) {
        return;
      }
      this.streaming.delta(event);
    } else if (
      type === 'completed' ||
      type === 'started' ||
      resetsThread(event) ||
      (type === 'item' && event.item.id === this.streaming.get(threadId)?.id)
    ) {
      this.streaming.delete(threadId);
    }
    this.updates.signal(threadId, type === 'delta');
    if (type !== 'delta' && type !== 'item') {
      this.changed?.();
    }
  }

  /** @param {Record<string,any>} input @param {import('../agent/machines.ts').MachineView} machine @param {string|undefined} subscription */
  async workspacePage(input, machine, subscription) {
    const hub = this.hub;
    const { action, cursor, thread: threadId } = input;
    const source = machine.threads.find((t) => t.id === threadId && !t.parentId);
    if (
      !hub ||
      !source ||
      !machine.online ||
      (cursor && (action || typeof cursor !== 'string' || cursor.length > 4096))
    ) {
      throw Error('Unavailable');
    }
    const requests = machine.requests.filter(
      (r) => (r.rootThreadId ?? r.threadId) === threadId && !r.questions.some((q) => q.secret),
    );
    if (action === 'preview' || action === 'reviewChoices' || action === 'addApp') {
      if (!/^[a-f0-9]{64}$/.test(input.preview)) {
        throw Error('Invalid preview');
      }
      const handle = threadId + ':' + input.preview;
      if (!this.links.has(handle)) {
        // A restored app or cached phone page may reference an older turn.
        // Rebuild only from this workspace's conversation, never a supplied path.
        /** @type {import('../agent/protocol.ts').AgentAPI['history']['result']} */
        let page = await hub.call('read', { threadId });
        const scanned = new Set();
        for (;;) {
          for (const item of page.items) {
            if (item.type === 'assistant') {
              this.renderLinks({ ...item }, threadId, input);
            }
          }
          const next = page.cursor;
          if (
            this.links.has(handle) ||
            threadId.startsWith('claude:') ||
            !next ||
            scanned.has(next) ||
            scanned.size >= 9
          ) {
            break;
          }
          scanned.add(next);
          page = await hub.call('history', { cursor: next, threadId });
        }
      }
      const path = this.links.get(handle);
      if (!path) {
        throw Error('Reopen this chat to view the preview.');
      }
      if (action === 'addApp') {
        if (typeof input.version !== 'string' || !/^[a-f0-9]{64}$/.test(input.version)) {
          throw Error('Reopen the latest preview.');
        }
        /** @type {{html:string,name:string,version:string}} */
        const snapshot = await hub.resource(threadId, 'artifact', {
          action: 'snapshot',
          path,
          version: input.version,
        });
        destinationMachine(hub, threadId, true);
        return this.installPreview(threadId, input.version, {
          ...snapshot,
          sourceID: input.preview,
        });
      }
      const request =
        action === 'reviewChoices'
          ? {
              action: 'sync',
              path,
              sync: { base: input.choiceBase, body: input.choiceBody },
              version: input.version,
            }
          : { action: 'read', offset: input.previewOffset ?? 0, path, version: input.version };
      /** @type {Awaited<ReturnType<typeof phoneLink>>} */
      const reply = await hub.resource(threadId, 'artifact', request);
      return reply;
    }
    if (action) {
      if (action === 'changes') {
        return { changes: await hub.call('review', { method: 'changes', threadId }) };
      }
      if (
        action === 'inspect' &&
        typeof input.item === 'string' &&
        typeof input.turnId === 'string'
      ) {
        return {
          inspection:
            (await hub.call('inspect', { itemId: input.item, threadId, turnId: input.turnId })) ??
            {},
        };
      }
      if (action === 'respond') {
        const request = requests.find((r) => r.id === input.requestID);
        if (!request) {
          throw Error('Closed');
        }
        await hub.call('respond', validateAnswer(request, input));
      } else if (action === 'stop' && typeof input.turnId === 'string') {
        // A thread list can predate a turn and can omit its ID.
        const active = await hub.call('read', { threadId });
        if (!active.active || input.turnId !== active.turnId) {
          throw Error('Turn changed.');
        }
        await hub.call('interrupt', { threadId, turnId: active.turnId });
      } else if (
        action === 'mark' &&
        typeof input.unread === 'boolean' &&
        source.readState &&
        source.readState.revision === input.revision
      ) {
        return {
          accepted: true,
          ...readReceipt(
            await hub.call('mark', {
              expectedRevision: input.revision,
              threadId,
              unread: input.unread,
            }),
          ),
        };
      } else if (
        action === 'rename' &&
        typeof input.title === 'string' &&
        input.title.trim() &&
        input.title.length <= 240
      ) {
        await hub.call('rename', { threadId, title: input.title.trim() });
      } else if (action === 'archive' && !source.active) {
        await hub.call('archive', { threadId });
      } else if (action === 'branch' && (!input.turnId || uuid.test(input.turnId))) {
        const fork = await hub.call('branch', {
          cwd: source.cwd,
          lastTurnId: input.turnId,
          projectId: source.projectId,
          threadId,
        });
        const branch = await this.nameBranch(threadId, source.title, fork.id, (title) =>
          hub.call('rename', { threadId: fork.id, title }),
        );
        return { ...branch, accepted: true };
      } else {
        throw Error('Unsupported action');
      }
      return { accepted: true };
    }
    const claude = threadId.startsWith('claude:');
    const page =
      cursor && !claude
        ? { ...source, ...(await hub.call('history', { cursor, threadId })) }
        : await hub.call('read', { threadId });
    let rows = page.items;
    if (claude) {
      const end = cursor ? rows.findIndex((r) => r.id === cursor) : rows.length;
      if (end < 0) {
        throw Error('Invalid page');
      }
      const start = Math.max(0, end - 40);
      page.cursor = start ? rows[start].id : undefined;
      rows = rows.slice(start, end);
    }
    const items = [];
    for (const item of rows) {
      const row = phoneRow(item, item.clientId?.replace(/^gleam-/, ''));
      if (row) {
        delete row.questions;
        delete row.pictures;
        items.push(row);
      }
    }
    const queue =
      !cursor && !claude && input.showQueue && page.active
        ? await hub.call('queue', { threadId }).catch(() => null)
        : null;
    const result = await this.page(input, subscription, {
      active: !!page.active,
      cursor: page.cursor,
      items,
      requests: cursor ? [] : requests,
      sharedQueue: queue
        ?.filter((m) => m.clientId.startsWith('gleam-desktop-'))
        .map(({ queuedId: id, text }) => ({ id, text: text.slice(0, 2000) })),
      ...readReceipt(page.readState),
      insight: page.insight,
      turnId: page.turnId,
      waitingFor: page.waiting,
    });
    return { ...result, canReviewChanges: machine.phone === 'control' && !!source.cwd };
  }

  /** @type {((id: string, title: string) => string) | undefined} */
  branchTitle;

  /** @param {string} id @param {string} title @param {string} branchID @param {(title: string) => Promise<unknown>} rename */
  async nameBranch(id, title, branchID, rename) {
    const branchTitle = this.branchTitle?.(id, title) ?? nextBranchTitle(title, []);
    try {
      await rename(branchTitle);
      return { branchID, branchTitle };
    } catch {
      // The fork succeeded. Retrying the whole request would duplicate it.
      return { branchID };
    }
  }

  activity = new ActivityState();
  /** @type {import('../codex/inspection.ts').Lookup|undefined} */
  lookup;
  /** @type {Promise<void>|undefined} */
  refreshing;

  checkedLimitsAt = 0;

  // Only one source owns each agent's limits. Changing sources invalidates
  // pending reads so a late result cannot restore a disabled account.
  relayCodex = true;
  relayClaude = true;
  nextClaudeRead = 0;
  claudeDirty = true;
  /** @type {Promise<Usage>|undefined} */
  claudeRead;

  /** @param {import('./contracts.ts').RPC | undefined} rpc @param {Companion} companion */
  accountUsage(rpc, companion) {
    const codex = companion.enabled?.codex !== false;
    const claude = companion.enabled?.claude !== false;
    const relayCodex = !companion.usage && codex && !!rpc;
    const relayClaude = !companion.usage && claude && !!this.claude;
    if (this.relayCodex !== relayCodex) {
      this.refreshing = undefined;
      this.checkedLimitsAt = 0;
    }
    if (this.relayClaude !== relayClaude) {
      this.claudeRead = undefined;
      this.nextClaudeRead = 0;
      this.claudeDirty = true;
    }
    // A complete desktop snapshot replaces both accounts. On a handoff,
    // retain only the windows still owned by the same live connection.
    const previous = this.streaming.readLimits();
    const next = {
      claudeUsage: claude ? companion.usage?.claude : undefined,
      usage: codex ? companion.usage?.codex : undefined,
    };
    if (relayClaude && this.relayClaude) {
      next.claudeUsage = previous.claudeUsage;
    }
    if (relayCodex && this.relayCodex) {
      next.usage = previous.usage;
    }
    if (!isDeepStrictEqual(next, previous)) {
      this.streaming.updateLimits(next);
    }
    this.relayCodex = relayCodex;
    this.relayClaude = relayClaude;
    const { claudeUsage, usage } = this.streaming.readLimits();
    const now = Date.now();
    if (relayCodex && rpc && (now - this.checkedLimitsAt >= 300_000 || expired(usage, now))) {
      void this.refreshLimits(rpc);
    }
    const call = this.claude;
    if (
      relayClaude &&
      call &&
      now >= this.nextClaudeRead &&
      (this.claudeDirty || expired(claudeUsage, now))
    ) {
      this.nextClaudeRead = now + 30_000;
      this.claudeDirty = false;
      const read = call('usage', {});
      this.claudeRead = read;
      void read
        .then((limits) => {
          if (this.claudeRead === read && call === this.claude && limits) {
            this.streaming.updateLimits({ claudeUsage: limits });
            this.changed?.();
          }
        })
        .catch(() => {});
    }
    return usage || claudeUsage ? { claude: claudeUsage, codex: usage } : undefined;
  }

  // A relay can outlive the desktop. Share one read with the in-chat limit
  // notice and never hold up delivery of the directory while it completes.
  /** @param {import('./contracts.ts').RPC} rpc */
  async refreshLimits(rpc) {
    if (!this.relayCodex || this.refreshing || Date.now() - this.checkedLimitsAt < 30_000) {
      return this.refreshing;
    }
    this.checkedLimitsAt = Date.now();
    const before = this.streaming.readLimits().usage;
    const read = rpc('account/rateLimits/read', { excludeResetCreditDetails: true }, 1800)
      .then((data) => {
        if (this.refreshing !== read || !data?.rateLimits) {
          return;
        }
        const limits = data.rateLimitsByLimitId?.codex ?? data.rateLimits;
        this.streaming.updateLimits({
          usage: usageSnapshot(limits, before, this.streaming.readLimits().usage),
        });
        this.changed?.();
      })
      .catch(() => {})
      .finally(() => {
        if (this.refreshing === read) {
          this.refreshing = undefined;
        }
      });
    this.refreshing = read;
    return read;
  }

  /** @type {Map<string,import('../codex/inspection.ts').Target & {index:number}>} */
  pictures = new Map();
  /** @type {{handle:string,bytes:Buffer,version:string}|undefined} */
  currentPicture;
  /** @param {import('./contracts.ts').RPC} rpc @param {string} handle @param {Record<string,any>} input */
  async photo(rpc, handle, input) {
    const ref = this.pictures.get(handle);
    if (!ref) {
      throw Error('Unavailable');
    }
    let cached = this.currentPicture;
    if (cached?.handle !== handle) {
      const data = await picture(this.lookup ?? rpc, ref);
      if (!data) {
        throw Error('Unavailable');
      }
      const bytes = Buffer.from(data.slice(data.indexOf(',') + 1), 'base64');
      cached = { bytes, handle, version: createHash('sha256').update(bytes).digest('hex') };
      this.currentPicture = cached;
    }
    const { bytes, version } = cached;
    const offset = input.previewOffset ?? 0;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset >= bytes.length ||
      offset % 1_500_000 !== 0 ||
      (offset && input.version !== version)
    ) {
      throw Error('Invalid offset');
    }
    return {
      chunk: bytes.subarray(offset, offset + 1_500_000).toString('base64'),
      picture: true,
      total: bytes.length,
      version,
    };
  }
  /** @type {((id:string,clientId?:string)=>import('../agent/tools.ts').ToolScope) | undefined} */
  toolScope;
  /** @type {Map<string,string>} */
  turnClients = new Map();
  titles = new FirstTitles();
  resolving = new ReviewResolutions();
  /** @param {string} thread @param {string} turn @param {string} status */
  finishReview(thread, turn, status) {
    for (const token of this.resolving.finish(thread, turn, status)) {
      void this.reviews?.resolveToken(thread, token).catch(() => {});
    }
  }
  /** @type {import('../codex/reviewIndex.ts').ReviewIndex | undefined} */
  reviews;
  /** @type {import('../agent/repositories.ts').RepositoryTracker|undefined} */
  repositories;

  /** @type {ReturnType<ConnectClaude>['call'] | undefined} */
  claude;
  /** @param {import('../agent/protocol.ts').AgentEvent} event */
  receiveClaude(event) {
    if (!('threadId' in event) || !isClaude(event.threadId)) {
      return;
    }
    const { threadId, type } = event;
    if (type === 'completed') {
      this.claudeDirty = true;
      this.closed.close(threadId, event.turnId);
    }
    if (type === 'delta' && this.closed.has(threadId, event.turnId)) {
      return;
    }
    if (type === 'started' || type === 'completed') {
      void this.repositories?.track(threadId, type === 'started' ? 'begin' : 'finish');
    }
    if (resetsThread(event)) {
      this.resetThread(event);
    }
    if (type === 'item' && event.item.resolvedReview) {
      this.resolving.add(threadId, event.item.turnId, event.item.resolvedReview);
    }
    if (type === 'completed') {
      this.finishReview(threadId, event.turnId, event.status);
    }
    if (type === 'item' && event.item.type === 'assistant') {
      void this.reviews?.record(threadId, event.item.id, event.item.text).catch(() => {});
    }
    if (type === 'delta') {
      this.streaming.delta(event);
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
  /** @param {Record<string,any>} input @param {import('../agent/protocol.ts').Thread} source */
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
      return readReceipt(next);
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
      return this.nameBranch(threadId, source.title, fork.id, (title) =>
        call('rename', { threadId: fork.id, title }),
      );
    }
    return {};
  }
  /** @type {import('../codex/blockers.ts').Blockers|undefined} */
  blockers;
  /** @type {import('../codex/drafts.ts').PromptDrafts|undefined} */
  prompts;
  ancestry = new Ancestry();
  requests = new Map();
  closed = closedTurns();
  streaming = createRelayGraph();
  updates = new LiveUpdates();
  dismissed = new Set();
  answering = new Set();
  /** @type {Map<string,{head:string,turnId:string,question?:import('../agent/protocol.ts').Request}>} */
  questionHeads = new Map();
  // Only the latest question since the last user input can be answered.
  // Stop at the last inspected head on append. A reply rechecks the actual
  // history so a stale card cannot steer a newer turn.
  /** @param {string} threadId @param {import('./contracts.ts').ItemPage} page @param {import('./contracts.ts').RPC} rpc @param {boolean} fresh */
  async findQuestion(threadId, page, rpc, fresh) {
    const first = page.data[0];
    if (!first) {
      return;
    }
    const previous = fresh ? undefined : this.questionHeads.get(threadId);
    const seen = new Set();
    let question;
    pages: for (;;) {
      for (const { item, turnId } of page.data) {
        if (turnId !== first.turnId || item.type === 'userMessage') {
          break pages;
        }
        if (item.type === 'agentMessage' && item.questions?.length) {
          const view = toItem(item, turnId, new Map());
          if (view) {
            question = sideQuestion(threadId, view);
          }
          break pages;
        }
        if (previous?.turnId === turnId && previous.head === item.id) {
          question = previous.question;
          break pages;
        }
      }
      const cursor = page.nextCursor;
      if (!cursor) {
        break;
      }
      if (seen.has(cursor)) {
        return;
      }
      seen.add(cursor);
      const older = await rpc(
        'thread/items/list',
        {
          cursor,
          deferImages: true,
          limit: 40,
          sortDirection: 'desc',
          threadId,
        },
        2500,
      ).catch(() => undefined);
      // Don't cache an incomplete scan or hold the chat hostage to older history.
      if (!older) {
        return;
      }
      page = older;
    }
    this.questionHeads.delete(threadId);
    if (this.questionHeads.size >= 64) {
      this.questionHeads.delete(this.questionHeads.keys().next().value ?? '');
    }
    this.questionHeads.set(threadId, { head: first.item.id, question, turnId: first.turnId });
    return this.openQuestion(threadId);
  }
  /** @param {string} threadId */
  openQuestion(threadId) {
    const question = this.questionHeads.get(threadId)?.question;
    if (
      question &&
      !this.dismissed.has(question.id) &&
      !this.blockers?.questionDismissed(question.id)
    ) {
      return question;
    }
  }
  seen = new Map();
  /** @type {Map<string,string>} */
  links = new Map();
  /** @type {((input:Record<string,unknown>)=>Promise<object>)|undefined} */
  exchange;
  /** @type {((key:Buffer, file:any)=>Promise<object>)|undefined} */
  upload;
  /** @type {(()=>void)|undefined} */
  changed;
  /** @type {((thread:string,model:string,fast:boolean)=>void)|undefined} */
  speed;
  /** @type {((receipt:string)=>void)|undefined} */
  started;
  /** @param {Buffer} key */
  constructor(key, companion = desktop) {
    this.key = key;
    this.companion = companion;
  }
  /** @param {string} thread @param {string[]} ids @param {import('./contracts.ts').RPC} rpc */
  async restorePreviews(thread, ids, rpc, olderImages = false) {
    const missing = new Set(
      ids.filter(
        (id) => !this.links.has(thread + ':' + id) && !this.pictures.has(thread + ':' + id),
      ),
    );
    if (!missing.size) {
      return;
    }
    // Recover handles after reconnect from this chat, never from a client path.
    for (const review of this.reviews?.list(thread) ?? []) {
      if (missing.delete(previewID(thread, review.path))) {
        this.registerPreview(thread, review.path);
      }
    }
    if (!missing.size) {
      return;
    }
    const input = { inlineImages: true, richMedia: true, thread, visualSearch: true };
    const latest = await this.read(input, rpc);
    if (!olderImages || !capabilitiesFor(thread).imageHistory || !('cursor' in latest)) {
      return;
    }
    // A phone can reopen up to 400 cached rows after a relay restart. Rebuild
    // their opaque handles from this chat only, never from client-supplied paths.
    let cursor = latest.cursor;
    const scanned = new Set();
    while (cursor && scanned.size < 9 && !scanned.has(cursor)) {
      for (const id of missing) {
        if (this.links.has(thread + ':' + id) || this.pictures.has(thread + ':' + id)) {
          missing.delete(id);
        }
      }
      if (!missing.size) {
        break;
      }
      scanned.add(cursor);
      const page = await rpc('thread/items/list', {
        cursor,
        deferImages: true,
        limit: 40,
        sortDirection: 'desc',
        threadId: thread,
      });
      for (const { item, turnId } of page.data) {
        if (item.type === 'agentMessage') {
          const row = display(item, turnId);
          if (row) {
            this.renderLinks(row, thread, input);
          }
        } else if (['userMessage', 'imageGeneration', 'imageView'].includes(item.type)) {
          for (const { index } of display(item, turnId)?.pictures ?? []) {
            this.registerPicture(thread, turnId, item.id, index);
          }
        }
      }
      cursor = page.nextCursor;
    }
  }
  /** @param {string} threadId @param {string} turnId @param {string} itemId @param {number} index */
  registerPicture(threadId, turnId, itemId, index) {
    const id = sha(JSON.stringify([threadId, turnId, itemId, index]));
    this.pictures.set(threadId + ':' + id, { index, itemId, threadId, turnId });
    if (this.pictures.size > 2048) {
      this.pictures.delete(this.pictures.keys().next().value ?? '');
    }
    return id;
  }
  /** @param {string} thread @param {string} raw */
  registerPreview(thread, raw) {
    const id = previewID(thread, raw);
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
      const entries = new Map(row?.mockups.map((m) => [m.path, m]));
      for (const review of (machineId(thread.id)
        ? this.workspaceReviews.get(thread.id)
        : this.reviews?.list(thread.id)) ?? []) {
        if (review.remaining === 0) {
          entries.delete(review.path);
        } else {
          entries.set(review.path, review);
        }
      }
      if (entries.size) {
        Object.assign(thread, {
          mockups: [...entries.values()].map(({ label, path, revision }) => ({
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
    this.repositories?.disconnect();
    this.resolving.clear();
    this.updates.signal();
    this.activity.clear();
    this.questionHeads.clear();
    this.currentPicture = undefined;
    this.refreshing = undefined;
    this.checkedLimitsAt = 0;
    this.ancestry = new Ancestry();
    this.requests.clear();
    this.streaming.clear();
    this.claudeRead = undefined;
    this.claudeDirty = true;
    this.turnClients.clear();
    this.titles.clear();
    this.blockers?.disconnect();
  }
  /** @param {import('../agent/protocol.ts').ThreadReset} event */
  resetThread(event) {
    this.resolving.delete(event.threadId);
    this.titles.cancel(event.threadId);
    this.activity.reset(event.threadId);
    this.streaming.delete(event.threadId);
    this.questionHeads.delete(event.threadId);
    for (const [id, { request }] of this.requests) {
      if (request.threadId === event.threadId || request.rootThreadId === event.threadId) {
        this.requests.delete(id);
        this.updates.signal(request.rootThreadId ?? request.threadId);
      }
    }
    if (event.change === 'delete') {
      this.reviews?.forget(event.threadId);
    }
    if (event.change === 'revert') {
      this.reviews?.invalidate(event.threadId);
    }
    return this.blockers?.reset(event);
  }
  /** @param {Record<string,any>} message @param {(result?:unknown,error?:unknown)=>void} reply */
  receive(message, reply) {
    const { id, method, params: p = {} } = message;
    if (
      (method === 'item/started' || method === 'item/completed') &&
      p.item?.type === 'userMessage' &&
      p.item.clientId &&
      p.turnId
    ) {
      this.turnClients.set(p.threadId + ':' + p.turnId, p.item.clientId);
    }
    if (method === 'turn/completed' && p.turn) {
      this.titles.cancel(p.threadId, p.turn.id);
      this.turnClients.delete(p.threadId + ':' + p.turn.id);
    } else if (method === 'thread/name/updated') {
      this.titles.cancel(p.threadId);
    }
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
      if (
        method === 'item/tool/call' &&
        typeof p.tool === 'string' &&
        p.tool.startsWith('gleam_')
      ) {
        void dynamicCall(
          {
            device: 'iphone',
            ...this.toolScope?.(p.threadId, this.turnClients.get(p.threadId + ':' + p.turnId)),
            setTitle: this.titles.forTurn(p.threadId, p.turnId),
          },
          p,
        )
          .then((result) => reply(result))
          .catch(() => {});
        return;
      }
      const pending = question(method, id, p);
      if (!pending) {
        reply(undefined, { code: -32_601, message: 'Unsupported request' });
        return;
      }
      this.ancestry.route(pending.request);
      this.updates.signal(pending.request.rootThreadId ?? pending.request.threadId);
      this.requests.set(pending.request.id, { ...pending, reply });
      this.changed?.();
      return pending.request.id;
    }
    if (this.relayCodex && method === 'account/updated') {
      this.refreshing = undefined;
      this.checkedLimitsAt = 0;
      this.streaming.updateLimits({ usage: undefined });
      this.changed?.();
    }
    if (this.activity.receive(method, p)) {
      this.updates.signal(p.threadId);
    }
    if (
      this.relayCodex &&
      method === 'account/rateLimits/updated' &&
      p.rateLimits &&
      (!p.rateLimits.limitId || p.rateLimits.limitId === 'codex')
    ) {
      this.streaming.updateLimits({
        usage: usage(p.rateLimits, this.streaming.readLimits().usage),
      });
      this.changed?.();
    }
    if (method === 'turn/completed' && p.turn) {
      this.closed.close(p.threadId, p.turn.id);
    }
    if (method === 'item/agentMessage/delta' && this.closed.has(p.threadId, p.turnId)) {
      return;
    }
    const event = lifecycleEvent(method, p);
    if (event?.type === 'threadSettings') {
      this.speed?.(event.threadId, event.model, p.threadSettings.serviceTier === 'priority');
    }
    if (method === 'item/agentMessage/delta') {
      this.updates.signal(p.threadId, true);
    } else if (
      (event && 'threadId' in event) ||
      [
        'item/started',
        'item/completed',
        'turn/started',
        'turn/completed',
        'thread/closed',
        'serverRequest/resolved',
      ].includes(method)
    ) {
      this.updates.signal(p.threadId);
    }
    if (method === 'turn/started' || method === 'turn/completed' || method === 'thread/closed') {
      void this.repositories?.track(
        p.threadId,
        method === 'turn/started' ? 'begin' : method === 'turn/completed' ? 'finish' : 'cancel',
      );
    }
    if (method === 'turn/started' || (event?.type === 'status' && event.active)) {
      this.reviews?.invalidate(p.threadId);
    }
    if (method === 'item/completed' && p.item) {
      const data = codexEffect(p.item);
      if (data?.kind === 'resolved') {
        this.resolving.add(p.threadId, p.turnId, data.token);
      }
      const text = data
        ? toolItem(p.item.id, p.turnId, data).text
        : p.item.type === 'agentMessage'
          ? p.item.text
          : undefined;
      if (text) {
        void this.reviews?.record(p.threadId, p.item.id, text).catch(() => {});
      }
    }
    if (method === 'turn/completed' && p.turn) {
      this.finishReview(p.threadId, p.turn.id, p.turn.status);
    }
    const change = resetsThread(event)
      ? this.resetThread(event)
      : this.blockers?.receive(method, p);
    if (change) {
      // The Mac may not be subscribed to a phone-initiated turn.
      void this.companion({ blockerChanged: true, threadId: change.threadId }).catch(() => {});
    }
    if (
      (event && event.type !== 'queue') ||
      ['turn/started', 'turn/completed', 'thread/started', 'serverRequest/resolved'].includes(
        method,
      )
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
      this.streaming.delta({
        id: p.itemId,
        text: p.delta,
        threadId: p.threadId,
        turnId: p.turnId,
        type: 'delta',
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
  /** @param {import('../electron/bridge.ts').MobileDrop} drop */
  async applyDrop(drop) {
    const { ok } = await this.companion({ drop });
    if (!ok) {
      return {
        error: 'Open the latest Gleam on your Mac and refresh the chat list before trying again.',
      };
    }
    this.changed?.();
    return { accepted: true };
  }
  /** @param {string} sealed @param {import('./contracts.ts').RPC} rpc @param {((frame:string)=>boolean)=} emit */
  async handle(sealed, rpc, key = this.key, readOnly = false, emit) {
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
        (typeof thread === 'string' && (uuid.test(thread) || machineId(thread))) ||
        isClaude(thread) ||
        (thread === 'directory' &&
          ((typeof input.directory === 'string' && !input.action) ||
            input.action === 'reorder' ||
            input.action === 'upload'))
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
    let sequence;
    let result;
    const claude = isClaude(thread);
    try {
      if (
        readOnly &&
        input.action &&
        !['visualSearch', 'changes', 'preview'].includes(input.action)
      ) {
        throw Error('Read only');
      }
      const machine = machineId(thread)
        ? destinationMachine(
            this.hub,
            thread,
            !!input.action && !['inspect', 'preview'].includes(input.action),
          )
        : undefined;
      const source =
        !machine && claude && this.claude ? await listedClaude(this.claude, thread) : undefined;
      if (machine && !(typeof input.listen === 'string' && !input.action)) {
        const live =
          input.subscribe && !input.action && !input.cursor
            ? this.updates.subscribe(thread, key)
            : undefined;
        result = { ...(await this.workspacePage(input, machine, live)), live };
      } else if (!machine && claude && !source) {
        result = { error: 'This chat is no longer available.' };
      } else if (thread === 'directory') {
        if (input.action === 'upload') {
          if (!this.upload) {
            throw Error('Upload unavailable.');
          }
          result = await this.upload(key, input.upload);
        } else if (input.action === 'reorder') {
          const { before, projectID: id } = input;
          if (
            typeof id !== 'string' ||
            !uuid.test(id) ||
            id === before ||
            (before !== undefined && (typeof before !== 'string' || !uuid.test(before)))
          ) {
            throw Error('Invalid project');
          }
          result = await this.applyDrop({ before, id, type: 'project' });
        } else {
          result = await this.updates.directoryChange(input.directory);
        }
      } else if (typeof input.listen === 'string' && !input.action) {
        if (emit && input.stream === true) {
          // Bounded subscriptions fit inside the existing SSH and Worker deadlines.
          // A continuation ticket bridges the gap while the phone renews.
          sequence = 0;
          const until = now + 8500;
          let ticket = input.listen;
          for (;;) {
            const frame = await this.updates.next(ticket, thread, key, this.streaming, (row) => {
              this.renderLinks(row, thread, input, true);
              if (machine) {
                return Promise.resolve();
              }
              return this.describePreviews([row], thread, input.visualSearch === true);
            });
            if (!frame.live || frame.unchanged || Date.now() >= until) {
              result = frame;
              break;
            }
            if (!emit(this.sealPage(key, { id, sequence, ...frame }))) {
              this.updates.tickets.delete(frame.live);
              throw Error('Stream closed');
            }
            sequence++;
            ticket = frame.live;
          }
        } else {
          result = await this.updates.next(input.listen, thread, key, this.streaming);
        }
      } else if (input.action === 'data' && !claude) {
        result = (await this.exchange?.(input)) ?? {};
      } else if (!claude && !(await listThreads(rpc, thread)).some((t) => t.id === thread)) {
        result = { error: 'This chat is no longer available.' };
      } else if (
        input.action === 'inspect' &&
        typeof input.turnId === 'string' &&
        typeof input.item === 'string'
      ) {
        const target = { itemId: input.item, threadId: thread, turnId: input.turnId };
        const inspection = claude
          ? await this.claude?.('inspect', target)
          : await inspector(this.lookup ?? rpc, target);
        result = { inspection: inspection ?? {} };
      } else if (input.action === 'move') {
        const project = input.projectID;
        if (typeof project !== 'string' || (project !== 'gleam:chats' && !uuid.test(project))) {
          throw Error('Invalid destination');
        }
        result = await this.applyDrop({ id: thread, project, type: 'thread' });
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
      } else if (input.action === 'widget') {
        try {
          result = readWidget(
            input.preview,
            this.links.get(thread + ':' + input.preview),
            (raw) => previewID(thread, raw),
            input.widgetEdits ?? [],
          );
        } catch {
          result = { error: 'Couldn’t load the widget. Check the file on your Mac.' };
        }
      } else if (input.action === 'changes') {
        if (!this.repositories?.has(thread)) {
          throw Error('Chat unavailable');
        }
        result = { changes: await this.repositories.changes(thread) };
      } else if (input.action === 'visualSearch') {
        const ids = input.visualIDs;
        if (
          !Array.isArray(ids) ||
          ids.length > 8 ||
          ids.some((id) => typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id))
        ) {
          throw Error('Invalid preview list');
        }
        await this.restorePreviews(thread, ids, rpc);
        const visuals = [];
        for (const id of new Set(ids)) {
          const raw = this.links.get(thread + ':' + id);
          if (!raw) {
            continue;
          }
          const info = await previewMetadata(raw).catch(() => undefined);
          if (info) {
            visuals.push({
              id,
              searchText: info.searchText ?? '',
              searchVersion: info.searchVersion,
            });
          }
        }
        result = { visuals };
      } else if (['preview', 'reviewChoices', 'addApp'].includes(input.action)) {
        if (!/^[a-f0-9]{64}$/.test(input.preview)) {
          throw Error('Invalid preview');
        }
        const handle = thread + ':' + input.preview;
        await this.restorePreviews(thread, [input.preview], rpc, input.action !== 'reviewChoices');
        const raw = this.links.get(handle);
        if (readOnly && (!raw || /^https?:/i.test(raw))) {
          throw Error('Read only');
        }
        if (input.action === 'addApp') {
          if (!raw || typeof input.version !== 'string' || !/^[a-f0-9]{64}$/.test(input.version)) {
            throw Error('Open the latest preview to add it to Apps.');
          }
          result = await this.installPreview(thread, input.version, raw);
        } else if (!raw && this.pictures.has(handle) && !claude && input.action === 'preview') {
          result = await this.photo(rpc, handle, input);
        } else {
          if (!raw) {
            throw Error('Reopen the conversation.');
          }
          try {
            result = await phoneLink(
              raw,
              input.previewOffset,
              input.version,
              input.largeHTML === true,
              input.action === 'reviewChoices'
                ? { base: input.choiceBase, body: input.choiceBody }
                : undefined,
            );
            if (input.action === 'reviewChoices') {
              await this.reviews?.refresh(thread).catch(() => {});
            }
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
            result = readReceipt(next);
          } else if (input.action === 'rename') {
            if (
              typeof input.title !== 'string' ||
              !input.title.trim() ||
              input.title.length > 240
            ) {
              throw Error('Invalid title');
            }
            this.titles.cancel(threadId);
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
            result = await this.nameBranch(
              threadId,
              source.name || previewTitle(source.preview ?? ''),
              fork.id,
              (name) => rpc('thread/name/set', { name, threadId: fork.id }),
            );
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
        error:
          input.action === 'addApp'
            ? 'Couldn’t add this version. Check your Mac’s connection and reopen the latest preview.'
            : input.action
              ? 'This request may have changed. Refresh the chat before trying again.'
              : 'Couldn’t read this chat.',
      };
    }
    return this.sealPage(key, { id, sequence, ...result });
  }

  /** @param {Buffer} key @param {object} result */
  sealPage(key, result) {
    const nonce = randomBytes(12),
      out = createCipheriv('aes-256-gcm', key, nonce);
    out.setAAD(Buffer.from('gleam-page-v1'));
    return Buffer.concat([
      nonce,
      out.update(JSON.stringify(result)),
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
        await this.claude('phoneRead', { cursor, paged: true, threadId })
      );
      if (source.id !== threadId || source.parentId) {
        throw Error('Unavailable');
      }
      // A running older host still returns an unpaged session.
      let rows = source.items;
      let next = source.nextCursor ?? undefined;
      if (source.nextCursor === undefined) {
        const end = cursor ? rows.findIndex((row) => row.id === cursor) : rows.length;
        if (end < 0) {
          throw Error('Invalid cursor');
        }
        const start = Math.max(0, end - 40);
        next = start ? rows[start].id : undefined;
        rows = rows.slice(start, end);
      }
      const items = rows.flatMap((item) => {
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
        cursor: next,
        items,
        ...readReceipt(source.readState),
        requests,
        turnId: source.turnId,
      });
    }
    // A live request belongs to its connection, independently of transcript
    // availability. handle() has checked device permissions and thread membership.
    const localRequest = action === 'respond' && this.requests.get(input.requestID);
    if (localRequest) {
      const req = localRequest.request;
      if (
        (req.rootThreadId ?? req.threadId) !== threadId ||
        req.questions.some((/** @type {{secret?:boolean}} */ q) => q.secret)
      ) {
        throw Error('Closed');
      }
      const answer = validateAnswer(req, input);
      if (!this.requests.delete(req.id)) {
        throw Error('Closed');
      }
      localRequest.reply(localRequest.answer(answer));
      this.changed?.();
      return { accepted: true };
    }
    const companion = cursor
      ? Promise.resolve({ extras: [], insight: undefined, limits: undefined, requests: [] })
      : this.companion({ threadId });
    if (action === 'respond') {
      const req = (await companion).requests?.find((r) => r.id === input.requestID);
      if (req) {
        if (
          (req.rootThreadId ?? req.threadId) !== threadId ||
          req.questions.some((q) => q.secret)
        ) {
          throw Error('Closed');
        }
        const answer = validateAnswer(req, input);
        const result = await this.companion({ answer, threadId });
        if (!result.ok) {
          throw Error('Closed');
        }
        return { accepted: true };
      }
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
      companion,
      // Older phones use only their own delivery receipts. Keep queue
      // previews separate from transcript rows and off historical pages.
      input.showQueue && !cursor && !action
        ? rpc('thread/queue/list', { limit: 100, threadId }, 1500).catch(() => undefined)
        : undefined,
    ]);
    if (thread.id !== threadId || thread.path?.includes('/archived_sessions/')) {
      throw Error('Unavailable');
    }
    const { active, waiting } = threadStatus(thread.status);
    /** @type {NonNullable<ReturnType<typeof display>>[]} */
    const items = [];
    const side = cursor
      ? this.openQuestion(threadId)
      : action && action !== 'respond'
        ? undefined
        : await this.findQuestion(threadId, page, rpc, !!action);
    const live = this.streaming.get(threadId);
    let hideLive = false;
    for (const { item, turnId } of page.data.toReversed()) {
      // The current answer can already be in history without a status.
      const matchesLive = live && sameItem(live, { id: item.id, turnId });
      if (
        active &&
        !cursor &&
        (matchesLive || item === page.data[0]?.item) &&
        item.type === 'agentMessage' &&
        item.text &&
        !item.questions?.length &&
        !answerText(item.text, item.phase, item.status !== 'completed')
      ) {
        // Don't reinsert a hidden row from a partial stream after reconnecting.
        if (matchesLive && !live.text.startsWith(item.text)) {
          hideLive = true;
        }
        continue;
      }
      const row = display(item, turnId);
      if (row) {
        delete row.questions;
        items.push(row);
      }
    }
    const latest = page.data[0]?.turnId;
    // A cold relay did not receive the terminal error. Item pages omit it.
    if (
      input.showActivity &&
      !active &&
      !action &&
      !cursor &&
      latest &&
      this.activity.get(threadId)?.turnId !== latest &&
      local.insight?.turnId !== latest
    ) {
      const summary = await rpc(
        'thread/turns/list',
        {
          deferImages: true,
          itemsView: 'summary',
          limit: 1,
          sortDirection: 'desc',
          threadId,
        },
        1800,
      ).catch(() => undefined);
      const turn = summary?.data[0];
      if (turn?.id === latest && this.activity.get(threadId)?.turnId !== latest) {
        this.activity.receive('turn/completed', {
          threadId,
          turn: { error: turn.error, id: latest },
        });
      }
    }
    const own = this.activity.get(threadId);
    const source = [own, local.insight].filter(
      (v) => v && (!latest || v.turnId === latest || (!v.turnId && v.notice)),
    );
    const insight =
      cursor || !source.length
        ? undefined
        : (source.find((s) => s?.error || s?.retry || s?.compacting) ??
          source.find((s) => s?.context || s?.notice) ??
          source[0]);
    if (this.relayCodex && insight?.problem === 'limit') {
      const { usage } = this.streaming.readLimits();
      if (!usage?.primary && !usage?.secondary) {
        // Older companions only share Codex limits with an individual chat.
        if (local.limits?.primary || local.limits?.secondary) {
          this.streaming.updateLimits({ usage: local.limits });
        } else {
          await this.refreshLimits(rpc);
        }
      }
    }
    if (active && insight?.compacting && latest) {
      const current = items.find(
        (item) => item.turnId === latest && item.id === insight.compacting,
      );
      const next = display(
        { id: insight.compacting, status: 'inProgress', type: 'contextCompaction' },
        latest,
      );
      if (current) {
        Object.assign(current, next);
      } else if (next) {
        items.push(next);
      }
    }
    const turns = new Set(items.map((i) => i.turnId));
    for (const entry of [...(local.extras ?? []), ...this.activity.history(threadId)]) {
      if (!turns.has(entry.turnId)) {
        continue;
      }
      const row = phoneRow(entry);
      if (!row) {
        continue;
      }
      const old = items.findIndex((i) => sameItem(i, row));
      if (old >= 0) {
        items[old] = row;
      } else {
        items.splice(items.findLastIndex((i) => i.turnId === entry.turnId) + 1, 0, row);
      }
    }
    const pending = cursor
      ? []
      : [...this.requests.values()].flatMap(({ request }) =>
          (request.rootThreadId ?? request.threadId) === threadId ? [request] : [],
        );
    const prompts = pending.concat(local.requests ?? []);
    // The card may refer to an item on an earlier page. The shared selector
    // hides that copy but exposes controls only on the latest page.
    if (side && !prompts.some((r) => r.id === side.id)) {
      prompts.push(side);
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
      } else if (
        action === 'steer' &&
        turnId &&
        (input.turnId === undefined || input.turnId === turnId)
      ) {
        await steerQueued(rpc, threadId, turnId, input.receipt);
        this.started?.(input.receipt);
      } else if (action === 'respond') {
        const req = requests.find((r) => r.id === input.requestID);
        if (!req) {
          throw Error('Closed');
        }
        const answer = validateAnswer(req, input);
        if (side?.id !== req.id || this.answering.has(req.id) || this.dismissed.has(req.id)) {
          throw Error('Closed');
        }
        if (input.dismiss === true) {
          this.dismissed.add(req.id);
          this.blockers?.dismissQuestion(req.id);
        } else {
          this.answering.add(req.id);
          try {
            const content = [
              {
                text: sideReply(req, /** @type {Record<string,string>} */ (answer.answers)),
                text_elements: [],
                type: 'text',
              },
            ];
            const clientUserMessageId = 'gleam-question-' + sha(req.id);
            if (turnId && turnId !== latest) {
              throw Error('Closed');
            }
            if (turnId) {
              await rpc('turn/steer', {
                clientUserMessageId,
                expectedTurnId: turnId,
                input: content,
                threadId,
              });
            } else {
              await rpc('thread/queue/add', {
                clientUserMessageId,
                input: content,
                threadId,
              });
            }
            this.dismissed.add(req.id);
            this.blockers?.dismissQuestion(req.id);
            if (!turnId && thread.status.type === 'notLoaded') {
              await rpc('thread/resume', { excludeTurns: true, threadId });
            }
          } finally {
            this.answering.delete(req.id);
          }
        }
      } else {
        throw Error('Invalid action');
      }
      return { accepted: true };
    }
    const sharedQueue =
      queue &&
      visibleQueue(
        queue.data.map(({ clientUserMessageId: clientId, id, input }) => ({ clientId, id, input })),
        page.data.map(({ item }) => ({ clientId: item.clientId })),
      ).flatMap(({ clientId, id, input }) => {
        if (!clientId?.startsWith('gleam-desktop-')) {
          return [];
        }
        const text = input.find((part) => part.type === 'text')?.text?.slice(0, 2000);
        return text ? [{ id, text }] : [];
      });
    const result = {
      active,
      cursor: page.nextCursor ?? undefined,
      insight,
      items,
      ...readReceipt(readState),
      requests,
      sharedQueue,
      turnId,

      waitingFor: waiting,
    };
    return this.page(input, subscription, result, hideLive);
  }

  /** @param {{text:string,previews?:{id:string,label:string,kind:string}[],images?:{id:string,label:string}[]}} row @param {string} threadId @param {Record<string,any>} input */
  renderLinks(row, threadId, input, streaming = false) {
    // Don't expose half a local path or make an incomplete link tappable.
    if (streaming) {
      const open = row.text.lastIndexOf('](');
      if (open >= 0 && !/[)\n]/.test(row.text.slice(open + 2))) {
        row.text = row.text.slice(0, open + 1);
      }
    }
    const remote = machineId(threadId);
    const roots = remote ? (this.hub?.views().find((m) => m.id === remote)?.reviewRoots ?? []) : [];
    row.text = row.text.replaceAll(
      /(!?\[([^\]\n]*)\])\((?:<([^>\n]+)>(?:#[^)\n]*)?|((?:\/|~\/|file:\/\/)[^)\n]*?\.html?(?:[?#][^)\n]*)?|[^\s)]+))\)/gi,
      (match, prefix, label, quoted, plain) => {
        if (remote) {
          const link = reviewLinks(match, roots)[0];
          if (!link) {
            return match;
          }
          const id = this.registerPreview(threadId, link.path);
          if (input.richMedia && !row.previews?.some((page) => page.id === id)) {
            (row.previews ??= []).push({ id, kind: 'page', label });
          }
          return prefix + '(gleam-preview://open/' + id + ')';
        }
        const raw = quoted ?? plain;
        if (input.widgetCards && /\.widget\.json$/i.test(raw) && widgetPath(raw)) {
          const id = this.registerPreview(threadId, raw);
          if (!row.previews?.some((page) => page.id === id)) {
            (row.previews ??= []).push({ id, kind: 'widget', label });
          }
          return prefix + '(gleam-preview://open/' + id + ')';
        }
        const video = input.richMedia && /^(?:\/|file:\/\/).*\.(?:mp4|mov|m4v)$/i.test(raw);
        const picture = /^(?:\/|file:\/\/).*\.(?:png|jpe?g|webp)$/i.test(raw);
        if (
          !video &&
          !picture &&
          !/^(?:\/|file:\/\/|~\/).*\.html?(?:[?#].*)?$|^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?=[:/?#]|$)/i.test(
            raw,
          )
        ) {
          return match;
        }
        const id = this.registerPreview(threadId, raw);
        if (
          input.richMedia &&
          (video || (/\.html?(?:[?#].*)?$/i.test(raw) && !raw.startsWith('http')))
        ) {
          if (!row.previews?.some((page) => page.id === id)) {
            (row.previews ??= []).push({ id, kind: video ? 'video' : 'page', label });
          }
        }
        if (
          picture &&
          (prefix.startsWith('!') || (input.richMedia && /^(before|after)\b/i.test(label))) &&
          input.inlineImages
        ) {
          (row.images ??= []).push({ id, label: label || 'Image' });
          return '';
        }
        return (picture ? prefix.replace(/^!/, '') : prefix) + '(gleam-preview://open/' + id + ')';
      },
    );
  }

  /** @param {Array<{previews?:Array<{id:string,kind:string}>}>} items @param {string} thread */
  async describePreviews(items, thread, deferred = false) {
    // Bound both local reads and the extra text in each encrypted response.
    let remaining = 48_000;
    let count = 0;
    for (const row of items.toReversed()) {
      for (const preview of row.previews ?? []) {
        if (preview.kind !== 'page') {
          continue;
        }
        if (++count > 128) {
          return;
        }
        const raw = this.links.get(thread + ':' + preview.id);
        if (!raw) {
          continue;
        }
        const info = await previewMetadata(raw, deferred || count > 24).catch(() => undefined);
        if (info) {
          const searchText =
            deferred || count > 24
              ? undefined
              : info.searchText?.slice(0, Math.min(remaining, 2400)) || undefined;
          remaining -= searchText?.length ?? 0;
          Object.assign(preview, info, { searchText });
        }
      }
    }
  }

  /** @param {Record<string,any>} input @param {string | undefined} subscription @param {import('../agent/workspace.ts').RelayPage} result */
  async page(input, subscription, result, hideLive = false) {
    const { thread: threadId } = input;
    const snapshot = this.streaming.page(threadId, result, !!input.cursor, (text, phase) =>
      hideLive ? '' : answerText(text, phase, true),
    );
    const { active, items } = snapshot;
    const remote = machineId(threadId);
    if (remote && snapshot.insight?.problem === 'limit') {
      const machine = this.hub?.views().find((m) => m.id === remote);
      snapshot.limits = threadId.startsWith('claude:') ? machine?.claudeUsage : machine?.usage;
    }
    const capabilities = remote
      ? { ...capabilitiesFor(threadId), imageHistory: false, steer: false }
      : capabilitiesFor(threadId);
    for (const row of items) {
      if (remote) {
        if (row.type === 'assistant') {
          this.renderLinks(row, threadId, input, active && row === items.at(-1));
        }
        continue;
      }
      if (row.pictures && input.inlineImages && capabilities.imageHistory) {
        row.images = row.pictures.map(({ index, label }) => ({
          id: this.registerPicture(threadId, row.turnId, row.id, index),
          label,
        }));
      }
      delete row.pictures;
      if (row.type === 'assistant') {
        this.renderLinks(row, threadId, input, active && row === items.at(-1));
      }
    }
    if (!remote) {
      await this.describePreviews(items, threadId, input.visualSearch === true);
    }
    const page = {
      ...snapshot,
      capabilities,
      protocolVersion,
      ...(this.repositories?.has(threadId) && { canReviewChanges: true }),
    };
    const version = sha(JSON.stringify(page));
    const ticket = subscription && this.updates.tickets.get(subscription);
    if (ticket) {
      const last = items.at(-1);
      ticket.active = active;
      ticket.row = last?.type === 'assistant' ? last : undefined;
    }
    return input.version === version ? { unchanged: true } : { ...page, version };
  }
}

/** @param {import('./contracts.ts').RPC} rpc @param {string} threadId @param {string} expectedTurnId @param {string} receipt */
async function steerQueued(rpc, threadId, expectedTurnId, receipt) {
  if (typeof receipt !== 'string' || !/^[a-f0-9]{64}$/.test(receipt)) {
    throw Error('Invalid receipt');
  }
  const clientUserMessageId = 'gleam-' + receipt;
  /** @type {string|undefined} */
  let cursor;
  do {
    const page = await rpc('thread/queue/list', { cursor, limit: 100, threadId });
    cursor = page.nextCursor;
    const entry = page.data.find((item) => item.clientUserMessageId === clientUserMessageId);
    if (!entry) {
      continue;
    }
    // Only the winner of a race with queue consumption or another tap can steer.
    const { deleted } = await rpc('thread/queue/delete', {
      queuedSubmissionId: entry.id,
      threadId,
    });
    if (!deleted) {
      break;
    }
    const message = { clientUserMessageId, input: entry.input, threadId };
    try {
      await rpc('turn/steer', { ...message, expectedTurnId });
    } catch (error) {
      // Restore a rejected steer, but never replay an unconfirmed delivery on disconnect.
      if (Error.isError(error) && error.cause === 'rpc-rejected') {
        await rpc('thread/queue/add', message);
      }
      throw error;
    }
    return;
  } while (cursor);
  throw Error('No longer queued');
}
