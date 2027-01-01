import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createConnection } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
import WebSocket, { createWebSocketStream } from 'ws';

/** @param {string} data */
export const claudeSocket = (data) => join(data, 'Claude', 'v1.sock');

// One connection per client. Never replay a write across reconnects.
/** @param {string} data @param {(event:import('../agent/protocol.ts').AgentEvent)=>void} emit @param {()=>void} disconnected @param {{url:string,token:string}} [remote] */
export function connectClaude(data, emit, disconnected, remote) {
  const ws = remote
    ? new WebSocket(new URL('/claude', remote.url), {
        handshakeTimeout: 70_000,
        headers: { authorization: 'Bearer ' + remote.token },
        perMessageDeflate: false,
      })
    : undefined;
  const socket = ws ? createWebSocketStream(ws) : createConnection(claudeSocket(data));
  const pending = new Map();
  let seq = 0;
  const ready = new Promise((resolve, reject) => {
    if (ws) {
      ws.once('open', () => resolve(true));
    } else {
      socket.once('connect', () => resolve(true));
    }
    socket.on('error', reject);
    socket.once('close', () => reject(Error('Claude Code disconnected.')));
  });
  const input = createInterface({ input: socket });
  input.on('error', () => socket.destroy());
  input.on('line', (line) => {
    try {
      const { error, event, id, result } = JSON.parse(line);
      if (event) {
        emit(event);
        return;
      }
      const job = pending.get(id);
      if (job) {
        pending.delete(id);
        clearTimeout(job.timer);
        if (error) {
          job.reject(Error(error));
        } else {
          job.resolve(result);
        }
      }
    } catch {
      socket.destroy();
    }
  });
  socket.once('close', () => {
    for (const job of pending.values()) {
      clearTimeout(job.timer);
      job.reject(Error('Claude Code disconnected. Check the conversation before retrying.'));
    }
    pending.clear();
    disconnected();
  });
  return {
    close: () => socket.destroy(),
    ready,
    /** @param {string} method @param {object} params */
    async call(method, params) {
      await ready;
      if (!socket.writable) {
        throw Error('Claude Code is disconnected.');
      }
      const id = ++seq;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(Error('Claude Code did not respond. Check the conversation before retrying.'));
        }, 30_000);
        pending.set(id, { reject, resolve, timer });
        socket.write(JSON.stringify({ id, method, params }) + '\n');
      });
    },
  };
}

// The packaged CLI includes the same isolated, single-writer Claude host as
// the SSH worker. It exits on its own when no sessions or clients remain.
/** @param {string} data @param {AbortSignal} signal */
export async function startMachineClaude(data, signal) {
  const script = existsSync(join(import.meta.dirname, 'claude.mjs'))
    ? join(import.meta.dirname, 'claude.mjs')
    : join(import.meta.dirname, '..', 'dist', 'claude.mjs');
  const binary = (process.env.PATH ?? '')
    .split(delimiter)
    .filter(isAbsolute)
    .map((dir) => join(dir, 'claude'))
    .find((path) => existsSync(path));
  if (!binary || !existsSync(script) || signal.aborted) {
    return;
  }
  const child = spawn(process.execPath, [script, data, binary], {
    cwd: homedir(),
    detached: true,
    stdio: 'ignore',
  });
  child.on('error', () => {});
  child.unref();
  for (let i = 0; i < 60 && child.exitCode == null && !existsSync(claudeSocket(data)); i++) {
    await wait(50, undefined, { signal });
  }
}
