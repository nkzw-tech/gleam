import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import manifest from '../package.json' with { type: 'json' };
import { compatibility } from './reliability.ts';
import { runner } from './runner.ts';

export type ID = string | number;
type Pending = {
  reject: (error: Error) => void;
  resolve: (result: unknown) => void;
  timer: NodeJS.Timeout;
};
type Message = { id?: ID; method: string; params: unknown };
type Options = {
  binary?: string;
  onClose: (error: Error) => void;
  onMessage: (message: Message) => void;
  skillRoots?: Array<string>;
};

// Desktop broadcasts thread status to clients of its daemon. A private stdio
// server sees saved history but has a separate set of running threads.
export function controlSocket() {
  if (process.platform === 'win32') {
    return;
  }
  const path = join(
    process.env.CODEX_HOME || join(homedir(), '.codex'),
    'app-server-control',
    'app-server-control.sock',
  );
  const stat = statSync(path, { throwIfNoEntry: false });
  // Codex symlinks long control paths to a short Unix socket on macOS.
  return stat?.isSocket() && stat.uid === process.getuid?.() ? realpathSync(path) : undefined;
}

// Never replay requests across a disconnect: a write may already have started a turn.
export class AppServer {
  private child: ChildProcessWithoutNullStreams | null = null;
  private socket?: WebSocket;
  private pending = new Map<number, Pending>();
  private sequence = 0;
  warning?: string;
  private readonly options: Options;
  constructor(options: Options) {
    this.options = options;
  }

  get shared() {
    return !!this.socket;
  }

  private fail = (error: Error) => {
    if (this.child || this.socket) {
      this.close(error);
      this.options.onClose(error);
    }
  };

  private receive = (line: string) => {
    if ((!this.child && !this.socket) || !line.trim()) {
      return;
    }
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      this.fail(new Error('Invalid JSON from Codex'));
      return;
    }
    if (typeof message?.method === 'string') {
      // readline and ws can deliver several frames in a single callback. Let
      // the preceding RPC's await continuation run first so a turn/start
      // response registers its tool scope before the first item/tool/call.
      queueMicrotask(() => {
        if (this.child || this.socket) {
          this.options.onMessage(message);
        }
      });
      return;
    }
    const request = this.pending.get(message?.id);
    if (!request) {
      return;
    }
    clearTimeout(request.timer);
    this.pending.delete(message.id);
    if (message.error) {
      request.reject(
        Object.assign(
          new Error(message.error.message ?? 'Codex request failed', { cause: 'rpc-rejected' }),
          { code: message.error.code },
        ),
      );
    } else {
      request.resolve(message.result);
    }
  };

  private startPrivate(binary: string) {
    // Finder-launched macOS apps don't inherit Homebrew's shell PATH.
    const PATH = [
      process.env.PATH,
      '/opt/homebrew/bin',
      '/usr/local/bin',
      homedir() + '/.local/bin',
    ]
      .filter(Boolean)
      .join(delimiter);
    const child = spawn(binary, ['app-server', '--stdio'], {
      cwd: homedir(),
      env: { ...process.env, PATH },
      windowsHide: true,
    });
    this.child = child;
    child.once('error', (error) =>
      this.fail(new Error('Cannot start the Codex CLI. ' + error.message)),
    );
    child.stdin.on('error', this.fail);
    child.stdout.on('error', this.fail);
    child.stderr.resume();
    child.once('close', (code) =>
      this.fail(new Error('Codex disconnected' + (code == null ? '' : ' (exit ' + code + ')'))),
    );
    const lines = createInterface({ crlfDelay: Infinity, input: child.stdout });
    lines.on('line', this.receive);
  }

  async start() {
    const { binary = process.env.GLEAM_CODEX_BIN, skillRoots } = this.options;
    const path = !runner && !binary && controlSocket();
    if (runner || path) {
      const socket = runner
        ? new WebSocket(runner.url, {
            handshakeTimeout: 90_000,
            headers: { authorization: 'Bearer ' + runner.token },
            perMessageDeflate: false,
          })
        : new WebSocket('ws+unix://' + path + ':/', { handshakeTimeout: 3000 });
      this.socket = socket;
      try {
        await once(socket, 'open');
      } catch (error) {
        // A stopped daemon can leave a stale socket. Only fall back before initialize.
        if (
          runner ||
          !this.socket ||
          !['ECONNREFUSED', 'ENOENT'].includes((error as NodeJS.ErrnoException).code ?? '')
        ) {
          throw error;
        }
        this.socket = undefined;
      }
      if (this.socket) {
        socket.on('message', (data) => this.receive(data.toString()));
        socket.on('error', this.fail);
        socket.on('close', () => this.fail(new Error('Codex disconnected')));
      }
    }
    if (!this.socket) {
      if (runner) {
        throw Error('Cloud runner disconnected');
      }
      this.startPrivate(binary ?? 'codex');
    }
    try {
      const info = await this.request<{ userAgent?: string }>('initialize', {
        capabilities: {
          experimentalApi: true,
          optOutNotificationMethods: [
            'item/reasoning/textDelta',
            'item/commandExecution/outputDelta',
            'item/fileChange/outputDelta',
          ],
          requestAttestation: false,
          requiredHumanApproval: true,
        },
        clientInfo: { name: 'gleam', title: 'Gleam', version: manifest.version },
      });
      this.warning = compatibility(info?.userAgent);
      this.write({ method: 'initialized' });
      // Extra roots apply to every client connected to the server.
      if (!this.shared && skillRoots?.length) {
        await this.request('skills/extraRoots/set', { extraRoots: skillRoots });
      }
    } catch (error) {
      this.close();
      throw error;
    }
  }
  private write(message: unknown) {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify(message));
      return;
    }
    if (!this.child?.stdin.writable) {
      throw new Error('Codex is disconnected');
    }
    this.child.stdin.write(JSON.stringify(message) + '\n');
  }
  request<T = void>(method: string, params: unknown = {}): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const id = ++this.sequence;
      this.write({ id, method, params });
      const timer = setTimeout(
        () => {
          this.pending.delete(id);
          reject(
            new Error('Codex timed out during ' + method + '. Check the thread before retrying.'),
          );
        },
        method === 'initialize' ? 20_000 : 90_000,
      );
      this.pending.set(id, { reject, resolve: (result) => resolve(result as T), timer });
    });
  }
  answer(id: ID, result: unknown) {
    this.write({ id, result });
  }
  unsupported(id: ID, method: string) {
    this.write({ error: { code: -32_601, message: 'Unsupported request: ' + method }, id });
  }
  close(error = new Error('Codex disconnected')) {
    const socket = this.socket;
    this.socket = undefined;
    socket?.terminate();
    const child = this.child;
    this.child = null;
    if (child) {
      child.stdin.end();
      if (child.exitCode === null && !child.killed) {
        child.kill();
      }
    }
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
  }
}
