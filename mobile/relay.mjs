// Keep Codex on the publishing Mac. SSH and Void both supply the same framed channel.
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { basename, join } from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import WebSocket from 'ws';
import { MachineHub, workspaceIdentity } from '../agent/machineHub.ts';
import { initialIcon, machineId } from '../agent/machines.ts';
import { RepositoryTracker } from '../agent/repositories.ts';
import { dynamicTools, titleGuide, toolGuide } from '../agent/tools.ts';
import { createDirectory } from '../agent/workspace.ts';
import { Blockers } from '../codex/blockers.ts';
import { observeDelivery, transitionDelivery } from '../codex/delivery.ts';
import { PromptDrafts } from '../codex/drafts.ts';
import { toModel } from '../codex/protocol.ts';
import { compatibility } from '../codex/reliability.ts';
import { readReviewPage, ReviewIndex } from '../codex/reviewIndex.ts';
import { exchange } from './app-data.mjs';
import { ChatSession, desktop, listedClaude } from './chat.mjs';
import { claudeSocket, connectClaude, startMachineClaude } from './claude-channel.mjs';
import { active } from './devices.mjs';
import {
  conversationDirectory,
  isClaude,
  listProjects,
  listThreads,
  readCommand,
  sealDirectory,
} from './messages.mjs';
import { currentAgent, personalRelay } from './registry.mjs';
import { Routes } from './routes.mjs';
import { receiveUpload, resolveUploads } from './uploads.mjs';
import { deliverRemote, phoneMachines } from './workspacePhone.mjs';

// Queued phone messages may reach Codex without a desktop skill list or a
// global skill install. Reference the guide shipped with this relay.
const visualGuide = ['../skills', 'skills']
  .map((dir) => join(import.meta.dirname, dir, 'visualize', 'SKILL.md'))
  .find((path) => existsSync(path));

/** @param {string} path @param {ChatSession|null} session */
export async function connect(path, session) {
  const socket = new WebSocket('ws+unix://' + path + ':/', { handshakeTimeout: 5000 });
  const pending = new Map();
  let id = 0;
  /** @type {string | undefined} */
  let warning;
  function close(error = Error('Codex disconnected.')) {
    for (const request of pending.values()) {
      request.reject(error);
    }
    pending.clear();
    socket.terminate();
  }
  socket.on('error', (error) => {
    // Preserve oversized history failures for the one-turn retry.
    close(/max payload size exceeded/i.test(error.message) ? error : undefined);
  });
  socket.on('close', () => {
    session?.disconnected();
    close();
  });
  socket.on('message', (bytes) => {
    const msg = JSON.parse(bytes.toString());
    if (msg.method) {
      const requestID = session?.receive(msg, (result, error) =>
        socket.send(JSON.stringify({ error, id: msg.id, result })),
      );
      if (session && requestID && msg.params?.threadId) {
        const lineage = session.ancestry;
        void lineage
          .discover(
            msg.params.threadId,
            async (threadId) =>
              (await rpc('thread/read', { includeTurns: false, threadId }, 3000)).thread,
            () => session.reroute(),
            () => lineage === session.ancestry && session.requests.has(requestID),
          )
          .catch(() => {});
      }
      return;
    }
    const request = pending.get(msg.id);
    if (!request || msg.method) {
      return;
    }
    pending.delete(msg.id);
    if (msg.error) {
      request.reject(
        Object.assign(Error(msg.error.message, { cause: 'rpc-rejected' }), {
          code: msg.error.code,
        }),
      );
    } else {
      request.resolve(msg.result);
    }
  });
  /** @param {string} method @param {object} params @param {number} [timeout] */
  async function rpc(method, params, timeout = 30_000) {
    if (socket.readyState !== WebSocket.OPEN) {
      throw Error('Codex unavailable.', { cause: 'rpc-rejected' });
    }
    if (warning && method.startsWith('thread/queue/')) {
      throw Error(warning, { cause: 'rpc-rejected' });
    }
    const key = ++id;
    const timer = setTimeout(() => {
      const job = pending.get(key);
      if (job) {
        pending.delete(key);
        job.reject(Error('Codex timed out during ' + method + '.'));
      }
    }, timeout);
    try {
      return await new Promise((resolve, reject) => {
        pending.set(key, { reject, resolve });
        socket.send(JSON.stringify({ id: key, method, params }));
      });
    } finally {
      pending.delete(key);
      clearTimeout(timer);
    }
  }
  try {
    await new Promise((ok, fail) => {
      socket.once('open', ok);
      socket.once('error', fail);
    });
    const info = await rpc('initialize', {
      capabilities: { experimentalApi: true },
      clientInfo: { name: 'gleam', title: 'Gleam', version: '1' },
    });
    warning = compatibility(info?.userAgent);
    if (warning) {
      console.warn(warning);
    }
    socket.send(JSON.stringify({ method: 'initialized' }));
    return {
      close,
      get closed() {
        return socket.readyState !== WebSocket.OPEN;
      },
      rpc,
    };
  } catch (error) {
    close();
    throw error;
  }
}

// Scope discovery to each live connection. Directory refreshes also run on
// streaming updates and must not keep querying the model providers.
/** @typedef {import('../agent/protocol.ts').Model} PhoneModel */
/** @type {WeakMap<Function, {until:number, models:Promise<PhoneModel[]>}>} */
const catalogs = new WeakMap();
/** @param {Function} connection @param {()=>Promise<PhoneModel[]>} read */
function catalog(connection, read) {
  const cached = catalogs.get(connection);
  if (cached && cached.until > Date.now()) {
    return cached.models;
  }
  const models = read().catch((error) => {
    catalogs.delete(connection);
    throw error;
  });
  catalogs.set(connection, { models, until: Date.now() + 300_000 });
  return models;
}
/** @param {import('./contracts.ts').RPC} rpc */
function codexModels(rpc) {
  return catalog(rpc, async () => {
    /** @type {PhoneModel[]} */
    const models = [];
    /** @type {string|undefined} */
    let cursor;
    do {
      const page = await rpc('model/list', { cursor, includeHidden: false });
      models.push(
        ...page.data.filter((m) => !m.hidden && !m.model.startsWith('claude:')).map(toModel),
      );
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    return models;
  });
}
/** @param {NonNullable<ChatSession['claude']>} call */
function claudeModels(call) {
  return catalog(call, async () => {
    const models = await call('phoneModels', {});
    return models.filter(/** @param {PhoneModel} m */ (m) => m.id.startsWith('claude:'));
  });
}

/** @param {import('./routes.mjs').Routes} routes @param {import("./contracts.ts").Delivery} event @param {import('./contracts.ts').RPC} rpc @param {Buffer|null|undefined} key @param {ChatSession['claude']} [claude] @param {ReviewIndex} [reviews] @param {RepositoryTracker} [tracker] @param {import('./workspacePhone.mjs').Hub} [hub] @param {ChatSession['titles']} [titles] */
export async function deliver(routes, event, rpc, key, claude, reviews, tracker, hub, titles) {
  if (!event.sealed || !key) {
    return;
  }
  const command = readCommand(event, key, routes.agent);
  const receipt = event.receipt;
  let threadId = command.thread;
  const previousState = routes.state(receipt);
  if (previousState === 'rejected') {
    return;
  }
  if (previousState === 'started') {
    return previousState;
  }
  const state =
    event.state === 'queued' ? transitionDelivery(previousState, 'queued') : previousState;
  if (machineId(threadId.replace(/^new:/, ''))) {
    return deliverRemote(hub, routes, receipt, command, state, { home: routes.home, key });
  }
  // Only an explicit refusal permits a retry. A timeout or disconnect
  // leaves a claimed receipt in flight until Codex echoes its client ID.
  let claimed = false;
  /** @param {unknown} error @returns {never} */
  function refused(error) {
    if (Error.isError(error) && error.cause === 'rpc-rejected') {
      // Invalid JSON-RPC parameters cannot succeed on the same input.
      if ('code' in error && error.code === -32_602) {
        routes.record(receipt, 'rejected', claimed ? 'sending' : 'ready');
      } else if (claimed) {
        routes.record(receipt, 'ready');
      }
    }
    throw error;
  }
  /** @param {string} id */
  function claim(id) {
    if (app && command.appRevision) {
      routes.registerInput(id, clientUserMessageId, app, command.appRevision);
    }
    if (app) {
      reviews?.sharePhoneInput(
        id,
        clientUserMessageId,
        routes.turnContext(id, clientUserMessageId),
      );
    }
    claimed = routes.record(receipt, 'sending');
    if (!claimed) {
      throw Error('Waiting for Codex to confirm delivery.');
    }
  }
  const choice =
    'model' in command && command.model
      ? { effort: command.effort, model: command.model }
      : undefined;
  const fast = 'fast' in command ? command.fast : undefined;
  const tier = fast === undefined ? {} : { serviceTier: fast ? 'priority' : null };
  const wantsClaude = choice?.model.startsWith('claude:');
  const runner = process.env.GLEAM_RUNNER_ROOT;
  const runnerClaude = process.env.GLEAM_PHONE_AGENT === 'claude';
  const clientUserMessageId = 'gleam-' + receipt;
  const creatingApp = command?.thread.startsWith('new:app:') ? threadId.slice(8) : undefined;
  const app =
    creatingApp ??
    (command.appRevision && routes.sourceApp(threadId, command.appRevision)) ??
    routes.turnContext(threadId).app?.id;
  const { images, links } = command.files
    ? await resolveUploads(routes.home, key, command.files)
    : { images: [], links: [] };
  const text = [command.text, ...links].filter((part) => part.trim()).join('\n\n');
  const input = [
    ...(text ? [{ text, text_elements: [], type: 'text' }] : []),
    ...images.map((path) => ({ path, type: 'localImage' })),
  ];
  // Preserve the binding across retries and two first messages arriving
  // before the directory reaches the phone.
  if (threadId.startsWith('new:')) {
    const existing = routes.created(receipt);
    const previous = creatingApp && routes.appChats()[creatingApp];
    if (existing) {
      threadId = existing;
    } else if (
      previous &&
      (isClaude(previous) || (await listThreads(rpc, previous)).some((t) => t.id === previous))
    ) {
      routes.bind(receipt, previous);
      threadId = previous;
    }
  }
  const creating = threadId.startsWith('new:');
  const useClaude = creating ? (runner ? runnerClaude : !!wantsClaude) : isClaude(threadId);
  if (choice && state === 'ready' && wantsClaude !== useClaude) {
    routes.record(receipt, 'rejected', 'ready');
    throw Error('Cannot switch this chat to another agent.');
  }
  if (useClaude && !claude) {
    return;
  }
  if (choice && state === 'ready') {
    const models = useClaude && claude ? await claudeModels(claude) : await codexModels(rpc);
    const selected = models.find((m) => m.id === choice.model);
    if (
      !selected ||
      (fast && !selected.fast) ||
      (choice.effort !== undefined && !selected.efforts.includes(choice.effort))
    ) {
      if (models.length) {
        routes.record(receipt, 'rejected', 'ready');
      }
      throw Error('The selected model or reasoning effort is unavailable.');
    }
  }
  if (creating) {
    // Only the Mac resolves the project ID to folders. A runner always uses its own checkout.
    const unassigned = threadId === 'new:unassigned';
    const root = runner || process.env.GLEAM_APPS_HOME || join(homedir(), 'Projects', 'apps');
    const projects = unassigned && !runner ? [] : await listProjects(rpc);
    const project =
      runner || creatingApp
        ? projects.find((p) => p.roots.some((r) => r.path === root))
        : projects.find((p) => p.id === threadId.slice(4));
    if (
      (runner && !project) ||
      (!unassigned && !creatingApp && threadId !== 'new:' + project?.id)
    ) {
      return;
    }
    const roots =
      runner || creatingApp
        ? [root]
        : unassigned
          ? [personalRelay() ? homedir() : root]
          : (project?.roots.map((r) => r.path) ?? []);
    if (useClaude && claude) {
      const chat = await claude('create', {
        cwd: roots[0],
        folders: roots,
        model: choice?.model ?? 'claude:sonnet',
        projectId: project?.id,
      });
      routes.bind(receipt, chat.id, creatingApp);
      threadId = chat.id;
      tracker?.bind(threadId, roots);
    } else {
      const { thread } = await rpc('thread/start', {
        ...tier,
        dynamicTools,
        ...(choice && { model: choice.model }),
        cwd: roots[0],
        projectId: project?.id,
        runtimeWorkspaceRoots: roots,
      }).catch(refused);
      routes.bind(receipt, thread.id, creatingApp);
      tracker?.bind(thread.id, roots);
      await tracker?.track(thread.id, 'begin');
      claim(thread.id);
      const suggest = titles && !thread.name && !creatingApp && command.text?.trim();
      const started = await rpc('turn/start', {
        ...choice,
        ...tier,
        additionalContext: {
          gleam: {
            kind: 'application',
            value: [
              'Sent from Gleam on iPhone. Use the Gleam skill for Home Screen widgets and mini apps.',
              visualGuide && 'For small charts and interactive examples use ' + visualGuide,
              toolGuide,
              suggest && titleGuide,
            ]
              .filter(Boolean)
              .join(' '),
          },
        },
        clientUserMessageId,
        input,
        threadId: thread.id,
      }).catch(async (error) => {
        await tracker?.track(thread.id, 'cancel');
        return refused(error);
      });
      if (choice && fast !== undefined) {
        routes.speed(thread.id, choice.model, fast);
      }
      routes.record(receipt, 'started');
      if (suggest && titles && started?.turn?.id) {
        titles.start(
          thread.id,
          started.turn.id,
          async () =>
            !!(await rpc('thread/read', { includeTurns: false, threadId: thread.id })).thread.name,
          (name) => rpc('thread/name/set', { name, threadId: thread.id }),
        );
      } else if (!thread.name) {
        const title =
          creatingApp?.replace(/^./, (/** @type {string} */ c) => c.toUpperCase()) ||
          command.text?.trim().split('\n')[0] ||
          command.files?.[0]?.name ||
          'New chat';
        await rpc('thread/name/set', {
          name: Array.from(title).slice(0, 72).join(''),
          threadId: thread.id,
        }).catch(() => {});
      }
      return 'started';
    }
  }
  if (isClaude(threadId)) {
    if (!claude || !(await listedClaude(claude, threadId))) {
      return;
    }
    await tracker?.track(threadId, 'begin');
    routes.record(receipt, 'sending');
    await claude('phoneSend', {
      ...choice,
      ...(app && { app: { id: app, revision: command.appRevision } }),
      receipt,
      ...(images.length ? { images } : null),
      reviews: reviews?.tokens(threadId),
      // Claude requires a text block even for a photo sent on its own.
      text: text || images.map((path) => basename(path)).join(', '),
      threadId,
    }).catch(async (error) => {
      await tracker?.track(threadId, 'cancel');
      throw error;
    });
    routes.record(receipt, 'started');
    return 'started';
  }
  if (command && !(await listThreads(rpc, threadId)).some((entry) => entry.id === threadId)) {
    return;
  }
  const { thread } = await rpc('thread/read', { includeTurns: false, threadId });
  if (thread.id !== threadId || thread.path?.includes('/archived_sessions/')) {
    return;
  }
  let queued;
  let otherQueued = false;
  {
    // Check the queue before history so a transition between the two reads
    // cannot make us miss a submission that just started.
    /** @type {string | undefined} */
    let cursor;
    const cursors = new Set();
    do {
      if (cursors.has(cursor)) {
        throw Error('Repeated queue cursor.');
      }
      cursors.add(cursor);
      const page = await rpc('thread/queue/list', { cursor, limit: 100, threadId });
      otherQueued ||= page.data.length > 0;
      queued = page.data.some((item) => item.clientUserMessageId === clientUserMessageId);
      cursor = page.nextCursor;
    } while (!queued && cursor);
    if (!queued) {
      // An uncertain steer may be absent from a turn summary. Only walk
      // older history when checking a prior write, never for a fresh send.
      const retry = state === 'sending' || state === 'queued';
      const historyCursors = new Set();
      do {
        const page = await rpc('thread/turns/list', {
          cursor,
          deferImages: true,
          itemsView: retry ? 'full' : 'summary',
          limit: 32,
          threadId,
        });
        if (
          page.data.some(
            (turn) => observeDelivery(state, clientUserMessageId, turn.items) === 'started',
          )
        ) {
          routes.record(receipt, 'started');
          return 'started';
        }
        cursor = page.nextCursor ?? undefined;
        if (cursor && historyCursors.has(cursor)) {
          throw Error('Repeated history cursor.');
        }
        historyCursors.add(cursor);
      } while (retry && cursor);
      if (state === 'sending') {
        // The writer may still accept a timed-out add. Codex doesn't
        // deduplicate client IDs, so never replay an ambiguous mutation.
        throw Error('Waiting for Codex to confirm delivery.');
      }
      // An acknowledged message may have been removed from the queue by the user.
      if (state === 'queued') {
        return;
      }
    }
  }
  let resumed = false;
  if (!queued) {
    // queue/add has no per-message settings. Change subsequent turns only
    // after earlier queued messages have started under their own settings.
    if (
      choice &&
      (fast !== undefined ||
        thread.model !== choice.model ||
        thread.reasoningEffort !== choice.effort)
    ) {
      if (otherQueued) {
        throw Error('Waiting for the previous queued message to start.');
      }
      if (thread.status.type === 'notLoaded') {
        await rpc('thread/resume', { excludeTurns: true, threadId });
        resumed = true;
      }
      await rpc('thread/settings/update', { ...choice, ...tier, threadId }).catch(refused);
      if (fast !== undefined) {
        routes.speed(threadId, choice.model, fast);
      }
    }
    const idle = !otherQueued && thread.status?.type !== 'active';
    if (idle) {
      await tracker?.track(threadId, 'begin');
    }
    claim(threadId);
    await rpc('thread/queue/add', { clientUserMessageId, input, threadId }).catch(async (error) => {
      if (idle) {
        await tracker?.track(threadId, 'cancel');
      }
      return refused(error);
    });
  }
  if (routes.state(receipt) === 'started') {
    return 'started';
  }
  routes.record(receipt, 'queued');
  if (!resumed && thread.status.type === 'notLoaded') {
    try {
      // Same behavior as codex queue --resume. An open desktop conversation
      // owns its writer and consumes the shared queue itself.
      await rpc('thread/resume', { excludeTurns: true, threadId });
    } catch (error) {
      if (!Error.isError(error) || !error.message.includes('active writer')) {
        throw error;
      }
    }
  }
  return 'queued';
}

/** @param {ChatSession|null} session */
async function daemon(session) {
  if (
    !personalRelay() &&
    (!process.env.CODEX_HOME ||
      process.env.CODEX_HOME === join(homedir(), '.codex') ||
      !process.env.GLEAM_APPS_HOME)
  ) {
    throw Error('Use a separate Codex home and apps directory for this agent.');
  }
  const socket = join(
    process.env.CODEX_HOME || join(homedir(), '.codex'),
    'app-server-control/app-server-control.sock',
  );
  if (!existsSync(socket)) {
    await promisify(execFile)('codex', ['app-server', 'daemon', 'start'], { timeout: 20_000 });
  }
  return connect(socket, session);
}

/** @param {{stdout:NodeJS.ReadableStream,stdin:{write:(line:string)=>unknown,writable:boolean}}} channel @param {import('./routes.mjs').Routes} routes @param {Buffer|null|undefined} key */
export function watch(channel, routes, open = daemon, key, localHost = false) {
  const primary = currentAgent() === 'primary';
  // A secondary session can only accept individually paired device keys.
  if (!primary) {
    key = randomBytes(32);
  }
  const workspaceID =
    personalRelay() &&
    open === daemon &&
    !process.env.GLEAM_RUNNER_ROOT &&
    !process.env.GLEAM_TEST &&
    (!process.env.CODEX_HOME || process.env.CODEX_HOME === join(homedir(), '.codex')) &&
    (!process.env.GLEAM_RELAY_HOME || localHost)
      ? workspaceIdentity()
      : workspaceIdentity(routes.home);
  // The gateway hostname may belong to a different computer. Keep the
  // workspace label inside the encrypted directory, separate from routing.
  const device = primary ? hostname().replace(/\.local$/i, '') : currentAgent();
  let workspace = routes.workspaceLabel(workspaceID) ?? { icon: initialIcon(device), name: device };
  const phones = () => active(routes.home);
  const session = key
    ? new ChatSession(key, personalRelay() && open === daemon ? undefined : async () => ({}))
    : null;
  let claudeProfile = '';
  /** @type {MachineHub|undefined} */
  let hub;
  /** @type {ReturnType<typeof connectClaude> | undefined} */
  let host;
  if (session) {
    // A paired Mac shares its local cache with Electron. Isolate other agents
    // and test fixtures in their own profiles.
    const desktopProfile =
      personalRelay() &&
      open === daemon &&
      process.platform === 'darwin' &&
      !process.env.GLEAM_RUNNER_ROOT &&
      !process.env.GLEAM_TEST &&
      (!process.env.CODEX_HOME || process.env.CODEX_HOME === join(homedir(), '.codex'));
    const shared = desktopProfile && !process.env.GLEAM_RELAY_HOME;
    if (shared || (desktopProfile && localHost && process.env.GLEAM_RELAY_HOME === routes.home)) {
      claudeProfile = join(homedir(), 'Library', 'Application Support', 'Gleam');
    }
    if (
      primary &&
      open === daemon &&
      process.env.GLEAM_RUNNER_ROOT &&
      process.env.GLEAM_RUNNER_CLAUDE === routes.home
    ) {
      claudeProfile = routes.home;
    }
    if (primary && desktopProfile && claudeProfile) {
      hub = new MachineHub(
        claudeProfile,
        (event) => session.workspaceEvent(event),
        () => session.changed?.(),
        true,
      );
      session.hub = hub;
      hub.start();
    }
    session.toolScope = (thread, clientId) => {
      return {
        ...routes.turnContext(thread, clientId),
        device: 'iphone',
        reviews: session.reviews?.tokens(thread),
        root: desktopProfile && claudeProfile ? join(claudeProfile, 'reviews') : undefined,
      };
    };
    const profile = shared ? claudeProfile : routes.home;
    if (shared && !existsSync(profile)) {
      try {
        mkdirSync(profile, { mode: 0o700, recursive: true });
      } catch {
        // The cache falls back to memory.
      }
    }
    if (desktopProfile && claudeProfile && existsSync(claudeProfile)) {
      try {
        session.prompts = new PromptDrafts(join(claudeProfile, 'prompts.sqlite'));
      } catch {
        console.error('Prompt sync unavailable. Chats can still be delivered.');
      }
    }
    if (desktopProfile && claudeProfile) {
      session.repositories = new RepositoryTracker(claudeProfile);
      session.reviews = ReviewIndex.open(
        join(claudeProfile, 'reviews.sqlite'),
        [join(claudeProfile, 'reviews'), join(homedir(), '.codex', 'visualizations')],
        (threadId) => {
          session.changed?.();
          void session.companion({ reviewsChanged: true, threadId }).catch(() => {});
        },
      );
    }
    void session.reviews?.refreshAll().catch(() => {});
    session.blockers = new Blockers(join(profile, 'blockers.sqlite'));
    session.upload = (key, file) => receiveUpload(routes.home, key, file);
    session.exchange = (input) => exchange(routes, input);
  }
  /** @type {ReturnType<typeof daemon>|undefined} */
  let connection;
  // A Claude-only Mac may not have the Codex CLI. An empty directory response
  // is safe, but never translate Codex mutations or new chats to Claude.
  let retryAt = 0;
  const offline = {
    close() {},
    get closed() {
      return (!session?.claude && !hub?.views().length) || Date.now() >= retryAt;
    },
    /** @param {string} method */
    async rpc(method) {
      if (method === 'thread/list' || method === 'project/list') {
        return { data: [] };
      }
      throw Error('Codex unavailable.');
    },
  };
  async function clientForRelay() {
    const previous = connection;
    if (previous && !(await previous).closed) {
      return previous;
    }
    if (previous !== connection) {
      return clientForRelay();
    }
    connection = open(session).catch((error) => {
      if (session?.claude || hub?.views().length) {
        retryAt = Date.now() + 12_000;
        return offline;
      }
      connection = undefined;
      throw error;
    });
    return connection;
  }
  // Read review history on an independent connection. Large history pages must
  // never interrupt a prompt, approval or event subscription.
  /** @type {Awaited<ReturnType<typeof daemon>>|undefined} */
  let reviewReader;
  /** @type {ReturnType<typeof daemon>|undefined} */
  let opening;
  async function reader() {
    if (!reviewReader || reviewReader.closed) {
      opening ??= daemon(null).finally(() => {
        opening = undefined;
      });
      reviewReader = await opening;
    }
    if (lifetime.signal.aborted) {
      reviewReader.close();
      throw Error('Disconnected');
    }
    return reviewReader;
  }
  if (session && open === daemon) {
    session.lookup = async (method, params) => (await reader()).rpc(method, params);
  }
  /** @param {string} threadId @param {string} [cursor] */
  async function reviewPage(threadId, cursor) {
    return readReviewPage(threadId, cursor, async (params) =>
      (await reader()).rpc('thread/turns/list', params),
    );
  }
  let previous = '';
  let updating = false;
  let again = false;
  let watching = false;
  const lifetime = new AbortController();
  // Keep the directory local to this relay. Per-phone pages and attachments
  // have different access checks and never enter this shared view.
  const projection = createDirectory();
  let previousWorking = new Set();
  let previousWaiting = new Set();
  /** @param {number} revision */
  async function watchDesktop(revision) {
    if (watching || lifetime.signal.aborted) {
      return;
    }
    watching = true;
    const next = await desktop({ watch: revision }, lifetime.signal);
    watching = false;
    if (lifetime.signal.aborted || next.revision == null) {
      return;
    }
    if (next.revision === revision) {
      void watchDesktop(revision);
    } else {
      // Coalesce a burst of project and thread updates from the same render.
      setTimeout(directory, 100);
    }
  }
  // Preserve desktop-only attachment on the original Mac. An explicitly
  // joined machine may have no desktop process to start its local host.
  let nextLaunch = 0;
  let staleSocket = false;
  /** @returns {Promise<import('../agent/protocol.ts').Thread[]>} */
  async function claudeThreads(enabled = true) {
    if (!session || !claudeProfile || lifetime.signal.aborted) {
      return [];
    }
    if (
      !host &&
      enabled &&
      !primary &&
      personalRelay() &&
      nextLaunch <= Date.now() &&
      (staleSocket || !existsSync(claudeSocket(claudeProfile))) &&
      phones().length
    ) {
      nextLaunch = Date.now() + 60_000;
      await startMachineClaude(claudeProfile, lifetime.signal);
    }
    if (!host && !lifetime.signal.aborted && existsSync(claudeSocket(claudeProfile))) {
      host = connectClaude(
        claudeProfile,
        (event) => session.receiveClaude(event),
        () => {
          session.claude = undefined;
          if (session.relayClaude) {
            session.streaming.updateLimits({ claudeUsage: undefined });
            session.claudeDirty = true;
          }
          host = undefined;
          for (const id of session.streaming.keys()) {
            if (isClaude(id)) {
              session.streaming.delete(id);
            }
          }
          session.updates.signal();
        },
      );
      try {
        await host.ready;
        staleSocket = false;
        session.claude = host?.call;
      } catch (error) {
        staleSocket = true;
        throw error;
      }
    }
    return session.claude ? (await session.claude('list', {})).threads : [];
  }

  async function directory() {
    if (updating) {
      again = true;
    }
    if (!key || updating || lifetime.signal.aborted) {
      return;
    }
    updating = true;
    let client;
    try {
      hub?.reload();
      const companion =
        personalRelay() && open === daemon ? await desktop({ directory: true }) : {};
      const claude = await claudeThreads(companion.enabled?.claude).catch(() => []);
      client = await clientForRelay();
      if (companion.revision != null) {
        void watchDesktop(companion.revision);
      }
      const listed = await conversationDirectory(
        client.rpc,
        routes,
        companion.projects,
        companion.threads?.filter((t) => !machineId(t.id)),
        claude,
        session?.repositories,
      );
      const [codex, anthropic] = await Promise.all([
        companion.enabled?.codex === false ? [] : codexModels(client.rpc).catch(() => []),
        session?.claude && companion.enabled?.claude !== false
          ? claudeModels(session.claude).catch(() => [])
          : [],
      ]);
      Object.assign(listed, {
        models: [...codex, ...anthropic],
        newChatAgent: process.env.GLEAM_RUNNER_ROOT
          ? process.env.GLEAM_PHONE_AGENT === 'claude'
            ? 'claude'
            : 'codex'
          : undefined,
        rejected: routes.recentRejections(),
        usage: session?.accountUsage(client === offline ? undefined : client.rpc, companion),
      });
      if (session?.reviews && companion.enabled?.codex !== false) {
        void session.reviews.reconcile(
          listed.threads
            .filter((t) => !t.active && !isClaude(t.id))
            .map((t) => ({ id: t.id, updated: t.updated * 1000 })),
          reviewPage,
        );
      }
      session?.shareReviews(listed.threads, companion.threads);
      const waiting = new Set(companion.waiting);
      for (const entry of claude) {
        if (entry.blockerID) {
          waiting.add(entry.id);
        }
      }
      const workingThreads = new Set();
      const parents = new Map();
      for (const row of companion.threads ?? []) {
        if (row.working) {
          workingThreads.add(row.id);
        }
        for (const child of row.agents ?? []) {
          parents.set(child, row.id);
          if (waiting.has(child)) {
            waiting.add(row.id);
          }
        }
      }
      for (const id of previousWorking.symmetricDifference(workingThreads)) {
        session?.updates.signal(id);
      }
      previousWorking = workingThreads;
      const blockers = session?.blockers?.snapshot();
      for (const chat of listed.threads) {
        if (workingThreads.has(chat.id)) {
          chat.active = true;
        }
        const blocker = blockers?.get(chat.id);
        if (blocker && !chat.active) {
          Object.assign(chat, blocker);
        }
        if (waiting.has(chat.id)) {
          Object.assign(chat, { waiting: true });
        }
      }

      const requests = [];
      for (const { request } of session?.requests.values() ?? []) {
        const prompt = /** @type {import('../agent/protocol.ts').Request} */ (request);
        if (prompt.questions.some((q) => q.secret)) {
          continue;
        }
        // The desktop can know about a child before the relay gets its
        // ancestry. Route the indicator only. Replies still use the owner.
        const id = prompt.rootThreadId ?? prompt.threadId;
        const parent = parents.get(id);
        requests.push(parent ? { ...prompt, rootThreadId: parent } : prompt);
        waiting.add(parent ?? id);
      }
      for (const id of previousWaiting.symmetricDifference(waiting)) {
        session?.updates.signal(id);
      }
      previousWaiting = waiting;
      const remote = phoneMachines(hub?.views() ?? []);
      session?.shareReviews(remote.threads, companion.threads);
      if (remote.machines.length) {
        Object.assign(listed, { machines: remote.machines });
      }
      projection.replace(
        [...listed.projects, ...remote.projects],
        [...listed.threads, ...remote.threads],
        [...requests, ...remote.requests],
      );
      if (
        companion.workspace?.name &&
        (companion.workspace.name !== workspace.name || companion.workspace.icon !== workspace.icon)
      ) {
        workspace = routes.workspaceLabel(workspaceID, companion.workspace) ?? workspace;
      }
      const threads = {
        ...listed,
        ...projection.read(),
        workspaceIcon: workspace.icon,
        workspaceID,
        workspaceName: workspace.name,
      };
      const paired = phones();
      const signature = JSON.stringify([threads, paired.map((d) => d.id)]);
      if (signature !== previous) {
        const revision = randomUUID();
        Object.assign(threads, { revision });
        const legacy = primary ? sealDirectory(threads, key) : undefined;
        const directory =
          paired.length || !primary
            ? JSON.stringify({
                legacy,
                ...Object.fromEntries(paired.map((d) => [d.id, sealDirectory(threads, d.key)])),
              })
            : legacy;
        channel.stdin.write(JSON.stringify({ directory }) + '\n');
        previous = signature;
        session?.updates.published(revision);
      }
    } catch {
      console.error('Thread refresh unavailable.');
    } finally {
      updating = false;
      if (again) {
        again = false;
        void directory();
      }
    }
  }
  if (session) {
    session.started = (receipt) => routes.record(receipt, 'started');
    session.speed = (id, model, fast) => routes.speed(id, model, fast);
    session.branchTitle = projection.branchTitle;
    session.changed = () => void directory();
  }
  const refresh = setInterval(directory, 12_000);
  void directory();
  /** @type {import("./contracts.ts").Delivery[]} */
  let events = [];
  let working = false;
  async function processEvents() {
    if (working || !events.length) {
      return;
    }
    working = true;
    let client;
    try {
      const blocked = new Set();
      for (const event of events) {
        // A catalog receipt alone never authorizes a turn.
        if (
          !key ||
          typeof event?.receipt !== 'string' ||
          !event.sealed ||
          routes.state(event.receipt) === 'rejected'
        ) {
          continue;
        }
        let destination;
        try {
          const sender = [
            ...(primary ? [key] : []),
            ...phones()
              .filter((d) => !d.readOnly)
              .map((d) => d.key),
          ].find((candidate) => {
            try {
              destination = readCommand(event, candidate, routes.agent).thread;
              return true;
            } catch {
              return false;
            }
          });
          if (!sender || blocked.has(destination)) {
            continue;
          }
          client ??= await clientForRelay();
          const state = await deliver(
            routes,
            event,
            client.rpc,
            sender,
            session?.claude,
            session?.reviews,
            session?.repositories,
            hub,
            session?.titles,
          );
          if (!state && destination && machineId(String(destination).replace(/^new:/, ''))) {
            // Never let another prompt overtake a pending send on the same workspace thread.
            blocked.add(destination);
          }
          if (state && event.sealed && session?.prompts) {
            const command = readCommand(event, sender, routes.agent);
            if (command.draftTokens) {
              try {
                session.prompts.sync(command.thread, undefined, command.draftTokens.split(','));
              } catch {
                // The phone retries deletion independently. Never redeliver a turn for this.
                console.error('Could not clear the delivered prompt.');
              }
            }
          }
          if (state && event.state !== state) {
            channel.stdin.write(JSON.stringify({ receipt: event.receipt, state }) + '\n');
            if (state === 'started' && routes.created(event.receipt)) {
              void directory();
            }
          }
        } catch (error) {
          if (routes.state(event.receipt) === 'rejected') {
            // Tell the paired phone privately. A refused prompt must neither
            // clear the shared draft nor stall later messages to this chat.
            void directory();
            continue;
          }
          if (destination) {
            blocked.add(destination);
          }
          console.error(
            'Chat delivery paused for',
            event.receipt,
            Error.isError(error) ? error.message.slice(0, 180) : 'Unknown error',
          );
        }
      }
    } finally {
      working = false;
    }
  }
  const timer = setInterval(processEvents, 3000);
  const lines = createInterface({ input: channel.stdout });
  lines.on('line', (line) => {
    const data = JSON.parse(line);
    if (data.chat) {
      if (!session) {
        return;
      }
      void clientForRelay()
        .then(async (c) => {
          if (!key) {
            return null;
          }
          for (const phone of [...(primary ? [{ key, readOnly: false }] : []), ...phones()]) {
            try {
              return await session.handle(
                data.sealed,
                c.rpc,
                phone.key,
                phone.readOnly,
                data.stream === true
                  ? (sealed) => {
                      if (
                        !channel.stdin.writable ||
                        (phone.key !== key && !phones().some((p) => p.key.equals(phone.key)))
                      ) {
                        return false;
                      }
                      channel.stdin.write(
                        JSON.stringify({ chat: data.chat, more: true, sealed }) + '\n',
                      );
                      return true;
                    }
                  : undefined,
              );
            } catch {
              continue;
            }
          }
          return null;
        })
        .catch(() => null)
        .then((sealed) => {
          if (channel.stdin.writable) {
            channel.stdin.write(JSON.stringify({ chat: data.chat, sealed }) + '\n');
          }
        });
      return;
    }
    events = data;
    void processEvents();
  });
  lines.on('close', () => {
    lifetime.abort();
    hub?.close();
    session?.reviews?.close();
    reviewReader?.close();
    session?.prompts?.close();
    host?.close();
    clearInterval(timer);
    clearInterval(refresh);
    connection?.then((c) => c.close()).catch(() => {});
  });
}

/** @param {string} host */
export function sshRelay(host) {
  process.umask(0o077);
  const ssh = spawn(
    'ssh',
    [
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'ConnectTimeout=10',
      '-o',
      'ServerAliveInterval=15',
      '-o',
      'ServerAliveCountMax=2',
      host,
      'env GLEAM_AGENT=' +
        currentAgent() +
        ' PATH=/opt/homebrew/bin:$PATH node ~/Projects/gleam/mobile/watch.mjs',
    ],
    { stdio: ['pipe', 'pipe', 'inherit'] },
  );
  ssh.on('exit', () => process.exit(1));
  const path = join(homedir(), '.gleam-mobile/phone.key');
  watch(
    ssh,
    new Routes(),
    daemon,
    currentAgent() === 'primary' && existsSync(path) ? readFileSync(path) : null,
  );
}
