import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { localId, machineId } from '../agent/machines.ts';
import type { AgentEvent, Request, AgentAPI, Usage } from '../agent/protocol.ts';
import type { RemoteSnapshot } from '../agent/remoteArtifacts.ts';
import type { MobileDrop, MobileProject, MobileThread, MobileWorkspace } from './bridge.ts';

const home = join(homedir(), '.gleam-mobile');
const label = 'tech.nakazawa.gleam.relay';
const agent = join(homedir(), 'Library/LaunchAgents', label + '.plist');
const domain = 'gui/' + process.getuid?.();
const launch = (...args: Array<string>) =>
  promisify(execFile)('/bin/launchctl', args, { timeout: 5000 });
const eligible = () =>
  process.platform === 'darwin' &&
  !process.env.GLEAM_DATA &&
  !process.env.GLEAM_TEST &&
  !process.env.GLEAM_CODEX_BIN &&
  (!process.env.CODEX_HOME || process.env.CODEX_HOME === join(homedir(), '.codex')) &&
  existsSync(home) &&
  (statSync(home).mode & 0o077) === 0;
const available = () =>
  eligible() &&
  existsSync(agent) &&
  (existsSync(join(home, 'phone.key')) || existsSync(join(home, 'cli/platform.local.json'))) &&
  (statSync(home).mode & 0o077) === 0;

export const draftsEnabled = available;
export async function mobileRelay(enabled?: boolean) {
  if (!available()) {
    return { enabled: false, installed: false };
  }
  const target = domain + '/' + label;
  const running = await launch('print', target).then(
    () => true,
    () => false,
  );
  if (typeof enabled === 'boolean' && enabled !== running) {
    if (enabled) {
      await launch('enable', target);
      await launch('bootstrap', domain, agent);
    } else {
      await launch('disable', target);
      try {
        await launch('bootout', target);
      } catch (error) {
        await launch('enable', target);
        throw error;
      }
    }
  }
  return { enabled: enabled ?? running, installed: true };
}

type Response = AgentAPI['respond']['params'];

// An approval belongs to the app-server connection that received it. Offer
// only outstanding requests, over a socket inside the paired user's private
// directory. Never accept method names, paths, or permission profiles here.
export function desktopCompanion(
  answer: (response: Response) => Promise<void>,
  refreshBlocker: (threadId: string) => void,
  refreshReviews: (threadId: string) => void,
  enabledAgents: () => { claude: boolean; codex: boolean },
  applyDrop: (drop: MobileDrop) => Promise<boolean>,
) {
  let projects: Array<MobileProject> = [];
  let threads: Array<MobileThread> = [];
  let workspace: MobileWorkspace | undefined;
  const requests = new Map<string, Request>();
  const insights = new Map<string, import('../agent/protocol.ts').Insight>();
  const events = new Map<string, Array<import('../agent/protocol.ts').Item>>();
  let limits: Usage | undefined;
  let claudeLimits: Usage | undefined;
  // Wake the paired relay for desktop-only changes, including local mockups.
  // The notification carries no message content.
  let revision = 0;
  const watchers = new Set<() => void>();
  function changed() {
    revision++;
    for (const wake of watchers) {
      wake();
    }
  }
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST') {
        throw Error();
      }
      let body = '';
      for await (const part of req) {
        body += part;
        if (body.length > 131_072) {
          throw Error();
        }
      }
      const {
        answer: response,
        blockerChanged,
        directory,
        drop,
        reviewsChanged,
        threadId,
        watch,
      } = JSON.parse(body);
      if (drop) {
        const visible = (id: string) => projects.some((p) => p.id === id && !p.removed);
        const valid =
          drop.type === 'project'
            ? visible(drop.id) && (drop.before === undefined || visible(drop.before))
            : drop.type === 'thread' &&
              threads.some((t) => t.id === drop.id) &&
              (drop.project === 'gleam:chats' || visible(drop.project));
        res.end(JSON.stringify({ ok: valid && (await applyDrop(drop)) }));
        return;
      }
      if (typeof watch === 'number') {
        if (watchers.size >= 8) {
          res.end('{}');
          return;
        }
        if (watch === revision) {
          await new Promise<void>((resolve) => {
            const wake = () => {
              clearTimeout(timer);
              watchers.delete(wake);
              resolve();
            };
            const timer = setTimeout(wake, 25_000);
            res.once('close', wake);
            watchers.add(wake);
          });
        }
        res.end(JSON.stringify({ revision }));
        return;
      }
      // Read from our local cache. The relay never supplies display text here.
      if (reviewsChanged === true && typeof threadId === 'string') {
        refreshReviews(threadId);
        res.end('{}');
        return;
      }
      if (blockerChanged === true && typeof threadId === 'string') {
        refreshBlocker(threadId);
        res.end('{}');
        return;
      }
      if (directory === true) {
        const waiting = requests
          .values()
          .filter((r) => !r.questions.some((q) => q.secret))
          .map((r) => r.rootThreadId ?? r.threadId)
          .toArray();
        const enabled = enabledAgents();
        const usage = {
          claude: enabled.claude ? claudeLimits : undefined,
          codex: enabled.codex ? limits : undefined,
        };
        res.end(
          JSON.stringify({ enabled, projects, revision, threads, usage, waiting, workspace }),
        );
        return;
      }
      const current = [...requests.values()].filter(
        (r) => (r.rootThreadId ?? r.threadId) === threadId && !r.questions.some((q) => q.secret),
      );
      if (!response) {
        res.end(
          JSON.stringify({
            extras: events.get(threadId),
            insight: insights.get(threadId),
            limits,
            requests: current,
          }),
        );
        return;
      }
      const request = current.find((r) => r.id === response.id);
      if (!request) {
        throw Error();
      }
      if (request.kind === 'approval') {
        if (typeof response.approve !== 'boolean') {
          throw Error();
        }
        await answer({ approve: response.approve, id: request.id });
      } else if (response.dismiss === true) {
        await answer({ dismiss: true, id: request.id });
      } else {
        const entries = request.questions.map((q) => {
          const value = response.answers?.[q.id];
          if (typeof value !== 'string' || !value.trim()) {
            throw Error();
          }
          return [q.id, value];
        });
        await answer({ answers: Object.fromEntries(entries), id: request.id });
      }
      res.end('{"ok":true}');
    } catch {
      res.writeHead(409).end('{}');
    }
  });
  return {
    close() {
      if (server.listening) {
        changed();
        server.close();
      }
    },
    projects(next?: Array<MobileProject>) {
      if (!server.listening) {
        return false;
      }
      if (next) {
        let bytes = 0;
        projects = next.map(({ artwork, id, local, name, removed, template, tint }) => {
          bytes += artwork?.length ?? 0;
          return {
            artwork: bytes < 320_000 ? artwork : undefined,
            id,
            local,
            name,
            removed,
            template,
            tint,
          };
        });
        changed();
      }
      return true;
    },
    start() {
      if (!available() && !(eligible() && existsSync(join(home, 'void')))) {
        return;
      }
      server.on('error', () => {
        process.stderr.write('Mobile approval bridge unavailable.\n');
      });
      server.listen(join(home, 'desktop-' + process.pid + '.sock'));
    },
    threads(next: Array<MobileThread>, device?: MobileWorkspace) {
      if (server.listening) {
        threads = next;
        workspace = device;
        changed();
      }
    },
    update(event: AgentEvent) {
      if (event.type === 'threadChange' && event.change !== 'restore') {
        insights.delete(event.threadId);
        events.delete(event.threadId);
      }
      if (event.type === 'insight') {
        insights.set(event.threadId, event.insight);
      }
      if (event.type === 'usage') {
        if (event.provider === 'claude') {
          claudeLimits = event.usage;
        } else {
          limits = event.usage;
        }
        changed();
      }
      if (event.type === 'item' && event.item.id.startsWith('gleam:')) {
        const previous = events.get(event.threadId) ?? [];
        events.set(event.threadId, [
          ...previous.filter((i) => i.id !== event.item.id).slice(-39),
          event.item,
        ]);
      }
      if (event.type === 'disconnected' && event.provider === 'claude') {
        claudeLimits = undefined;
      } else if (event.type === 'disconnected') {
        insights.clear();
        events.clear();
        limits = undefined;
      }
      if (event.type === 'request') {
        requests.set(event.request.id, event.request);
        changed();
      }
      if (event.type === 'resolved') {
        requests.delete(event.id);
        changed();
      }
      if (event.type === 'disconnected') {
        for (const [id, request] of requests) {
          if (request.threadId.startsWith('claude:') === (event.provider === 'claude')) {
            requests.delete(id);
          }
        }
        changed();
      }
    },
  };
}

// Use the installed relay's CLI and profile rather than an arbitrary binary on PATH.
export async function mobileDevices(action: string, value?: string, mode?: string, name?: string) {
  if (
    !available() ||
    !['list', 'start', 'poll', 'approve', 'cancel', 'remove', 'permissions', 'rename'].includes(
      action,
    )
  ) {
    throw Error('Install the Gleam relay first.');
  }
  if (value !== undefined && !/^[a-f0-9]{8}([a-f0-9]{56})?$/.test(value)) {
    throw Error('Invalid device.');
  }
  if (mode !== undefined && !['read', 'control'].includes(mode)) {
    throw Error('Invalid permissions.');
  }
  if (action === 'rename') {
    if (
      value?.length !== 64 ||
      typeof name !== 'string' ||
      !name.trim() ||
      name.length > 80 ||
      name.includes('\0')
    ) {
      throw Error('Choose a device and a name of up to 80 characters.');
    }
    return runMobileCommand(['devices', value, '--name=' + name]);
  }
  const command = action === 'list' ? ['devices'] : ['pair', '--pairing', action];
  if (value) {
    command.push('--id', value);
  }
  if (mode) {
    command.push('--mode', mode);
  }
  return runMobileCommand(command);
}

export async function addApp(
  source: { path: string; version: string } | RemoteSnapshot,
  thread: string,
) {
  const workspace = machineId(thread);
  const remote = 'html' in source;
  if (
    !available() ||
    !!workspace !== remote ||
    !/^(?:claude:)?[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(
      workspace ? localId(workspace, thread) : thread,
    )
  ) {
    throw Error('Open a conversation with a paired relay to add this app.');
  }
  const args = ['publish', '--from-chat', '--thread', thread, '--version', source.version];
  if (remote) {
    await runMobileCommand([...args, '--snapshot'], source);
  } else {
    await runMobileCommand([...args, '--', source.path]);
  }
}

async function runMobileCommand(command: Array<string>, snapshot?: RemoteSnapshot) {
  const run = promisify(execFile);
  const { EnvironmentVariables: env, ProgramArguments: args } = JSON.parse(
    (await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', agent])).stdout,
  );
  if (!env.GLEAM_CLI_HOME || !args[1].endsWith('/mobile/cli.mjs') || args[2] !== 'relay') {
    throw Error('Update the Gleam relay to pair devices.');
  }
  try {
    const commandResult = run(args[0], [args[1], ...command], {
      env: { ...process.env, ...env },
      timeout: 15_000,
    });
    if (snapshot) {
      // Let execFile surface the CLI error if an older relay exits before reading stdin.
      commandResult.child.stdin?.on('error', () => {}).end(JSON.stringify(snapshot));
    }
    return JSON.parse((await commandResult).stdout);
  } catch (error) {
    throw Error(
      (error as { stderr?: string }).stderr?.trim().split('\n').at(-1) ||
        'Check the Gleam relay and try again.',
      { cause: error },
    );
  }
}
