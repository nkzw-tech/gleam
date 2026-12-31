import { createConnection } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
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
