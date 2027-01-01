import { machineId } from '../agent/machines.ts';
import { readReceipt } from '../agent/protocol.ts';
import { observeDelivery } from '../codex/delivery.ts';
import { resolveUploads } from './uploads.mjs';

/** @typedef {import('../agent/machines.ts').MachineView} Machine */
/** @typedef {Pick<import('../agent/machineHub.ts').MachineHub,'views'|'call'|'reload'|'resource'|'upload'>} Hub */

/** Resolve every operation against current permissions, even when the phone has
 * a cached directory. Never strip the scope and fall through to a local agent.
 * @param {Hub|undefined} hub @param {string} destination @param {boolean} write */
export function destinationMachine(hub, destination, write) {
  hub?.reload();
  const id = machineId(destination.replace(/^new:/, ''));
  const machine = hub?.views().find((m) => m.id === id);
  if (
    !machine ||
    machine.paused ||
    machine.phone === 'off' ||
    (write && machine.phone !== 'control')
  ) {
    throw Error('Workspace access denied');
  }
  return machine;
}

/** @param {Machine[]} views */
export function phoneMachines(views) {
  const enabled = views.filter((m) => m.phone !== 'off' && !m.paused);
  const machines = enabled.map(
    ({ claudeUsage, icon, id, models, name, online, phone, usage, workspaceID }) => ({
      icon,
      id,
      models,
      name,
      online,
      readOnly: phone !== 'control',
      usage: usage || claudeUsage ? { claude: claudeUsage, codex: usage } : undefined,
      workspaceID,
    }),
  );
  const projects = enabled.flatMap((machine) =>
    machine.projects.map(({ id, name }) => ({
      id,
      linkedTo: machine.links?.[id],
      local: machine.phone !== 'control',
      name,
    })),
  );
  const threads = enabled.flatMap((machine) =>
    machine.threads
      .filter((t) => !t.parentId)
      .map((t) => {
        const project = machine.projects.find((p) => p.id === (t.projectId ?? t.desktopProjectId));
        return {
          active: machine.online && t.active,
          blocker: t.blocker,
          blockerID: t.blockerID,
          effort: t.effort,
          id: t.id,
          model: t.model,
          project: project?.name ?? '',
          projectID: project?.id,
          ...readReceipt(t.readState),
          title: t.title || 'New chat',
          updated: Math.floor(t.updatedAt / 1000),
          waitingFor: t.waiting,
        };
      }),
  );
  const requests = enabled.flatMap((m) =>
    m.requests.filter((r) => !r.questions.some((q) => q.secret)),
  );
  return { machines, projects, requests, threads };
}

/** @param {Hub | undefined} hub @param {import('./routes.mjs').Routes} routes
 * @param {string} receipt @param {ReturnType<typeof import('./messages.mjs').readCommand>} command
 * @param {import('../codex/delivery.ts').DeliveryState} state
 * @param {{home:string,key:Buffer}} [sender] */
export async function deliverRemote(hub, routes, receipt, command, state, sender) {
  function reject() {
    routes.record(receipt, 'rejected', 'ready');
    throw Error('Check workspace access and the selected agent.');
  }
  let machine;
  try {
    machine = destinationMachine(hub, command.thread, true);
  } catch {
    return reject();
  }
  if (!hub || !machine.online) {
    throw Error('Workspace is offline.');
  }
  const { effort, fast, model, text } = command;
  const app = command.appRevision
    ? routes.sourceApp(command.thread, command.appRevision)
    : undefined;
  const project = machine.projects.find((p) => command.thread === 'new:' + p.id);
  const creating = command.thread.startsWith('new:');
  const bound = routes.created(receipt);
  const selected = machine.models.find((m) => m.id === model);
  if (
    (command.files?.length && !sender) ||
    (command.appRevision && !app) ||
    (creating && !project) ||
    (model &&
      machine.models.length &&
      (!selected || (fast && !selected.fast) || (effort && !selected.efforts.includes(effort))))
  ) {
    return reject();
  }
  let threadId = bound ? String(bound) : command.thread;
  if (!creating && !machine.threads.some((t) => t.id === threadId && !t.parentId)) {
    throw Error('Waiting for workspace.');
  }
  if (
    model &&
    (!creating || bound) &&
    model.startsWith('claude:') !== threadId.startsWith('claude:')
  ) {
    return reject();
  }
  const clientUserMessageId = 'gleam-' + receipt;
  if (state !== 'ready') {
    if (creating && !bound) {
      return;
    }
    // A queued turn can start between reads. Check the queue first and search
    // prior pages for an acknowledgement before treating a send as uncertain.
    const claude = threadId.startsWith('claude:');
    const queue = claude ? undefined : await hub.call('queue', { threadId });
    const page = await hub.call('read', { threadId });
    let observed = observeDelivery(state, clientUserMessageId, page.items, queue ?? undefined);
    let cursor = page.cursor;
    const seen = new Set();
    while (
      !claude &&
      cursor &&
      observed !== 'started' &&
      !queue?.some((m) => m.clientId === clientUserMessageId)
    ) {
      if (seen.has(cursor)) {
        throw Error('Repeated history cursor.');
      }
      seen.add(cursor);
      const history = await hub.call('history', { cursor, threadId });
      observed = observeDelivery(state, clientUserMessageId, history.items);
      cursor = history.cursor;
    }
    if (observed === 'started' || observed === 'queued') {
      routes.record(receipt, observed);
      return observed;
    }
    return;
  }
  if (project && !bound) {
    const created = await hub.call('create', {
      cwd: project.folders[0],
      folders: project.folders,
      model,
      projectId: project.id,
    });
    threadId = created.id;
    if (machineId(threadId) !== machine.id) {
      throw Error('Wrong workspace');
    }
    routes.bind(receipt, threadId);
  }
  const source = machine.threads.find((t) => t.id === threadId);
  if (source?.active && threadId.startsWith('claude:')) {
    return;
  }
  const uploads = [];
  if (command.files?.length && sender) {
    const { paths } = await resolveUploads(sender.home, sender.key, command.files);
    for (const path of paths) {
      uploads.push(await hub.upload(threadId, path));
    }
  }
  const params = {
    ...(app ? { app: { id: app, revision: command.appRevision } } : null),
    ...(uploads.length ? { uploads } : null),
    clientUserMessageId,
    cwd: source?.cwd ?? project?.folders[0],
    device: /** @type {const} */ ('iphone'),
    effort,
    fast,
    model,
    text,
    threadId,
  };
  if (app && command.appRevision) {
    routes.registerInput(threadId, clientUserMessageId, app, command.appRevision);
  }
  if (!routes.record(receipt, 'sending', 'ready')) {
    return;
  }
  try {
    if (source?.active) {
      if (await hub.call('enqueue', { ...params, inherit: !model })) {
        routes.record(receipt, 'queued');
        return 'queued';
      }
      routes.record(receipt, 'ready', 'sending');
      return;
    }
    await hub.call('send', params);
  } catch (error) {
    if (Error.isError(error) && error.cause === 'rpc-rejected') {
      routes.record(
        receipt,
        'code' in error && error.code === -32_602 ? 'rejected' : 'ready',
        'sending',
      );
    }
    throw error;
  }
  routes.record(receipt, 'started');
  if (model && fast !== undefined) {
    routes.speed(threadId, model, fast);
  }
  return 'started';
}
