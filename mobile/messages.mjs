import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import { previewTitle } from '../codex/protocol.ts';
import { feedbackReceipt, messageReceipt } from './catalog.mjs';

// CryptoKit's combined AES.GCM representation is nonce, ciphertext, then tag.
/** @param {object} threads @param {Buffer} key */
export function sealDirectory(threads, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, nonce);
  cipher.setAAD(Buffer.from('gleam-threads-v1'));
  const data = cipher.update(JSON.stringify(threads));
  return Buffer.concat([nonce, data, cipher.final(), cipher.getAuthTag()]).toString('base64');
}
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
/** @param {unknown} id */
export function isClaude(id) {
  return typeof id === 'string' && id.startsWith('claude:') && uuid.test(id.slice(7));
}
/** @param {string} sealed @param {Buffer} key @param {string} purpose */
function open(sealed, key, purpose) {
  const bytes = Buffer.from(sealed, 'base64');
  if (bytes.length < 28 || bytes.toString('base64') !== sealed) {
    throw Error('Unexpected envelope.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(bytes.subarray(-16));
  const value = JSON.parse(
    Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]).toString(),
  );
  if (
    purpose === 'gleam-message-v1' &&
    typeof value.thread === 'string' &&
    /^new:app:[a-z0-9][a-z0-9_-]{0,63}$/.test(value.thread)
  ) {
    return value;
  }
  if (value.thread === 'new:unassigned') {
    return value;
  }
  if (
    typeof value.thread !== 'string' ||
    (!isClaude(value.thread) && !uuid.test(value.thread.replace(/^new:/, '')))
  ) {
    throw Error('Invalid destination.');
  }
  return value;
}

/** @param {import("./contracts.ts").Delivery} options @param {Buffer} key */
export function readCommand({ receipt, sealed }, key, agent = 'primary') {
  if (!sealed || messageReceipt(agent, sealed) !== receipt) {
    throw Error('Unexpected envelope.');
  }
  const { appRevision, draftTokens, effort, model, text, thread } = open(
    sealed,
    key,
    'gleam-message-v1',
  );
  if (typeof text !== 'string' || !text.trim() || Buffer.byteLength(text) > 32_768) {
    throw Error('Invalid message.');
  }
  if (
    appRevision !== undefined &&
    (typeof appRevision !== 'string' || !/^[a-f0-9]{64}$/.test(appRevision))
  ) {
    throw Error('Invalid app revision.');
  }
  if (
    (model !== undefined && (typeof model !== 'string' || !model || model.length > 256)) ||
    (effort !== undefined &&
      (!model || typeof effort !== 'string' || !effort || effort.length > 64))
  ) {
    throw Error('Invalid model selection.');
  }
  return {
    ...(model ? { effort, model } : null),
    appRevision,
    text,
    thread,
    ...(typeof draftTokens === 'string' ? { draftTokens } : null),
  };
}

// A destination override is bound to one exact feedback submission. It never
// comes from the review HTML or changes the published revision's default.
/** @param {import("./contracts.ts").Delivery} options @param {Buffer} key */
export function readTarget({ id, receipt, revision, target }, key, agent = 'primary') {
  if (!target) {
    throw Error('Missing destination.');
  }
  const value = open(target, key, 'gleam-route-v1');
  const expected = feedbackReceipt(agent, id, revision, value.submission);
  if (
    value.id !== id ||
    value.revision !== revision ||
    !/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) ||
    !/^[0-9a-f]{64}$/.test(revision) ||
    expected !== receipt
  ) {
    throw Error('Mismatched review destination.');
  }
  return { appRevision: undefined, text: undefined, thread: value.thread };
}

/** @param {import('./contracts.ts').RPC} rpc @returns {Promise<import("./contracts.ts").Project[]>} */
export async function listProjects(rpc) {
  /** @type {string | undefined} */
  let cursor;
  const projects = [];
  do {
    const page = await rpc('project/list', { cursor, limit: 100 });
    for (const project of page.data) {
      if (uuid.test(project.id) && project.roots?.length) {
        projects.push(project);
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  return projects;
}

/** @param {import('./contracts.ts').RPC} rpc @param {import('./routes.mjs').Routes} routes @param {import("./contracts.ts").Metadata[]} [metadata] @param {import("./contracts.ts").DesktopThread[]} [rows] @param {import("../codex/types.ts").Thread[]} [claude] */
export async function conversationDirectory(rpc, routes, metadata = [], rows = [], claude = []) {
  const removed = new Set(metadata.filter((p) => p.removed).map((p) => p.id));
  const projects = (await listProjects(rpc)).filter((p) => !removed.has(p.id));
  // Local groups have no Codex project or workspace roots. They are only
  // for organizing existing conversations, never for routing new turns.
  for (const p of metadata) {
    if (p.local && p.name && uuid.test(p.id) && !projects.some((project) => project.id === p.id)) {
      projects.push({ id: p.id, name: p.name, roots: [] });
    }
  }
  // Older desktop conversations keep their project membership outside the app server.
  const desktop = await import('../codex/desktop.ts').catch(() => null);
  const assigned = desktop?.desktopProjects();
  // Snapshot before reading status so a concurrent start cannot match an older idle row.
  const started = routes.recentStarts();
  const order = new Map(rows.map((row, index) => [row.id, { index, project: row.projectID }]));
  const hidden = new Set();
  const listed = await listThreads(rpc, undefined, (t) => {
    const id = t.projectId ?? order.get(t.id)?.project ?? assigned?.(t);
    if (id && removed.has(id)) {
      hidden.add(t.id);
    }
    return projects.find((p) => p.id === id);
  });
  for (const t of claude) {
    if (!isClaude(t.id) || t.parentId) {
      continue;
    }
    const projectID = t.projectId ?? order.get(t.id)?.project;
    if (projectID && removed.has(projectID)) {
      continue;
    }
    const project = projects.find((p) => p.id === projectID);
    listed.push({
      active: t.active,
      ...(t.model && { effort: t.effort, model: t.model }),
      id: t.id,
      project: project?.name ?? '',
      projectID: project?.id,
      readRevision: t.readState?.revision,
      title: t.title,
      unread: t.readState ? !!t.readState.firstUnread : undefined,
      updated: Math.floor(t.updatedAt / 1000),
    });
  }
  if (claude.length) {
    listed.sort((a, b) => b.updated - a.updated);
  }
  const threads = listed.filter((t) => !hidden.has(t.id));
  // Preserve the positions of new and older chats outside the desktop page.
  if (order.size) {
    const shared = threads.filter((t) => order.has(t.id));
    shared.sort((a, b) => (order.get(a.id)?.index ?? 0) - (order.get(b.id)?.index ?? 0));
    let next = 0;
    for (const [i, t] of threads.entries()) {
      if (order.has(t.id)) {
        threads[i] = shared[next++];
      }
    }
  }
  const style = new Map(metadata.map((row, index) => [row.id, { ...row, index }]));
  projects.sort(
    (a, b) => (style.get(a.id)?.index ?? Infinity) - (style.get(b.id)?.index ?? Infinity),
  );
  for (const thread of threads) {
    const name = thread.projectID && style.get(thread.projectID)?.name;
    if (name) {
      thread.project = name;
    }
  }
  const current = new Set(threads.map((t) => t.id));
  return {
    apps: Object.fromEntries(
      Object.entries(routes.appChats()).filter(([, thread]) => current.has(thread)),
    ),
    created: routes.chats(),
    origins: routes.origins(),
    projects: projects.map(({ id, name, roots }) => {
      const meta = style.get(id);
      return meta
        ? {
            artwork: meta.artwork,
            ...(!roots.length && { local: true }),
            id,
            name: meta.name || name,
            template: meta.template,
            tint: meta.tint,
          }
        : { id, name };
    }),
    started,
    threads,
  };
}
/** @param {import('./contracts.ts').RPC} rpc @param {string} [id] @param {(thread:{id:string,cwd:string,projectId?:string})=>import("./contracts.ts").Project|undefined} [projectFor] */
export async function listThreads(rpc, id, projectFor) {
  const threads = [];
  /** @type {string | undefined} */
  let cursor;
  do {
    const page = await rpc('thread/list', {
      archived: false,
      currentAccountOnly: true,
      cursor,
      limit: 100,
      sortKey: 'updated_at',
      useStateDbOnly: true,
      ...(id ? { includedThreadIds: [id] } : null),
    });
    for (const t of page.data) {
      if (t.ephemeral || t.parentThreadId || !t.id) {
        continue;
      }
      const project = projectFor?.(t);
      threads.push({
        active: t.status?.type === 'active',
        ...(t.model && { effort: t.reasoningEffort ?? undefined, model: t.model }),
        id: t.id,
        project: project?.name ?? (projectFor ? '' : t.cwd ? basename(t.cwd) : ''),
        projectID: project?.id,
        readRevision: page.readStates?.[t.id]?.revision,
        title: t.name?.trim() || previewTitle(t.preview ?? '') || 'New chat',
        unread: page.readStates?.[t.id] ? !!page.readStates[t.id].firstUnread : undefined,
        updated: t.updatedAt,
      });
    }
    cursor = page.nextCursor;
  } while (cursor);
  return threads;
}
