import { execFile } from 'node:child_process';
import { isAbsolute } from 'node:path';
import { promisify } from 'node:util';
import type { SDKSessionInfo, SessionMessage } from '@anthropic-ai/claude-agent-sdk';
import type { Thread } from '../agent/protocol.ts';
import type { Target } from '../codex/inspection.ts';
import { previewTitle } from '../codex/protocol.ts';
import { ClaudeEvents } from './events.ts';

const run = promisify(execFile);
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
function sessionId(threadId: string) {
  const id = threadId.slice('claude:'.length);
  if (!threadId.startsWith('claude:') || !uuid.test(id)) {
    throw Error('Invalid Claude Code session.');
  }
  return id;
}

function thread(info: SDKSessionInfo): Thread | undefined {
  if (!uuid.test(info.sessionId) || !info.cwd || !isAbsolute(info.cwd)) {
    return;
  }
  const title = info.customTitle?.trim() || previewTitle(info.summary || info.firstPrompt || '');
  return {
    active: false,
    cwd: info.cwd,
    id: 'claude:' + info.sessionId,
    items: [],
    title: title || 'New chat',
    updatedAt: info.lastModified,
  };
}

function content(row: SessionMessage) {
  return row.message && typeof row.message === 'object' && 'content' in row.message
    ? row.message.content
    : undefined;
}

// Claude represents tool output as user messages. An agent can run several
// tools before replying, so only a real prompt starts a new Gleam turn.
function prompt(row: SessionMessage) {
  if (row.type !== 'user' || row.parent_tool_use_id) {
    return false;
  }
  const value = content(row);
  return !Array.isArray(value) || !value.some((part) => part?.type === 'tool_result');
}

// Claude records local slash commands and background completions as extra
// prompts. Their assistant turns are not responses to the person using Gleam.
function internalPrompt(row: SessionMessage) {
  const origin = 'origin' in row && row.origin;
  if (
    origin &&
    typeof origin === 'object' &&
    'kind' in origin &&
    origin.kind === 'task-notification'
  ) {
    return true;
  }
  const value = content(row);
  return (
    typeof value === 'string' &&
    (/^<command-name>\/[^<]+<\/command-name>\s*<command-message>/.test(value) ||
      /^<local-command-(stdout|stderr)>[\s\S]*<\/local-command-\1>$/.test(value))
  );
}

function endOfTurn(messages: Array<SessionMessage>, turnId: string) {
  const index = messages.findIndex(
    (row) => row.uuid === turnId && prompt(row) && !internalPrompt(row),
  );
  if (index < 0) {
    throw Error('That turn is no longer in this Claude Code session.');
  }
  let last = index;
  while (last + 1 < messages.length && !prompt(messages[last + 1])) {
    last++;
  }
  return messages[last].uuid;
}

function replay(chat: Thread, messages: Array<SessionMessage>, events: ClaudeEvents) {
  let started = false;
  let internal = false;
  for (const row of messages) {
    if (prompt(row)) {
      internal = internalPrompt(row);
      if (started) {
        // Transcripts contain tool calls and replies, but no result frames.
        events.receive({ subtype: 'success', type: 'result' });
      }
      started = !internal;
    }
    if (internal) {
      continue;
    }
    if (
      row.type === 'assistant' &&
      row.message &&
      typeof row.message === 'object' &&
      'model' in row.message
    ) {
      const model =
        typeof row.message.model === 'string' &&
        /\b(fable|sonnet|opus|haiku)\b/i.exec(row.message.model);
      if (model) {
        chat.model = 'claude:' + model[1].toLowerCase();
      }
    }
    events.receive(row);
  }
  chat.items = events.snapshot();
  return chat;
}

export class ClaudeHistory {
  private readonly binary: string;
  private readonly env: NodeJS.ProcessEnv;
  private lastRead?: { chat: Thread; size: number };

  constructor(binary: string, env: NodeJS.ProcessEnv = process.env) {
    this.binary = binary;
    this.env = env;
  }

  private sdk() {
    // The SDK's filesystem API uses the current process profile. A CLI with
    // another home must never fall back to this user's history.
    if (
      this.env.CLAUDE_CONFIG_DIR !== process.env.CLAUDE_CONFIG_DIR ||
      this.env.HOME !== process.env.HOME
    ) {
      throw Error('Claude Code and Gleam must use the same profile.');
    }
    return import('@anthropic-ai/claude-agent-sdk');
  }

  async list(archived: boolean, ids?: Iterable<string>) {
    const sdk = await this.sdk();
    const result: Array<Thread> = [];
    const add = (info?: SDKSessionInfo) => {
      if (info && !!info.archived === archived) {
        const value = thread(info);
        if (value) {
          result.push(value);
        }
      }
    };
    if (ids) {
      // Until history import is enabled only touch Gleam's own sessions.
      const known = Array.from(new Set(ids), sessionId);
      for (let i = 0; i < known.length; i += 8) {
        const page = await Promise.all(known.slice(i, i + 8).map((id) => sdk.getSessionInfo(id)));
        page.forEach(add);
      }
    } else {
      (await sdk.listSessions({ includeProgrammatic: true })).forEach(add);
    }
    return result.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async inspect(target: Target) {
    const events = new ClaudeEvents(target.threadId, target);
    await this.read(target.threadId, events);
    return events.inspect(target);
  }

  async read(threadId: string, events?: ClaudeEvents) {
    const id = sessionId(threadId);
    const sdk = await this.sdk();
    const info = await sdk.getSessionInfo(id);
    const chat = info && thread(info);
    if (!chat) {
      throw Error('This Claude Code session is unavailable.');
    }
    // Reuse only one local transcript during pagination. Inspectors must
    // always replay the original events to resolve the requested output.
    const size = info?.fileSize;
    const previous = this.lastRead;
    if (
      !events &&
      previous?.chat.id === threadId &&
      previous.size === size &&
      previous.chat.updatedAt === chat.updatedAt &&
      previous.chat.cwd === chat.cwd
    ) {
      return { ...chat, items: previous.chat.items, model: previous.chat.model };
    }
    const messages = await sdk.getSessionMessages(id, { dir: chat.cwd });
    const result = replay(chat, messages, events ?? new ClaudeEvents(threadId));
    if (!events) {
      this.lastRead =
        size !== undefined && size <= 32 * 1024 * 1024 ? { chat: result, size } : undefined;
    }
    return result;
  }

  async branch(threadId: string, lastTurnId?: string) {
    const id = sessionId(threadId);
    const sdk = await this.sdk();
    const upToMessageId =
      lastTurnId !== undefined
        ? endOfTurn(await sdk.getSessionMessages(id), lastTurnId)
        : undefined;
    const fork = await sdk.forkSession(id, { upToMessageId });
    return this.read('claude:' + fork.sessionId);
  }

  async rename(threadId: string, title: string) {
    if (!title.trim()) {
      throw Error('Enter a title for this chat.');
    }
    await (await this.sdk()).renameSession(sessionId(threadId), title.trim());
  }
  async archive(threadId: string) {
    await (await this.sdk()).archiveSession(sessionId(threadId));
  }
  async restore(threadId: string) {
    await (await this.sdk()).unarchiveSession(sessionId(threadId));
  }
  async delete(threadId: string) {
    await (await this.sdk()).deleteSession(sessionId(threadId));
  }

  async isRunning(threadId: string) {
    const id = sessionId(threadId);
    try {
      const { stdout } = await run(this.binary, ['agents', '--json', '--all'], {
        env: this.env,
        maxBuffer: 8 * 1024 * 1024,
        timeout: 5000,
      });
      const rows: unknown = JSON.parse(stdout);
      if (!Array.isArray(rows)) {
        throw Error();
      }
      // A background job may remain alive and attached after reporting done.
      return rows.some(
        (row) =>
          row.sessionId === id &&
          (row.pid ||
            row.status ||
            row.kind === 'interactive' ||
            row.state === 'working' ||
            row.state === 'blocked'),
      );
    } catch {
      // A failed discovery request cannot establish exclusive write access.
      throw Error(
        'Could not check for another Claude Code session. Update Claude Code and try again.',
      );
    }
  }
}
