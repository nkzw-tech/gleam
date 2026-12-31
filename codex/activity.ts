import { stripVTControlCharacters } from 'node:util';
import type { Item, Insight, Inspector, Problem } from '../agent/protocol.ts';
import type { WireItem } from './protocol.ts';

export type TurnError = { codexErrorInfo?: unknown; message: string };
export function problem(error?: TurnError): Problem | undefined {
  switch (error?.codexErrorInfo) {
    case 'usageLimitExceeded':
      return 'limit';
    case 'unauthorized':
      return 'auth';
    case 'rateLimitExceeded':
      return 'rate';
    case 'serverOverloaded':
    case 'flexUnavailable':
    case 'policyCapacityUnavailable':
      return 'busy';
    case 'contextWindowExceeded':
      return 'context';
    case 'sessionBudgetExceeded':
    case 'projectSpendLimitExceeded':
    case 'organizationSpendLimitExceeded':
    case 'gatewaySpendLimitExceeded':
    case 'apiKeySpendLimitExceeded':
      return 'budget';
  }
}

// Previews are plain text and bounded. Keep credentials and control codes out
// of excerpts even for tools that return a JSON document inside a text field.
export function excerpt(text: string, limit = 8000) {
  const value = stripVTControlCharacters(text.slice(0, 64_000))
    .split('\n')
    .map((line) =>
      /authorization|cookie|private.key|password|passwd|api[_.-]?key|secret|token|bearer\s|sk-[\w-]{12}|gh[pousr]_|github_pat_|:\/\/[^/\s]+@|[\w+/=-]{80}/i.test(
        line,
      )
        ? '[hidden]'
        : line,
    )
    .join('\n');
  return value.length > limit || text.length > 64_000 ? value.slice(0, limit) + '…' : value;
}
function render(value: unknown) {
  if (value == null) {
    return;
  }
  if (typeof value === 'string') {
    return excerpt(value);
  }
  return excerpt(
    JSON.stringify(
      value,
      (key, v: unknown) =>
        /authorization|cookie|password|token|secret|key|headers|_meta|^data$/i.test(key)
          ? '[hidden]'
          : v,
      2,
    ),
  );
}
export function inspect(item: WireItem): Inspector | undefined {
  if (item.type === 'commandExecution') {
    return { output: render(item.aggregatedOutput) };
  }
  if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') {
    return {
      inputs: render(item.arguments),
      output: render(
        item.error?.message ??
          item.result?.structuredContent ??
          item.result?.content ??
          item.contentItems,
      ),
    };
  }
}
export function failure(item: WireItem) {
  if (
    item.type !== 'commandExecution' ||
    (!item.exitCode && item.status !== 'failed') ||
    !item.aggregatedOutput
  ) {
    return;
  }
  const lines = excerpt(item.aggregatedOutput, 64_000)
    .split('\n')
    .map((l) => l.trim());
  const message = lines.find((l) =>
    /^(?:assertionerror|expected\b|error:|typeerror:|syntaxerror:|fatal:|[\w./-]+\(\d+,\d+\): error)/i.test(
      l,
    ),
  );
  const file = lines.find((l) => /^fail\b/i.test(l));
  // Chat history outlives the inspector. A substring here could retain the
  // complete output behind every failed command.
  const preview = [file, message].filter(Boolean).join(' · ').slice(0, 220);
  return preview ? Buffer.from(preview, 'utf16le').toString('utf16le') : undefined;
}

type Signals = {
  details?: string;
  error?: TurnError;
  failureReason?: string;
  fromModel?: string;
  item?: { id: string; type: string };
  message?: string;
  name?: string;
  run?: {
    entries?: Array<{ text: string }>;
    eventName: string;
    id: string;
    status: string;
    statusMessage?: string;
  };
  status?: unknown;
  summary?: string;
  threadId?: string;
  tokenUsage?: {
    last: { inputTokens: number; outputTokens: number };
    modelContextWindow?: number;
    total: { totalTokens: number };
  };
  toModel?: string;
  turn?: { error?: TurnError; id: string };
  turnId?: string;
  willRetry?: boolean;
};
export class ActivityState {
  private readonly chats = new Map<string, Insight>();
  private readonly turns = new Map<string, string>();
  private readonly extra = new Map<string, Array<Item>>();
  get(thread: string) {
    return this.chats.get(thread);
  }
  history(thread: string) {
    return this.extra.get(thread) ?? [];
  }
  reset(id: string) {
    this.chats.delete(id);
    this.extra.delete(id);
    this.turns.delete(id);
  }
  clear() {
    this.chats.clear();
    this.extra.clear();
    this.turns.clear();
  }
  receive(method: string, p: Signals) {
    const id = p.threadId;
    if (!id) {
      return;
    }
    if (method === 'item/agentMessage/delta' && !this.get(id)?.retry) {
      return;
    }
    const turnId = p.turnId || p.turn?.id || this.turns.get(id) || '';
    if (
      ![
        'turn/started',
        'turn/completed',
        'item/agentMessage/delta',
        'item/started',
        'item/completed',
        'warning',
        'error',
        'mcpServer/startupStatus/updated',
        'model/rerouted',
        'thread/tokenUsage/updated',
        'hook/started',
        'hook/completed',
      ].includes(method)
    ) {
      return;
    }
    const current = this.get(id) ?? {};
    const update = (patch: Insight) => {
      const insight = { ...current, ...patch };
      this.chats.set(id, insight);
      return { insight, threadId: id, type: 'insight' as const };
    };
    const add = (key: string, text: string, status = 'completed', detail?: string) => {
      const item: Item = {
        detail,
        id: 'gleam:' + turnId + ':' + key,
        standalone: key === 'route' || undefined,
        status,
        text,
        turnId,
        type: 'activity',
      };
      const entries = this.history(id).filter((i) => i.id !== item.id);
      this.extra.set(id, [...entries.slice(-39), item]);
      return { item, threadId: id, type: 'item' as const };
    };
    switch (method) {
      case 'turn/started':
        this.turns.set(id, turnId);
        return update({
          compacting: undefined,
          error: undefined,
          notice: undefined,
          problem: undefined,
          retry: undefined,
          turnId,
        });
      case 'turn/completed':
        if (this.turns.has(id) && this.turns.get(id) !== turnId) {
          return;
        }
        this.turns.delete(id);
        return update({
          compacting: undefined,
          error: p.turn?.error?.message && excerpt(p.turn.error.message, 360),
          problem: problem(p.turn?.error),
          retry: undefined,
          turnId,
        });
      case 'item/agentMessage/delta':
      case 'item/started':
      case 'item/completed':
        if (p.item?.type === 'contextCompaction') {
          return update({
            compacting: method === 'item/started' ? p.item.id : undefined,
            retry: undefined,
            turnId,
          });
        }
        if (current.retry && current.turnId === turnId) {
          return update({ retry: undefined });
        }
        return;
      case 'error':
        if (p.willRetry) {
          return update({
            retry:
              problem(p.error) === 'busy' ? 'Codex is busy and will retry…' : 'Codex is retrying…',
            turnId,
          });
        }
        return;
      case 'model/rerouted':
        if (p.toModel) {
          return add(
            'route',
            'Codex switched ' +
              (p.fromModel ? 'from ' + p.fromModel + ' ' : '') +
              'to ' +
              p.toModel,
          );
        }
        return;
      case 'thread/tokenUsage/updated': {
        const u = p.tokenUsage;
        if (u?.last && u.total) {
          return update({
            context: {
              input: u.last.inputTokens,
              output: u.last.outputTokens,
              total: u.total.totalTokens,
              window: u.modelContextWindow ?? undefined,
            },
            turnId,
          });
        }
        return;
      }
      case 'warning':
        if (p.message) {
          return update({ notice: excerpt(p.message, 240) });
        }
        return;
      case 'mcpServer/startupStatus/updated':
        if (p.status === 'failed') {
          return update({
            notice:
              p.name +
              (p.failureReason === 'reauthenticationRequired'
                ? ' needs access. Reconnect it in Codex.'
                : ' couldn’t start.'),
          });
        }
        if (p.status === 'ready' && p.name && current.notice?.startsWith(p.name + ' ')) {
          return update({ notice: undefined });
        }
        return;
      case 'hook/started':
      case 'hook/completed': {
        const run = p.run;
        if (!run) {
          return;
        }
        const detail = run.statusMessage || run.entries?.map((e) => e.text).join('\n');
        return add(
          'hook:' + run.id,
          run.eventName
            .replaceAll(/[A-Z]/g, (c) => ' ' + c.toLowerCase())
            .replace(/^./, (c) => c.toUpperCase()) + ' hook',
          run.status,
          detail ? excerpt(detail, 500) : undefined,
        );
      }
    }
  }
}
