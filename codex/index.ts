import { opendir } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { resetsThread } from '../agent/protocol.ts';
import type {
  Agent,
  AgentAPI,
  AgentEvent,
  Item,
  Model,
  QueuedMessage,
  ReadState,
  Request,
  Send,
  Skill,
  Thread,
  Usage,
} from '../agent/protocol.ts';
import {
  dynamicCall,
  dynamicTools,
  FirstTitles,
  titleGuide,
  toolGuide,
  turnScope,
  workspaceContext,
  type ToolScope,
} from '../agent/tools.ts';
import { ActivityState, excerpt, problem } from './activity.ts';
import { type Blockers, turnBlocker } from './blockers.ts';
import { desktopProjects } from './desktop.ts';
import { imageInputs, inspector, picture, type InspectionResult } from './inspection.ts';
import {
  lifecycleEvent,
  toItem,
  toModel,
  previewTitle,
  toThread,
  type Models,
  type Page,
  type WireItem,
  type WireThread,
  type WireStatus,
  type WireTurn,
} from './protocol.ts';
import { Ancestry } from './reliability.ts';
import { question, sideQuestion, sideReply, type PendingQuestion } from './requests.ts';
import { readReviewPage, type ReviewIndex } from './reviewIndex.ts';
import { runner } from './runner.ts';
import { AppServer, type ID } from './transport.ts';
import { usage, usageSnapshot, type Limits, type UsageResponse } from './usage.ts';

type Options = {
  binary?: string;
  blockers?: Blockers;
  instructions?: string;
  reviewRoot?: string;
  reviews?: Pick<ReviewIndex, 'phoneScope'>;
  skillRoots?: Array<string>;
};
type Target = { threadId: string };
type Workspace = { cwd?: string; folders?: Array<string> };
type Incoming = {
  arguments?: unknown;
  delta: string;
  diff: string;
  item: WireItem;
  itemId: string;
  namespace?: string | null;
  projectId?: string | null;
  rateLimits: Limits;
  readState: ReadState;
  requestId: ID;
  status: WireStatus;
  thread: WireThread;
  threadId: string;
  threadName?: string;
  threadSettings?: { effort?: string | null; model: string };
  tool?: string;
  turn: WireTurn;
  turnId: string;
};
type Project = { id: string; name: string; roots: Array<{ path: string }> };
type Account = { account: unknown; requiresOpenaiAuth: boolean };
type Method = keyof AgentAPI;
type Input<M extends Method> = AgentAPI[M]['params'];
type Handlers = { [M in Method]: (params: Input<M>) => Promise<AgentAPI[M]['result']> };

function workspace({ cwd, folders }: Workspace) {
  const roots = folders?.length
    ? Array.from(new Set([...(cwd ? [cwd] : []), ...folders]))
    : undefined;
  if ((cwd && !isAbsolute(cwd)) || roots?.some((root) => !isAbsolute(root))) {
    throw new Error('Choose an absolute project folder.');
  }
  if (runner) {
    return { cwd: '/home/node/project', runtimeWorkspaceRoots: ['/home/node/project'] };
  }
  return { cwd, runtimeWorkspaceRoots: roots };
}
export class Codex {
  private readonly emit: (event: AgentEvent) => void;
  private readonly options: Options;
  private process: AppServer | null = null;
  private ready?: Promise<void>;
  private historyReader?: Codex;
  private preview?: { page: ReturnType<Codex['firstPage']>; threadId: string };
  private expiry?: ReturnType<typeof setTimeout>;
  private warming = false;

  private forgetPreview() {
    clearTimeout(this.expiry);
    this.preview = undefined;
  }
  private readonly contexts = new Map<string, ToolScope | string>();
  private readonly activity = new ActivityState();
  private readonly loaded = new Set<string>();
  private readonly titles = new FirstTitles();
  private readonly untitled = new Set<string>();
  private readonly drafts = new Map<string, Input<'create'>>();
  private readonly pendingMoves = new Map<string, string>();
  private readonly turns = new Map<string, string>();
  private readonly sending = new Set<string>();
  private readonly agents = new Map<string, Agent>();
  private readonly settings = new Map<string, string>();
  private readonly adding = new Set<string>();
  private readonly ancestry = new Ancestry();
  private relate(id: string, parent: string) {
    this.ancestry.remember(id, parent);
    this.reroute();
  }
  private reroute() {
    for (const { request } of this.questions.values()) {
      if (this.ancestry.route(request)) {
        this.emit({ request, threadId: request.threadId, type: 'request' });
      }
    }
  }
  private readonly questions = new Map<
    string,
    PendingQuestion | { request: Request; turnId: string; wireId?: undefined }
  >();
  private readonly dismissed = new Set<string>();
  private readonly answering = new Set<string>();
  private closed = false;
  private usage: Usage = {};
  private limitId = 'codex';
  private usageRevision = 0;

  constructor(emit: (event: AgentEvent) => void, options: Options = {}) {
    this.emit = emit;
    this.options = options;
  }

  private connect() {
    if (this.closed) {
      throw new Error('Gleam is closing.');
    }
    if (this.ready) {
      return this.ready;
    }
    const server = new AppServer({
      ...this.options,
      onClose: (error) => {
        if (this.process === server) {
          this.disconnect(error);
        }
      },
      onMessage: ({ id, method, params }) => {
        const data = params as Incoming;
        if (id != null) {
          if (
            method === 'item/tool/call' &&
            typeof data.tool === 'string' &&
            data.tool.startsWith('gleam_')
          ) {
            const context = this.contexts.get(data.threadId + ':' + data.turnId);
            const scope =
              typeof context === 'string'
                ? (this.options.reviews?.phoneScope(data.threadId, context) ?? {
                    device: 'iphone' as const,
                  })
                : (context ?? { device: 'unknown' as const });
            void dynamicCall(
              {
                ...scope,
                root: this.options.reviewRoot,
                setTitle: this.titles.forTurn(data.threadId, data.turnId),
              },
              data,
            ).then((result) => {
              if (this.process === server) {
                server.answer(id, result);
              }
            });
            return;
          }
          const pending = question(method, id, data);
          if (!pending) {
            if (method === 'mcpServer/elicitation/request') {
              server.answer(id, { _meta: null, action: 'cancel', content: null });
            } else {
              server.unsupported(id, method);
            }
            return;
          }
          const { request } = pending;
          this.ancestry.route(request);
          this.questions.set(request.id, pending);
          if (!this.loaded.has(request.threadId)) {
            void this.ancestry
              .discover(
                request.threadId,
                async (threadId) => {
                  const { thread } = await server.request<{ thread: WireThread }>('thread/read', {
                    includeTurns: false,
                    threadId,
                  });
                  return thread;
                },
                () => this.reroute(),
                () => this.process === server && this.questions.get(request.id) === pending,
              )
              .catch(() => {});
          }
          this.emit({ request, threadId: request.threadId, type: 'request' });
        } else {
          this.notify(method, data);
        }
      },
    });
    this.process = server;
    this.ready = server
      .start()
      .then(() => {
        if (this.process === server) {
          this.emit({ type: 'connected' });
          if (server.warning) {
            this.emit({ type: 'compatibility', warning: server.warning });
          }
        }
      })
      .catch((error: Error) => {
        if (this.process === server) {
          this.disconnect(error);
        }
        throw error;
      });
    return this.ready;
  }
  private disconnect(error?: Error) {
    this.forgetPreview();
    this.activity.clear();
    this.historyReader?.close();
    this.historyReader = undefined;
    this.process?.close();
    this.process = null;
    this.ready = undefined;
    this.usageRevision++;
    this.usage = {};
    this.limitId = 'codex';
    this.loaded.clear();
    this.contexts.clear();
    this.untitled.clear();
    this.titles.clear();
    this.drafts.clear();
    this.pendingMoves.clear();
    this.turns.clear();
    this.options.blockers?.disconnect();
    this.settings.clear();
    this.ancestry.clear();
    this.agents.clear();
    this.questions.clear();
    if (error) {
      this.emit({ error: error.message, type: 'disconnected' });
    }
  }
  suspend() {
    if (this.process) {
      this.disconnect();
    }
  }
  close() {
    this.closed = true;
    this.disconnect();
  }

  // Resolve only the declared operations. The renderer cannot send arbitrary
  // JSON-RPC methods, config overrides, executable paths or environment variables.
  async call<M extends Method>(method: M, params: Input<M>): Promise<AgentAPI[M]['result']> {
    if (!Object.hasOwn(this.handlers, method)) {
      throw new Error('Unknown Codex operation.');
    }
    if (method === 'claudeHistory') {
      return this.handlers[method](params);
    }
    if (
      ('threadId' in params && params.threadId?.startsWith('claude:')) ||
      ('model' in params && params.model?.startsWith('claude:')) ||
      ('id' in params && params.id?.startsWith('claude:')) ||
      ('parentId' in params && params.parentId?.startsWith('claude:')) ||
      ('claudeOnly' in params && params.claudeOnly)
    ) {
      throw Error('Install Claude Code and reopen Gleam to continue this chat.');
    }
    await this.connect();
    return this.handlers[method](params);
  }
  private get server() {
    if (!this.process) {
      throw new Error('Codex is disconnected');
    }
    return this.process;
  }
  private ask(threadId: string, item: Item) {
    const request = sideQuestion(threadId, item);
    if (
      !request ||
      this.questions.has(request.id) ||
      this.dismissed.has(request.id) ||
      this.options.blockers?.questionDismissed(request.id)
    ) {
      return;
    }
    this.ancestry.route(request);
    this.questions.set(request.id, { request, turnId: item.turnId });
    this.emit({ request, threadId, type: 'request' });
  }
  // The paired relay can answer a side question while its desktop card is open.
  // A live JSON-RPC request always stays with its original connection.
  private refreshQuestions(threadId?: string) {
    for (const [id, pending] of this.questions) {
      if (
        pending.wireId === undefined &&
        (!threadId || pending.request.threadId === threadId) &&
        this.options.blockers?.questionDismissed(id)
      ) {
        this.resolve(id);
      }
    }
  }
  private resolve(id: string) {
    const pending = this.questions.get(id);
    if (!pending) {
      return;
    }
    this.questions.delete(id);
    this.emit({ id, threadId: pending.request.threadId, type: 'resolved' });
  }
  private async refreshUsage() {
    const revision = ++this.usageRevision;
    const before = this.usage;
    const result = await this.server
      .request<UsageResponse>('account/rateLimits/read', {
        excludeResetCreditDetails: true,
      })
      .catch(() => null);
    if (revision !== this.usageRevision || !result?.rateLimits) {
      return;
    }
    const limits = result.rateLimitsByLimitId?.codex ?? result.rateLimits;
    this.limitId = limits.limitId ?? 'codex';
    this.usage = usageSnapshot(limits, before, this.usage);
    this.emit({ type: 'usage', usage: this.usage });
  }
  private notify(method: string, p: Incoming) {
    const { threadId, turnId } = p;
    if (
      this.preview &&
      this.preview.threadId === threadId &&
      (method.startsWith('turn/') || method.startsWith('item/') || method.startsWith('thread/'))
    ) {
      this.forgetPreview();
    }
    const signal = this.activity.receive(method, p);
    if (signal) {
      this.emit(signal);
    }
    if (
      method === 'configWarning' ||
      (method === 'warning' && !threadId) ||
      (method === 'mcpServer/startupStatus/updated' && !threadId)
    ) {
      const event = p as Incoming & {
        details?: string;
        message?: string;
        name?: string;
        path?: string;
        range?: { start: { line: number } };
        summary?: string;
      };
      const warning =
        event.summary ??
        event.message ??
        (String(p.status) === 'failed' ? event.name + ' couldn’t start.' : undefined);
      if (warning) {
        const location = event.path
          ? basename(event.path) +
            (event.range?.start.line ? ' · line ' + event.range.start.line : '')
          : undefined;
        const details = [location, event.details].filter(Boolean).join('\n');
        this.emit({
          details: details ? excerpt(details, 600) : undefined,
          type: 'configuration',
          warning: excerpt(warning, 360),
        });
      }
    }
    const event = lifecycleEvent(method, p);
    const reset = resetsThread(event) ? event : undefined;
    const change = reset
      ? this.options.blockers?.reset(reset)
      : this.options.blockers?.receive(method, p);
    if (change) {
      this.emit(change);
    }
    if (method === 'thread/settings/updated') {
      this.settings.delete(threadId);
    } else if (method === 'thread/name/updated') {
      this.titles.cancel(threadId);
      this.untitled.delete(threadId);
    }
    if (method === 'thread/closed' || reset) {
      if (reset) {
        this.activity.reset(threadId);
      }
      if (reset?.change !== 'revert') {
        this.loaded.delete(threadId);
      }
      this.turns.delete(threadId);
      for (const key of this.contexts.keys()) {
        if (key.startsWith(threadId + ':')) {
          this.contexts.delete(key);
        }
      }
      for (const [id, pending] of this.questions) {
        if (
          pending.request.threadId === threadId ||
          (reset && pending.request.rootThreadId === threadId)
        ) {
          this.resolve(id);
        }
      }
    }
    if (event?.type === 'status') {
      if (p.status.type === 'notLoaded') {
        this.loaded.delete(threadId);
        this.turns.delete(threadId);
      }
      // Subscribed turns have richer start/completion events. Forward active
      // flag changes too, including an empty set when a prompt is resolved.
      const external =
        this.server.shared &&
        !this.loaded.has(threadId) &&
        !this.turns.has(threadId) &&
        !this.sending.has(threadId);
      if (external || event.active) {
        const parent = this.ancestry.parent(threadId);
        const child = this.agents.get(threadId);
        if (parent && child) {
          if (external) {
            this.emit({
              agent: { ...child, status: event.active ? 'running' : p.status.type },
              threadId: parent,
              type: 'agent',
            });
          }
        } else {
          this.emit(event);
        }
      }
      return;
    }
    if (event) {
      this.emit(event);
      return;
    }
    switch (method) {
      case 'account/updated':
        this.usage = {};
        this.limitId = 'codex';
        this.emit({ type: 'usage', usage: this.usage });
        void this.refreshUsage();
        break;
      case 'account/rateLimits/updated':
        if (p.rateLimits && (!p.rateLimits.limitId || p.rateLimits.limitId === this.limitId)) {
          this.usage = usage(p.rateLimits, this.usage);
          this.emit({ type: 'usage', usage: this.usage });
        }
        break;
      case 'serverRequest/resolved':
        for (const [id, pending] of this.questions) {
          if (pending.wireId === p.requestId) {
            this.resolve(id);
          }
        }
        break;
      case 'thread/started': {
        const t = p.thread;
        if (t.parentThreadId) {
          this.relate(t.id, t.parentThreadId);
          const agent = {
            id: t.id,
            name: t.agentNickname || t.agentRole || 'Agent',
            status: 'running',
          };
          this.agents.set(t.id, agent);
          this.emit({ agent, threadId: t.parentThreadId, type: 'agent' });
        }
        break;
      }
      case 'turn/started':
        this.turns.set(threadId, p.turn.id);
        this.emit({ threadId, turnId: p.turn.id, type: 'started' });
        break;
      case 'turn/completed': {
        this.refreshQuestions(threadId);
        const { error, id, status } = p.turn;
        this.contexts.delete(threadId + ':' + id);
        this.titles.cancel(threadId, id);
        if (problem(error) === 'limit') {
          void this.refreshUsage();
        }
        if (this.turns.get(threadId) === id) {
          this.turns.delete(threadId);
        }
        this.emit({
          error: error?.message && excerpt(error.message, 360),
          status,
          threadId,
          turnId: id,
          type: 'completed',
        });
        const parent = this.ancestry.parent(threadId);
        const child = this.agents.get(threadId);
        if (parent && child) {
          this.emit({ agent: { ...child, status }, threadId: parent, type: 'agent' });
        }
        break;
      }
      case 'turn/diff/updated':
        this.emit({ diff: p.diff, threadId, turnId, type: 'diff' });
        break;
      case 'item/started':
      case 'item/completed': {
        // A queued turn can start on another writer with no local send call.
        if (p.item.type === 'userMessage' && turnId) {
          const key = threadId + ':' + turnId;
          if (p.item.clientId && /^gleam-[a-f0-9]{64}$/.test(p.item.clientId)) {
            // The relay can queue or steer into a desktop-owned thread. Resolve
            // metadata by this exact message when the tool actually runs.
            this.contexts.set(key, p.item.clientId);
          } else if (typeof this.contexts.get(key) === 'string') {
            this.contexts.delete(key);
          }
          if (p.item.clientId?.startsWith('gleam-desktop-') && !this.contexts.has(key)) {
            this.contexts.set(key, { device: 'desktop' });
          }
        }
        const item = toItem(
          {
            ...p.item,
            status: p.item.status ?? (method === 'item/started' ? 'inProgress' : 'completed'),
          },
          turnId,
          this.agents,
        );
        if (!item) {
          return;
        }
        if (item.questions?.length) {
          // Codex also sends the full question at start. Avoid a transcript flash before the panel.
          if (method === 'item/started') {
            return;
          }
          this.ask(threadId, item);
        }
        this.emit({ item, threadId, type: 'item' });
        for (const agent of item.agents ?? []) {
          this.agents.set(agent.id, agent);
          if (p.item.kind === 'started' || p.item.tool === 'spawnAgent') {
            this.relate(agent.id, threadId);
          }
          this.emit({ agent, threadId, type: 'agent' });
        }
        break;
      }
      case 'item/agentMessage/delta':
        this.emit({ id: p.itemId, text: p.delta, threadId, turnId, type: 'delta' });
        break;
    }
  }

  async reviewPage(threadId: string, cursor?: string) {
    return readReviewPage(threadId, cursor, async (params) => {
      await this.connect();
      return this.server.request<Page<WireTurn>>('thread/turns/list', params);
    });
  }

  private async page(threadId: string, cursor?: string, promptsOnly = false, summary = false) {
    const full = !promptsOnly && !summary;
    // Tool output can exceed the WebSocket limit even for a single turn.
    // Keep full transcript reads off the control channel and retry only reads.
    const reader =
      (full || promptsOnly) && this.server.shared
        ? (this.historyReader ??= new Codex(() => {}))
        : this;
    const read = async (limit: number, itemsView: 'summary' | 'full') => {
      await reader.connect();
      return reader.server.request<Page<WireTurn>>('thread/turns/list', {
        cursor,
        deferImages: true,
        itemsView,
        limit,
        sortDirection: 'desc',
        threadId,
      });
    };
    let page: Page<WireTurn>;
    try {
      page = await read(promptsOnly ? 100 : 30, full ? 'full' : 'summary');
    } catch (error) {
      if (
        reader === this ||
        !(error instanceof Error) ||
        !/max payload size exceeded/i.test(error.message)
      ) {
        throw error;
      }
      // Preserve the current question and activity when a smaller page fits.
      if (full) {
        try {
          page = await read(1, 'full');
        } catch (retryError) {
          if (
            !(retryError instanceof Error) ||
            !/max payload size exceeded/i.test(retryError.message)
          ) {
            throw retryError;
          }
          page = await read(1, 'summary');
        }
      } else {
        page = await read(1, 'summary');
      }
    }
    const current = page.data[0];
    const items: Array<Item> = [];
    for (const turn of page.data.reverse()) {
      for (const raw of turn.items) {
        if (promptsOnly && raw.type !== 'userMessage') {
          continue;
        }
        const item = toItem(raw, turn.id, this.agents);
        if (item) {
          items.push(item);
        }
      }
      if (full) {
        items.push(...this.activity.history(threadId).filter((i) => i.turnId === turn.id));
      }
      if (!promptsOnly && turn.error?.message) {
        items.push({
          id: turn.id + '-error',
          problem: problem(turn.error),
          status: 'failed',
          text: excerpt(turn.error.message, 360),
          turnId: turn.id,
          type: 'activity',
        });
      }
    }
    // Don't retain raw tool output while a sidebar preview waits for selection.
    return {
      current: current && {
        error: current.error,
        id: current.id,
        reason: turnBlocker(current),
        status: current.status,
      },
      page: {
        cursor: page.nextCursor ?? undefined,
        items,
        turnId: current?.status === 'inProgress' ? current.id : undefined,
      },
    };
  }
  private async firstPage(threadId: string) {
    try {
      return await this.page(threadId);
    } catch (error) {
      // New threads exist in memory before the first user message creates history.
      if (error instanceof Error && error.message.includes('not materialized yet')) {
        return { current: undefined, page: { items: [], turnId: undefined } };
      }
      throw error;
    }
  }
  // Codex creates the rollout on first send or rename. Until then read
  // omits the initial project, and metadata/update has no record to update.
  private async materialized(threadId: string) {
    this.drafts.delete(threadId);
    const projectId = this.pendingMoves.get(threadId);
    if (projectId === undefined) {
      return;
    }
    await this.server.request('thread/metadata/update', { projectId, threadId });
    if (this.pendingMoves.get(threadId) === projectId) {
      this.pendingMoves.delete(threadId);
    }
  }
  private async history(
    t: WireThread,
    first?: Awaited<ReturnType<Codex['firstPage']>>,
  ): Promise<Thread> {
    const thread = toThread(t);
    if (!thread.projectId && !this.options.binary) {
      thread.desktopProjectId = runner ? undefined : desktopProjects()?.(thread);
    }
    const draft = this.drafts.get(t.id);
    if (draft) {
      thread.projectId = draft.projectId;
    }
    const { current, page } = first ?? (await this.firstPage(t.id));
    if (current && !this.turns.has(t.id)) {
      this.options.blockers?.reconcile(t.id, current);
    }
    this.refreshQuestions(t.id);
    // Only surface outstanding side questions after the most recent user input.
    for (const item of page.items.slice(page.items.findLastIndex((i) => i.type === 'user') + 1)) {
      if (item.questions?.length && item.turnId === page.items.at(-1)?.turnId) {
        this.ask(t.id, item);
      }
    }
    return {
      ...thread,
      ...this.options.blockers?.visible(t.id),
      ...page,
      insight: this.activity.get(t.id),
      turnId: this.turns.get(t.id) ?? (thread.active ? page.turnId : undefined),
    };
  }
  private async permissions(cwd?: string) {
    // Resume may retain a loaded thread's previous restrictions. Reapply
    // explicit full access on turn/start as well as on thread operations.
    if (runner || process.env.GLEAM_FULL_ACCESS !== '1') {
      const { config } = await this.server.request<{
        config: { approval_policy?: string; sandbox_mode?: string };
      }>('config/read', { cwd: runner ? '/home/node/project' : cwd, excludeOrigins: true });
      if (config.sandbox_mode !== 'danger-full-access' || config.approval_policy !== 'never') {
        return;
      }
    }
    return { approvalPolicy: 'never', sandbox: 'danger-full-access' };
  }
  private async resume(p: Target & Workspace) {
    const { thread } = await this.server.request<{ thread: WireThread }>('thread/resume', {
      threadId: p.threadId,
      ...workspace(p),
      ...(await this.permissions(p.cwd)),
      excludeTurns: true,
    });
    this.loaded.add(thread.id);
    return thread;
  }
  private turnId(p: Target & { turnId?: string }) {
    const id = p.turnId ?? this.turns.get(p.threadId);
    if (!id) {
      throw new Error('No active turn.');
    }
    return id;
  }
  private async submit(p: Send, steer: boolean) {
    const { effort, fast, model, text, threadId } = p;
    const context = workspaceContext(p);
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('Enter a message.');
    }
    // Retain Codex's own base and developer instructions. Pinned notes are
    // separate untrusted context and never become part of the user's bubble.
    const skills =
      this.server.shared &&
      this.options.skillRoots?.flatMap((root) =>
        ['design', 'mockup', 'report', 'gleam', 'visualize'].map((name) =>
          join(root, name, 'SKILL.md'),
        ),
      );
    const scope = turnScope(p, this.options.reviewRoot);
    const input = {
      additionalContext: {
        ...(!steer && this.untitled.has(threadId)
          ? { gleam_title: { kind: 'application', value: titleGuide } }
          : null),
        ...(this.options.instructions
          ? { gleam: { kind: 'application', value: this.options.instructions + ' ' + toolGuide } }
          : null),
        ...(skills && skills.length
          ? {
              gleam_skills: {
                kind: 'application',
                value:
                  'Use the Gleam skill for Home Screen widgets, Gleam mini apps and sheet selection. Use visualize implicitly for a small chart, diagram or working example when it explains the answer better than prose. Use Apollo skills for design, mockup or report work: ' +
                  skills.join(', '),
              },
            }
          : null),
        ...(context
          ? { workspace: { kind: 'untrusted', name: 'gleam_workspace', value: context } }
          : null),
      },
      clientUserMessageId: p.clientUserMessageId,
      input: [
        { text, text_elements: [], type: 'text' },
        ...(p.skills ?? []).map(({ name, path }) => ({ name, path, type: 'skill' })),
        ...(await imageInputs(p.images ?? [])),
      ],
      threadId,
    };
    if (steer) {
      const reply = await this.server.request<{ turnId: string }>('turn/steer', {
        ...input,
        expectedTurnId: this.turnId(p),
      });
      this.contexts.set(threadId + ':' + reply.turnId, scope);
      return reply;
    }
    if (this.turns.has(threadId) || this.sending.has(threadId)) {
      throw new Error('This thread is busy. Queue the message or steer the active turn.', {
        cause: 'rpc-rejected',
      });
    }
    this.sending.add(threadId);
    try {
      if (!this.loaded.has(threadId)) {
        const thread = await this.resume(p);
        if (thread.status.type === 'active') {
          throw new Error('This thread has an active turn.', { cause: 'rpc-rejected' });
        }
      }
      const access = await this.permissions(p.cwd);
      const { turn } = await this.server.request<{ turn: WireTurn }>('turn/start', {
        ...input,
        ...workspace(p),
        // Nested bubblewrap cannot pivot_root inside a standard container.
        // Only a trusted runner profile can designate the container as its sandbox.
        ...(runner?.containerSandbox
          ? { sandboxPolicy: { networkAccess: 'enabled', type: 'externalSandbox' } }
          : access && {
              approvalPolicy: access.approvalPolicy,
              sandboxPolicy: { type: 'dangerFullAccess' },
            }),
        effort,
        model,
        serviceTier: fast === undefined ? undefined : fast ? 'priority' : null,
      });
      this.contexts.set(threadId + ':' + turn.id, scope);
      if (this.untitled.has(threadId)) {
        const server = this.server;
        this.titles.start(
          threadId,
          turn.id,
          async () =>
            !!(
              await server.request<{ thread: WireThread }>('thread/read', {
                includeTurns: false,
                threadId,
              })
            ).thread.name,
          (name) => server.request<void>('thread/name/set', { name, threadId }),
        );
      }
      this.settings.set(threadId, this.selection(p));
      // A move failure must never present a submitted turn as safe to resend.
      await this.materialized(threadId).catch((error: Error) =>
        process.emitWarning('Could not sync the pending Codex project move. ' + error.message),
      );
      // Codex persists an automatic preview, but only publishes title events
      // for explicit renames. Mirror that preview locally without a metadata write.
      if (this.untitled.delete(threadId)) {
        this.emit({ threadId, title: previewTitle(text), type: 'title' });
      }
      return { turnId: turn.id };
    } finally {
      this.sending.delete(threadId);
    }
  }

  private selection({ effort, fast, folders, model }: Send) {
    return JSON.stringify([model, effort, fast, folders]);
  }

  private async queue(threadId: string) {
    const server = this.server;
    if (server.warning || this.drafts.has(threadId)) {
      return null;
    }
    const messages: Array<QueuedMessage> = [];
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      type Entry = {
        clientUserMessageId: string;
        id: string;
        input: NonNullable<WireItem['content']>;
      };
      const page: Page<Entry> = await server
        .request<Page<Entry>>('thread/queue/list', { cursor, limit: 100, threadId })
        .catch((error: unknown) => {
          if (
            !/method not found|unknown method|unsupported request|unknown variant/i.test(
              String(error),
            )
          ) {
            throw error;
          }
          server.warning = 'Update Codex and restart its server to enable the shared queue.';
          this.emit({ type: 'compatibility', warning: server.warning });
          return { data: [] };
        });
      if (server.warning) {
        return null;
      }
      for (const { clientUserMessageId: clientId, id, input } of page.data) {
        const item = toItem({ clientId, content: input, id, type: 'userMessage' }, '', this.agents);
        messages.push({
          clientId,
          editable:
            clientId?.startsWith('gleam-desktop-') &&
            input.length === 1 &&
            input[0].type === 'text',
          queuedId: id,
          text: item?.text || 'Attachment',
        });
      }
      cursor = page.nextCursor ?? undefined;
      if (cursor && seen.has(cursor)) {
        throw Error('Repeated queue cursor.');
      }
      if (cursor) {
        seen.add(cursor);
      }
    } while (cursor);
    return messages;
  }

  private async lookup(method: string, params: unknown) {
    const reader = this.server.shared ? (this.historyReader ??= new Codex(() => {})) : this;
    await reader.connect();
    return reader.server.request<InspectionResult>(method, params);
  }
  private handlers: Handlers = {
    account: async () => {
      const { account, requiresOpenaiAuth } = await this.server.request<Account>('account/read', {
        refreshToken: false,
      });
      return { requiresAuth: requiresOpenaiAuth, signedIn: !!account };
    },
    assign: async ({ projectId, threadId }) => {
      const draft = this.drafts.get(threadId);
      if (draft) {
        draft.projectId = projectId ?? undefined;
        this.pendingMoves.set(threadId, projectId ?? '');
        return;
      }
      await this.server.request('thread/metadata/update', { projectId: projectId ?? '', threadId });
      this.pendingMoves.delete(threadId);
    },
    claudeHistory: async () => false,
    dequeue: async ({ queuedSubmissionId, threadId }) => {
      const queue = await this.queue(threadId);
      if (!queue?.some((m) => m.queuedId === queuedSubmissionId && m.editable)) {
        return false;
      }
      const { deleted } = await this.server.request<{ deleted: boolean }>('thread/queue/delete', {
        queuedSubmissionId,
        threadId,
      });
      return deleted;
    },
    enqueue: async (p) => {
      const { clientUserMessageId, text, threadId } = p;
      if (this.server.warning) {
        throw Error(this.server.warning);
      }
      // A chat opened mid-turn can use its current writer's defaults.
      // Never silently ignore an explicit override or extra workspace roots.
      const compatible = () =>
        this.settings.has(threadId)
          ? this.settings.get(threadId) === this.selection(p)
          : !!p.inherit && !p.folders?.some((folder) => folder !== p.cwd);
      // queue/add inherits the writer's settings and cannot carry additionalContext.
      if (p.context || p.pinned?.length || p.images?.length || p.reviews?.length || !compatible()) {
        return false;
      }
      if (!text.trim() || !clientUserMessageId || this.adding.has(clientUserMessageId)) {
        throw Error('Invalid or pending submission.');
      }
      this.adding.add(clientUserMessageId);
      try {
        const queue = await this.queue(threadId);
        if (!queue) {
          throw Error(this.server.warning ?? 'Codex cannot queue this message yet.', {
            cause: 'rpc-rejected',
          });
        }
        if (!compatible()) {
          return false;
        }
        if (!queue.some((m) => m.clientId === clientUserMessageId)) {
          await this.server.request('thread/queue/add', {
            clientUserMessageId,
            input: [
              { text, text_elements: [], type: 'text' },
              ...(p.skills ?? []).map(({ name, path }) => ({ name, path, type: 'skill' })),
            ],
            threadId,
          });
        }
        return true;
      } finally {
        this.adding.delete(clientUserMessageId);
      }
    },
    findFiles: async ({ query, roots }) => {
      if (!roots.length) {
        return [];
      }
      if (!query.trim()) {
        const entries: Array<string> = [];
        // Give an empty @ prompt a starting point without walking the repository.
        const folder = await opendir(roots[0]);
        for await (const entry of folder) {
          if (!entry.name.startsWith('.') && entry.name !== 'node_modules') {
            entries.push(join(roots[0], entry.name));
          }
          if (entries.length === 20) {
            break;
          }
        }
        return entries.sort();
      }
      const { files } = await this.server.request<{ files: Array<{ path: string; root: string }> }>(
        'fuzzyFileSearch',
        { cancellationToken: 'gleam-composer', query, roots },
      );
      return files.slice(0, 20).map((f) => (isAbsolute(f.path) ? f.path : join(f.root, f.path)));
    },
    inspect: async (p) => inspector(this.lookup.bind(this), p),
    list: async ({ archived, cursor, limit, parentId, search, threadId }) => {
      const threads: Array<Thread> = [];
      const desktop = runner || parentId || this.options.binary ? undefined : desktopProjects();
      const size = Math.max(1, Math.min(limit ?? 50, 100));
      do {
        // Without a source filter Codex selects interactive roots normally,
        // and all direct children for a parent query (including desktop agents).
        const page = await this.server.request<
          Page<WireThread> & { readStates?: Record<string, ReadState> | null }
        >('thread/list', {
          archived,
          cursor,
          includedThreadIds: threadId ? [threadId] : undefined,
          limit: size - threads.length,
          modelProviders: [],
          parentThreadId: parentId,
          searchTerm: search || undefined,
          sortKey: 'updated_at',
          useStateDbOnly: true,
        });
        const blockers = this.options.blockers?.snapshot();
        for (const thread of page.data) {
          if (parentId || !thread.parentThreadId) {
            threads.push({
              ...toThread(thread),
              ...blockers?.get(thread.id),
              desktopProjectId: desktop?.(thread),
              readState: page.readStates?.[thread.id],
              turnId: this.turns.get(thread.id),
            });
          }
        }
        if (page.nextCursor && page.nextCursor === cursor) {
          throw new Error('Codex returned a repeated thread cursor.');
        }
        cursor = page.nextCursor ?? undefined;
      } while (cursor && threads.length < size);
      return { cursor: cursor ?? null, threads };
    },
    models: async () => {
      const models: Array<Model> = [];
      let cursor: string | null | undefined;
      do {
        const page: Models = await this.server.request('model/list', {
          cursor,
          includeHidden: false,
        });
        models.push(...page.data.filter((m) => !m.hidden).map(toModel));
        cursor = page.nextCursor;
      } while (cursor);
      return models;
    },
    picture: async (p) => picture(this.lookup.bind(this), p, !!runner),
    projects: async () => {
      const result: AgentAPI['projects']['result'] = [];
      let cursor: string | null | undefined;
      do {
        const page: Page<Project> = await this.server.request('project/list', {
          cursor,
          limit: 100,
        });
        for (const p of page.data) {
          result.push({ folders: p.roots.map((r) => r.path), id: p.id, name: p.name });
        }
        cursor = page.nextCursor;
      } while (cursor);
      return result;
    },
    queue: ({ threadId }) => this.queue(threadId),
    resumeQueue: async ({ queuedSubmissionId, threadId }) => {
      const { thread } = await this.server.request<{ thread: WireThread }>('thread/read', {
        includeTurns: false,
        threadId,
      });
      if (thread.status.type === 'active') {
        return;
      }
      const queue = await this.queue(threadId);
      if (queue?.[0]?.queuedId !== queuedSubmissionId) {
        return;
      }
      // A cold resume already starts Codex's queue. Never submit it again.
      if (thread.status.type === 'notLoaded') {
        await this.server.request('thread/resume', { excludeTurns: true, threadId });
        this.loaded.add(threadId);
      } else {
        await this.server.request('thread/queue/start', { queuedSubmissionId, threadId });
      }
    },
    skills: async ({ cwd }) => {
      const byName = new Map<string, Skill>();
      for (const root of this.options.skillRoots ?? []) {
        for (const [name, description] of [
          ['mockup', 'Compare interactive designs'],
          ['report', 'Explore a decision with data'],
          ['design', 'Build an interface with Apollo'],
          ['gleam', 'Build Gleam mini apps, native sheets and widgets'],
        ] as const) {
          byName.set(name, {
            description,
            name,
            path: join(root, name, 'SKILL.md'),
            source: 'gleam',
          });
        }
      }
      type Installed = Pick<Skill, 'description' | 'name' | 'path'> & {
        enabled: boolean;
        interface?: { shortDescription?: string };
        pluginId?: string | null;
        scope?: 'repo' | 'user' | 'system' | 'admin';
        shortDescription?: string;
      };
      const response = await this.server
        .request<{ data: Array<{ skills: Array<Installed> }> }>('skills/list', { cwds: [cwd] })
        .catch(() => null);
      const priority = { admin: 3, gleam: 2, plugin: 5, repo: 0, system: 4, user: 1 };
      for (const skill of response?.data.flatMap((entry) => entry.skills) ?? []) {
        const { name, path } = skill;
        const plugin =
          skill.pluginId?.split('@', 1)[0] ||
          (!skill.scope && name.includes(':') ? name.split(':', 1)[0] : undefined);
        const source = plugin ? 'plugin' : (skill.scope ?? 'system');
        const previous = byName.get(name);
        if (skill.enabled && (!previous || priority[previous.source] > priority[source])) {
          byName.set(name, {
            description: (
              skill.interface?.shortDescription ||
              skill.shortDescription ||
              skill.description
            ).slice(0, 160),
            name,
            path,
            plugin,
            source,
          });
        }
      }
      return [...byName.values()].sort((a, b) => priority[a.source] - priority[b.source]);
    },
    usage: () => this.refreshUsage(),
    // Passive reads never load an agent, override settings, or mark a thread read.
    archive: async ({ threadId }) => {
      await this.server.request('thread/archive', { threadId });
      // Archiving a blank chat creates a rollout without its initial project.
      const project = this.drafts.get(threadId)?.projectId;
      if (project) {
        this.pendingMoves.set(threadId, project);
      }
      await this.materialized(threadId);
      this.loaded.delete(threadId);
    },
    branch: async (p) => {
      const draft = this.drafts.get(p.threadId);
      if (draft) {
        return this.handlers.create({
          ...draft,
          cwd: p.cwd ?? draft.cwd,
          folders: p.folders ?? draft.folders,
          projectId: p.projectId === undefined ? draft.projectId : (p.projectId ?? undefined),
        });
      }
      const { thread } = await this.server.request<{ thread: WireThread }>('thread/fork', {
        lastTurnId: p.lastTurnId,
        threadId: p.threadId,
        ...workspace(p),
        ...(await this.permissions(p.cwd)),
        excludeTurns: true,
      });
      this.loaded.add(thread.id);
      if (p.projectId !== undefined && (thread.projectId ?? null) !== p.projectId) {
        try {
          await this.handlers.assign({ projectId: p.projectId, threadId: thread.id });
          thread.projectId = p.projectId ?? undefined;
        } catch (error) {
          // The fork already exists. Keep it usable and retry on materialization.
          this.pendingMoves.set(thread.id, p.projectId ?? '');
          process.emitWarning('Could not assign the branched chat. ' + String(error));
        }
      }
      return this.history(thread);
    },
    create: async (p) => {
      const { thread } = await this.server.request<{ thread: WireThread }>('thread/start', {
        ...workspace(p),
        ...(await this.permissions(p.cwd)),
        dynamicTools,
        historyMode: 'paginated',
        model: p.model,
        projectId: p.projectId,
      });
      this.loaded.add(thread.id);
      this.drafts.set(thread.id, { ...p });
      if (!thread.name) {
        this.untitled.add(thread.id);
      }
      return toThread(thread);
    },
    delete: async ({ threadId }) => {
      await this.server.request('thread/delete', { threadId });
      this.drafts.delete(threadId);
      this.pendingMoves.delete(threadId);
      this.untitled.delete(threadId);
      this.titles.cancel(threadId);
      this.loaded.delete(threadId);
    },
    history: async ({ cursor, promptsOnly, summary, threadId }) =>
      (await this.page(threadId, cursor, promptsOnly, summary)).page,
    interrupt: async (p) => {
      await this.server.request('turn/interrupt', { threadId: p.threadId, turnId: this.turnId(p) });
    },
    mark: async ({ expectedRevision, threadId, unread }) => {
      const { readState } = await this.server.request<{ readState: ReadState }>(
        'thread/readState/update',
        {
          expectedRevision,
          operation: { type: unread ? 'unread' : 'read' },
          threadId,
        },
      );
      return readState;
    },
    // One speculative read at a time. Never resume, reconcile blockers, surface
    // questions or send transcript data to the renderer until a real open.
    prefetch: async ({ threadId }) => {
      if (
        this.warming ||
        this.preview?.threadId === threadId ||
        this.turns.has(threadId) ||
        this.sending.has(threadId)
      ) {
        return;
      }
      this.forgetPreview();
      this.warming = true;
      const preview = { page: this.firstPage(threadId), threadId };
      this.preview = preview;
      try {
        await preview.page;
        if (this.preview === preview) {
          this.expiry = setTimeout(() => this.forgetPreview(), 10_000);
        }
      } catch {
        if (this.preview === preview) {
          this.forgetPreview();
        }
      } finally {
        this.warming = false;
      }
    },
    read: async ({ threadId }) => {
      const preview = this.preview?.threadId === threadId ? this.preview : undefined;
      if (preview) {
        this.forgetPreview();
      }
      const metadata = this.server.request<{
        readState?: ReadState | null;
        thread: WireThread;
      }>('thread/read', {
        includeTurns: false,
        threadId,
      });
      // Always get fresh runtime and read state. Overlap metadata and history
      // on a cold open, or join the read that started on hover.
      const [{ readState, thread }, first] = await Promise.all([
        metadata,
        preview ? preview.page.catch(() => this.firstPage(threadId)) : this.firstPage(threadId),
      ]);
      return { ...(await this.history(thread, first)), readState: readState ?? undefined };
    },
    rename: async ({ threadId, title }) => {
      if (!title.trim()) {
        throw new Error('Enter a chat title.');
      }
      this.untitled.delete(threadId);
      this.titles.cancel(threadId);
      await this.server.request('thread/name/set', { name: title.trim(), threadId });
      await this.materialized(threadId);
    },
    requests: async () => {
      this.refreshQuestions();
      return Array.from(this.questions.values(), (q) => q.request);
    },
    respond: async (p) => {
      this.refreshQuestions(this.questions.get(p.id)?.request.threadId);
      const pending = this.questions.get(p.id);
      if (!pending) {
        throw new Error('This request has already closed.');
      }
      const { request } = pending;
      if (this.answering.has(p.id)) {
        throw new Error('The answers are already being sent.');
      }
      if (p.dismiss) {
        if (request.kind !== 'questions') {
          throw new Error('An approval needs an explicit decision.');
        }
        if (pending.wireId !== undefined) {
          this.server.answer(pending.wireId, pending.answer({ id: request.id }));
        } else {
          this.dismissed.add(request.id);
          this.options.blockers?.dismissQuestion(request.id);
        }
        this.resolve(request.id);
        return;
      }
      if (request.questions.some((q) => !p.answers?.[q.id]?.trim())) {
        throw new Error('Answer each question before sending.');
      }
      if (pending.wireId !== undefined) {
        this.server.answer(pending.wireId, pending.answer(p));
      } else {
        const { threadId } = request;
        const text = sideReply(request, p.answers ?? {});
        this.answering.add(p.id);
        try {
          // A restored question may predate this connection's turn/started event.
          let turnId = this.turns.get(threadId);
          if (!turnId) {
            const { data } = await this.server.request<Page<WireTurn>>('thread/turns/list', {
              deferImages: true,
              itemsView: 'summary',
              limit: 1,
              sortDirection: 'desc',
              threadId,
            });
            const latest = data[0];
            if (latest?.id !== pending.turnId) {
              this.resolve(p.id);
              throw new Error('This question is from an earlier turn.');
            }
            if (latest.status === 'inProgress') {
              turnId = latest.id;
            }
          }
          if (turnId && turnId !== pending.turnId) {
            this.resolve(p.id);
            throw new Error('This question is from an earlier turn.');
          }
          await this.submit({ text, threadId, turnId }, !!turnId);
          // A concurrent history read can still contain the old question after
          // the answer was accepted. Close it on both clients only on success.
          this.dismissed.add(request.id);
          this.options.blockers?.dismissQuestion(request.id);
        } finally {
          this.answering.delete(p.id);
        }
      }
      this.resolve(p.id);
    },
    restore: async ({ threadId }) => {
      await this.server.request('thread/unarchive', { threadId });
    },
    resume: async (p) => this.history(await this.resume(p)),
    send: (p) => this.submit(p, false),
    steer: (p) => this.submit(p, true),
  };
}
