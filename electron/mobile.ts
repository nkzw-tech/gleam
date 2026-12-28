import { execFile } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { CodexEvent, Request, CodexAPI } from '../codex/types.ts';
import type { MobileProject } from './bridge.ts';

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

type Response = CodexAPI['respond']['params'];

// An approval belongs to the app-server connection that received it. Offer
// only outstanding requests, over a socket inside the paired user's private
// directory. Never accept method names, paths, or permission profiles here.
export function desktopCompanion(
  answer: (response: Response) => Promise<void>,
  refreshBlocker: (threadId: string) => void,
) {
  let projects: Array<MobileProject> = [];
  const requests = new Map<string, Request>();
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
      const { answer: response, blockerChanged, directory, threadId } = JSON.parse(body);
      // Read from our local cache. The relay never supplies display text here.
      if (blockerChanged === true && typeof threadId === 'string') {
        refreshBlocker(threadId);
        res.end('{}');
        return;
      }
      if (directory === true) {
        const waiting = requests
          .values()
          .filter((r) => !r.questions.some((q) => q.secret))
          .map((r) => r.threadId)
          .toArray();
        res.end(JSON.stringify({ projects, waiting }));
        return;
      }
      const current = [...requests.values()].filter(
        (r) => r.threadId === threadId && !r.questions.some((q) => q.secret),
      );
      if (!response) {
        res.end(JSON.stringify({ requests: current }));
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
        server.close();
      }
    },
    projects(next?: Array<MobileProject>) {
      if (!server.listening) {
        return false;
      }
      if (next) {
        let bytes = 0;
        projects = next.map(({ artwork, id, name, template, tint }) => {
          bytes += artwork?.length ?? 0;
          return { artwork: bytes < 320_000 ? artwork : undefined, id, name, template, tint };
        });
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
    update(event: CodexEvent) {
      if (event.type === 'request') {
        requests.set(event.request.id, event.request);
      }
      if (event.type === 'resolved') {
        requests.delete(event.id);
      }
      if (event.type === 'disconnected') {
        requests.clear();
      }
    },
  };
}

// Use the installed relay's CLI and profile rather than an arbitrary binary on PATH.
export async function mobileDevices(action: string, value?: string, mode?: string) {
  if (
    !available() ||
    !['list', 'start', 'poll', 'approve', 'cancel', 'remove', 'permissions'].includes(action)
  ) {
    throw Error('Install the Gleam relay first.');
  }
  if (value !== undefined && !/^[a-f0-9]{8}([a-f0-9]{56})?$/.test(value)) {
    throw Error('Invalid device.');
  }
  if (mode !== undefined && !['read', 'control'].includes(mode)) {
    throw Error('Invalid permissions.');
  }
  const run = promisify(execFile);
  const { EnvironmentVariables: env, ProgramArguments: args } = JSON.parse(
    (await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', agent])).stdout,
  );
  if (!env.GLEAM_CLI_HOME || !args[1].endsWith('/mobile/cli.mjs') || args[2] !== 'relay') {
    throw Error('Update the Gleam relay to pair devices.');
  }
  const command = action === 'list' ? ['devices'] : ['pair', '--pairing', action];
  if (value) {
    command.push('--id', value);
  }
  if (mode) {
    command.push('--mode', mode);
  }
  try {
    const { stdout } = await run(args[0], [args[1], ...command], {
      env: { ...process.env, ...env },
      timeout: 15_000,
    });
    return JSON.parse(stdout);
  } catch (error) {
    throw Error(
      (error as { stderr?: string }).stderr?.trim().split('\n').at(-1) ||
        'Check the Gleam relay and try again.',
      { cause: error },
    );
  }
}
