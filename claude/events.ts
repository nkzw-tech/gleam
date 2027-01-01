import { randomUUID } from 'node:crypto';
import type { Agent, AgentEvent, Item } from '../agent/protocol.ts';
import { effect, toolItem } from '../agent/tools.ts';
import { excerpt, failure } from '../codex/activity.ts';
import type { Target } from '../codex/inspection.ts';
import { toItem } from '../codex/protocol.ts';

// A narrow view over untrusted JSON. Validate each consumed field at use.
type RecordValue = {
  command?: unknown;
  content?: unknown;
  delta?: unknown;
  event?: unknown;
  file_path?: unknown;
  id?: unknown;
  index?: unknown;
  input?: unknown;
  is_backgrounded?: unknown;
  is_error?: unknown;
  isMeta?: unknown;
  isSynthetic?: unknown;
  message?: unknown;
  name?: unknown;
  notebook_path?: unknown;
  parent_tool_use_id?: unknown;
  patch?: unknown;
  result?: unknown;
  run_id?: unknown;
  status?: unknown;
  subagent_type?: unknown;
  subtype?: unknown;
  task_id?: unknown;
  task_type?: unknown;
  text?: unknown;
  tool_use_id?: unknown;
  type?: unknown;
  uuid?: unknown;
};
const record = (value: unknown): RecordValue => (value && typeof value === 'object' ? value : {});
const string = (value: unknown) => (typeof value === 'string' ? value : '');
// Keep the visible prompt separate from untrusted references on disk too.
export function visibleText(content: unknown) {
  if (!Array.isArray(content)) {
    return string(content);
  }
  const texts = content
    .map(record)
    .filter((b) => b.type === 'text')
    .map((b) => string(b.text));
  return texts.join('\n');
}

const finished = new Map([
  ['completed', 'completed'],
  ['stopped', 'interrupted'],
  ['failed', 'failed'],
]);

// One instance per local session. Only project visible fields across the
// renderer boundary. Control requests belong to the driver, not this reader.
export class ClaudeEvents {
  private readonly threadId: string;
  private readonly history = new Map<string, Map<string, Item>>();
  private readonly agents = new Map<string, Agent>();
  private readonly tasks = new Map<string, { background: boolean; run: string; tool: string }>();
  private readonly seen = new Set<string>();
  private turnId = '';
  private message = '';
  private index: number | undefined;
  private partial?: string;
  private blocked?: string;
  private finalText = false;

  // Never put command output on an event or a thread snapshot. Live workers
  // keep a bounded window. A transcript replay captures only the requested row.
  private readonly capture?: 'live' | Target;
  // Store independent bytes. V8 substrings can keep an entire command's
  // output alive behind a short preview. At most 64 × 8,001 UTF-16 units.
  private readonly outputs = new Map<Item, Buffer>();

  constructor(sessionId: string, capture?: 'live' | Target) {
    this.capture = capture;
    this.threadId = sessionId;
  }

  inspect({ itemId, threadId, turnId }: Target) {
    const item = this.history.get(threadId)?.get(itemId);
    if (item?.turnId === turnId && this.outputs.has(item)) {
      return { output: this.outputs.get(item)?.toString('utf16le') };
    }
  }

  snapshot(threadId = this.threadId): Array<Item> {
    return Array.from(this.history.get(threadId)?.values() ?? []);
  }

  receive(value: unknown): Array<AgentEvent> {
    const frame = record(value);
    const type = frame.type;
    if (!['stream_event', 'assistant', 'result', 'system', 'user'].includes(string(type))) {
      return [];
    }
    const parent = string(frame.parent_tool_use_id);
    const threadId = parent ? this.agents.get(parent)?.id : this.threadId;
    if (!threadId || (parent && (type === 'stream_event' || type === 'result'))) {
      return [];
    }
    const uuid = string(frame.uuid);
    if (uuid && this.seen.has(uuid)) {
      return [];
    }
    if (uuid && type !== 'stream_event') {
      this.seen.add(uuid);
    }

    const events: Array<AgentEvent> = [];
    const rows = this.history.get(threadId) ?? new Map<string, Item>();
    this.history.set(threadId, rows);
    const emit = (item: Item | undefined) => {
      if (item) {
        rows.set(item.id, item);
        events.push({ item, threadId, type: 'item' });
      }
    };
    const agentState = (tool: string, status: string, name?: string) => {
      const previous = this.agents.get(tool);
      if (!previous && !name) {
        return;
      }
      const agent = { id: threadId + ':' + tool, name: name || previous?.name || 'Agent', status };
      this.agents.set(tool, agent);
      const turnId = rows.get(tool)?.turnId || this.turnId;
      emit({ agents: [agent], id: tool, text: agent.name, turnId, type: 'agent' });
      events.push({ agent, threadId, type: 'agent' });
    };

    if (type === 'system') {
      const task = string(frame.task_id);
      const run = string(frame.run_id);
      const previous = this.tasks.get(task);
      const tool = string(frame.tool_use_id) || previous?.tool || task;
      if (
        frame.subtype === 'task_started' &&
        task &&
        (this.agents.has(tool) ||
          frame.task_type === 'local_agent' ||
          frame.task_type === 'remote_agent')
      ) {
        this.tasks.set(task, { background: frame.is_backgrounded === true, run, tool });
        agentState(
          tool,
          'running',
          this.agents.get(tool)?.name || string(frame.subagent_type) || 'Agent',
        );
      } else if (
        previous &&
        (!run || !previous.run || run === previous.run) &&
        (frame.subtype === 'task_notification' || frame.subtype === 'task_updated')
      ) {
        const patch = record(frame.patch);
        if (patch.is_backgrounded === true) {
          previous.background = true;
        }
        const status = finished.get(string(frame.status ?? patch.status));
        if (status) {
          agentState(previous.tool, status);
        }
      }
      return events;
    }

    const wire = record(frame.event);
    if (type === 'stream_event' && wire.type === 'message_start') {
      this.message = string(record(wire.message).id) || randomUUID();
      this.index = undefined;
    }
    if (!parent && !this.turnId) {
      this.turnId = uuid || randomUUID();
      this.finalText = false;
      events.push({ threadId: this.threadId, turnId: this.turnId, type: 'started' });
    }
    const turnId = parent ? threadId : this.turnId;
    const assistant = (id: string, text: string) => {
      if (!parent) {
        this.finalText = true;
        this.partial = undefined;
      }
      emit(toItem({ id, text, type: 'agentMessage' }, turnId, this.agents));
    };
    if (type === 'stream_event') {
      if (wire.type === 'content_block_start') {
        this.index = Number(wire.index);
      }
      const delta = record(wire.delta);
      const text = string(delta.text);
      if (
        wire.type === 'content_block_delta' &&
        delta.type === 'text_delta' &&
        text &&
        this.message
      ) {
        this.index = Number(wire.index);
        const id = this.message + ':' + this.index;
        this.partial = id;
        rows.set(id, { id, text: (rows.get(id)?.text ?? '') + text, turnId, type: 'assistant' });
        events.push({ id, text, threadId, turnId, type: 'delta' });
      }
      if (wire.type === 'message_stop') {
        this.message = '';
        this.index = undefined;
      }
      return events;
    }
    if (type === 'result') {
      const failed = frame.is_error === true || frame.subtype !== 'success';
      const reason = failed ? undefined : this.blocked;
      this.blocked = undefined;
      if (reason) {
        events.push({ blockerID: turnId, reason, threadId, type: 'blocker' });
      }
      if (!failed && !this.finalText && string(frame.result)) {
        assistant(this.partial ?? turnId + ':result', string(frame.result));
      }
      events.push({
        ...(failed && { error: 'Claude Code did not finish the turn.' }),
        status: failed ? 'failed' : 'completed',
        threadId,
        turnId,
        type: 'completed',
      });
      this.message = '';
      this.index = undefined;
      this.turnId = '';
      this.partial = undefined;
      return events;
    }

    const message = record(frame.message);
    const blocks: Array<RecordValue> = Array.isArray(message.content)
      ? message.content.map(record)
      : [{ text: string(message.content), type: 'text' }];
    if (type === 'user') {
      for (const block of blocks) {
        if (block.type !== 'tool_result') {
          continue;
        }
        const id = string(block.tool_use_id);
        const item = rows.get(id);
        if (item?.type === 'agent') {
          if (
            block.is_error ||
            !this.tasks.values().some((task) => task.tool === id && task.background)
          ) {
            agentState(id, block.is_error ? 'failed' : 'completed');
          }
        } else if (item) {
          if (
            !parent &&
            !block.is_error &&
            item.type === 'activity' &&
            item.text.startsWith('mcp__gleam__')
          ) {
            const data = effect(item.text.slice('mcp__gleam__'.length), visibleText(block.content));
            if (data) {
              if (data.kind === 'blocked') {
                this.blocked = data.reason;
              }
              emit(toolItem(id, item.turnId, data));
              continue;
            }
          }
          const result = { ...item, status: block.is_error ? 'failed' : 'completed' };
          if (item.inspector === 'command') {
            const target = this.capture;
            const include =
              target === 'live' ||
              (target?.threadId === threadId &&
                target.turnId === item.turnId &&
                target.itemId === item.id);
            if (include || block.is_error) {
              const output = visibleText(block.content);
              if (block.is_error) {
                result.failure = failure({
                  aggregatedOutput: output,
                  id,
                  status: 'failed',
                  type: 'commandExecution',
                });
              }
              if (include && output) {
                if (this.outputs.size >= 64) {
                  this.outputs.delete(this.outputs.keys().next().value!);
                }
                this.outputs.set(result, Buffer.from(excerpt(output), 'utf16le'));
              }
            }
          }
          emit(result);
        }
      }
      if (!frame.isSynthetic && !frame.isMeta && !blocks.some((b) => b.type === 'tool_result')) {
        const text = visibleText(message.content);
        if (text) {
          emit({ id: uuid || randomUUID(), text, turnId, type: 'user' });
        }
      }
      return events;
    }

    // Claude emits one assistant frame per block before content_block_stop.
    // Reuse the streamed row so full text replaces any partial rendering.
    const messageId = string(message.id);
    const streaming = !parent && messageId === this.message && this.index !== undefined;
    const fallback = uuid || messageId || randomUUID();
    for (const [index, block] of blocks.entries()) {
      if (block.type === 'text' && string(block.text)) {
        assistant(
          streaming ? messageId + ':' + this.index : fallback + ':' + index,
          string(block.text),
        );
      }
      if (block.type !== 'tool_use') {
        continue;
      }
      const id = string(block.id);
      const name = string(block.name);
      if (!name || !id) {
        continue;
      }
      if (!parent) {
        this.finalText = false;
        this.partial = undefined;
      }
      const input = record(block.input);
      const status = 'inProgress';
      if (name === 'AskUserQuestion' || name === 'mcp__gleam__set_title') {
        continue;
      }
      if (name === 'Agent' || name === 'Task') {
        agentState(id, 'running', string(input.name) || string(input.subagent_type) || 'Agent');
      } else if (name === 'Bash') {
        emit(
          toItem(
            { command: string(input.command), id, status, type: 'commandExecution' },
            turnId,
            this.agents,
          ),
        );
      } else if (['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name)) {
        const path = string(input.file_path ?? input.notebook_path);
        emit({
          id,
          paths: path ? [path] : [],
          status,
          text: 'Edit file',
          turnId,
          type: 'activity',
        });
      } else {
        emit({ id, status, text: name, turnId, type: 'activity' });
      }
    }
    return events;
  }
}
