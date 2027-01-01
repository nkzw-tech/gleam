import { homedir } from 'node:os';
import { basename } from 'node:path';
import { isAbsolute, resolve } from 'node:path';
import type { Agent, AgentEvent, Item, Model, ReadState, Thread } from '../agent/protocol.ts';
import { codexEffect, toolItem } from '../agent/tools.ts';
import { excerpt, failure, type TurnError } from './activity.ts';
import { answerText } from './blocker.ts';
import { browserTitle } from './browser.ts';
import { replyText } from './requests.ts';

// Subset of the v2 wire format consumed by Gleam, verified against
// codex app-server generate-ts --experimental. Keep the rest in Codex.
export type WireStatus = { activeFlags?: ReadonlyArray<string>; type: string };
export type WireThread = {
  agentNickname?: string;
  agentRole?: string;
  cwd: string;
  id: string;
  model?: string;
  name?: string;
  parentThreadId?: string;
  preview?: string;
  projectId?: string;
  reasoningEffort?: string;
  status: WireStatus;
  updatedAt: number;
};
export type WireTurn = {
  error?: TurnError;
  id: string;
  items: Array<WireItem>;
  status: string;
};
type ImageRef = { index: number; sourceKey?: string | null };
export type WireItem = {
  agentPath?: string;
  agentsStates?: Record<string, { message?: string; status: string }>;
  agentThreadId?: string;
  aggregatedOutput?: string | null;
  arguments?: unknown;
  changes?: Array<{ path: string }>;
  clientId?: string;
  command?: string;
  commandActions?: Array<{ command?: string; name?: string; type: string }>;
  content?: Array<{
    imageRef?: ImageRef;
    name?: string;
    path?: string;
    text?: string;
    type: string;
  }>;
  contentItems?: Array<{ text?: string }> | null;
  cwd?: string;
  error?: { message: string } | null;

  exitCode?: number | null;
  fragments?: Array<{ text: string }>;
  id: string;
  imageRef?: ImageRef;
  kind?: string;
  namespace?: string | null;
  path?: string;
  phase?: string;
  prompt?: string;
  query?: string;
  questions?: Array<{ options: Array<string> | null; title: string }>;
  receiverThreadIds?: Array<string>;
  result?: { content?: unknown; structuredContent?: unknown };
  review?: string;
  savedPath?: string;
  server?: string;
  status?: string;
  success?: boolean | null;
  summary?: Array<string>;
  text?: string;
  tool?: string;
  type: string;
};
type WireModel = {
  additionalSpeedTiers?: Array<string>;
  defaultReasoningEffort: string;
  displayName: string;
  hidden?: boolean;
  isDefault: boolean;
  model: string;
  serviceTiers?: Array<{ id: string }>;
  supportedReasoningEfforts: Array<{ reasoningEffort: string }>;
};

export type Page<T> = { data: Array<T>; nextCursor?: string | null };
export type Models = Page<WireModel>;
export function toModel(m: WireModel): Model {
  return {
    defaultEffort: m.defaultReasoningEffort,
    efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
    fast: !!(
      m.serviceTiers?.some((t) => t.id === 'priority') || m.additionalSpeedTiers?.includes('fast')
    ),
    id: m.model,
    isDefault: m.isDefault,
    name: m.displayName.replace(/-(Astra|Sol|Terra|Luna)$/, ' $1'),
  };
}

export function previewTitle(text: string) {
  return text
    .trim()
    .split('\n', 1)[0]
    .replaceAll(/<((?:https?|file):\/\/[^\s<>]+)>?/gi, '$1')
    .slice(0, 120);
}

// A different client may own the prompt. Its status flags still reach list,
// read and status notifications, but don't grant permission to answer.
export function threadStatus(status?: WireStatus): Pick<Thread, 'active' | 'waiting'> {
  const active = status?.type === 'active';
  const flags = active ? status.activeFlags : undefined;
  if (flags?.includes('waitingOnApproval')) {
    return { active, waiting: 'approval' };
  }
  if (flags?.includes('waitingOnUserInput')) {
    return { active, waiting: 'input' };
  }
  return { active };
}

type Lifecycle = {
  projectId?: string | null;
  readState?: ReadState;
  status?: WireStatus;
  threadId?: string;
  threadName?: string;
  threadSettings?: { effort?: string | null; model: string };
};

// Both clients interpret these once. The desktop reduces events immediately,
// while the relay wakes subscribers to fetch a fresh encrypted snapshot.
export function lifecycleEvent(method: string, p: Lifecycle): AgentEvent | undefined {
  if (method === 'project/changed') {
    return { type: 'projects' };
  }
  const { threadId } = p;
  if (!threadId) {
    return;
  }
  switch (method) {
    case 'thread/project/updated':
      return p.projectId === undefined
        ? { type: 'projects' }
        : { projectId: p.projectId ?? undefined, threadId, type: 'move' };
    case 'thread/unarchived':
      return { change: 'restore', threadId, type: 'threadChange' };
    case 'thread/archived':
      return { change: 'archive', threadId, type: 'threadChange' };
    case 'thread/deleted':
      return { change: 'delete', threadId, type: 'threadChange' };
    case 'thread/reverted':
      return { change: 'revert', threadId, type: 'threadChange' };
    case 'thread/queue/changed':
      return { threadId, type: 'queue' };
    case 'thread/settings/updated':
      if (p.threadSettings?.model) {
        return {
          effort: p.threadSettings.effort ?? undefined,
          model: p.threadSettings.model,
          threadId,
          type: 'threadSettings',
        };
      }
      break;
    case 'thread/name/updated':
      return p.threadName ? { threadId, title: p.threadName, type: 'title' } : undefined;
    case 'thread/status/changed':
      return p.status ? { ...threadStatus(p.status), threadId, type: 'status' } : undefined;
    case 'thread/readState/changed':
      return p.readState ? { readState: p.readState, threadId, type: 'readState' } : undefined;
  }
}

export function toThread(t: WireThread): Thread {
  return {
    ...threadStatus(t.status),
    agentName: t.agentNickname || t.agentRole || undefined,
    cwd: t.cwd,
    effort: t.reasoningEffort ?? undefined,
    id: t.id,
    items: [],
    model: t.model ?? undefined,
    parentId: t.parentThreadId ?? undefined,
    projectId: t.projectId ?? undefined,
    title: t.name || previewTitle(t.preview ?? '') || 'New chat',
    updatedAt: t.updatedAt * 1000,
  };
}

// Only send a short display line to the renderer. Never forward script bodies,
// output or the unfiltered wire item.
function shellCommand(item: WireItem) {
  const source =
    item.command ||
    item.commandActions
      ?.map((a) => a.command)
      .filter(Boolean)
      .join(' && ');
  if (!source) {
    return;
  }
  let command = source.trim().replace(/^(?:\/[\w./-]+\/)?(?:ba|z|fi|da|k)?sh\s+-(?:l?c|cl)\s+/, '');
  if (command[0] === "'" && command.endsWith("'")) {
    command = command
      .slice(1, -1)
      .replaceAll(String.raw`'\''`, "'")
      .replaceAll("'\"'\"'", "'");
  } else if (command[0] === '"' && command.endsWith('"')) {
    command = command.slice(1, -1).replaceAll(String.raw`\"`, '"');
  }
  // Agents often prefix every command with the same environment setup.
  command = command
    .trim()
    .replace(/^(?:export\s+\w+=(?:'[^']*'|"[^"]*"|[^;'"\s]+)\s*;\s*)+(?=\S)/, '');
  return command;
}

// Only infer a suggested package script. Never store or replay the shell command,
// even when a preview was the last step of a longer build pipeline.
function previewHint(command: string, cwd?: string) {
  if (!command.includes('--port')) {
    return;
  }
  const last =
    command
      .split(/&&|;|\n/)
      .at(-1)
      ?.trim() ?? '';
  const launch = last.match(
    /^(?:(?:pnpm exec )?(?:vp|vite) (preview|dev)|vite\b|(?:pnpm|npm|yarn|bun) (?:run )?((?:preview|dev|start|serve)(?:[:_-][\w:-]+)?))(?=\s)/,
  );
  const port = last.match(/\s--port(?:=|\s+)([1-9]\d{0,4})(?=\s|$)/)?.[1];
  if (!launch || !port || Number(port) > 65_535) {
    return;
  }
  const cd = command.match(/^cd\s+(?:'([^']+)'|"([^"]+)"|([^\s;&]+))\s*(?:&&|;|\n)/);
  const path = cd?.[1] ?? cd?.[2] ?? cd?.[3];
  let folder = cwd;
  if (path) {
    if (/[$`\\]/.test(path) || (!isAbsolute(path) && !path.startsWith('~/') && !cwd)) {
      return;
    }
    folder = path.startsWith('~/') ? resolve(homedir(), path.slice(2)) : resolve(cwd ?? '/', path);
  }
  return { folder, port, script: launch[1] ?? launch[2] ?? 'dev' };
}

function commandPreview(command: string) {
  const [line, rest] = command.split(/[\r\n]+/, 2);
  if (!line) {
    return;
  }
  // Stop at likely credentials instead of trying to parse arbitrary shell quoting.
  const preview = line
    .slice(0, 512)
    .replaceAll(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .replaceAll(/(https?:\/\/)[^/\s@]+@/gi, '$1…@')
    .replace(
      /(?:\b(?:authorization|cookie|bearer|basic)\s*[:= ]|[\w-]*(?:token|secret|password|passwd|api[_-]?key|credential|private[_-]?key)[\w-]*["']?\s*[:= ]|(?:^|\s)(?:-u|--user|--auth|--password-stdin)\s+|(?:sk-|gh[pousr]_|github_pat_|npm_)[\w-]{12}).*/i,
      '…',
    )
    .trim();
  return preview.length + (rest ? 2 : 0) > 240
    ? preview.slice(0, 239) + '…'
    : preview + (rest ? ' …' : '');
}

function commandName(item: WireItem, preview?: string) {
  const action = item.commandActions?.[0];
  if (action?.type === 'read' && action.name) {
    return 'Read ' + action.name;
  }
  if (action?.type === 'search') {
    return 'Search files';
  }
  if (action?.type === 'listFiles') {
    return 'List files';
  }
  const tool = preview?.match(/^(?:[\w./-]+\/)?([\w.-]+)(?:\s|$)/)?.[1];
  if (!tool) {
    return 'Terminal';
  }
  return (item.status === 'inProgress' ? 'Running ' : 'Ran ') + tool;
}

export function toItem(
  item: WireItem,
  turnId: string,
  names: Map<string, Agent>,
): Item | undefined {
  const base = { id: item.id, status: item.status, turnId };
  switch (item.type) {
    case 'imageView':
      return {
        ...base,
        pictures: [{ index: 0, label: basename(item.path || 'Image') }],
        text: 'Viewed ' + basename(item.path || 'image'),
        type: 'activity',
      };
    case 'imageGeneration':
      return {
        ...base,
        pictures: item.status === 'failed' ? undefined : [{ index: 0, label: 'Generated image' }],
        text: item.status === 'failed' ? 'Image generation failed.' : '',
        type: 'assistant',
      };
    case 'hookPrompt': {
      const detail = item.fragments?.map((f) => f.text).join('\n');
      return {
        ...base,
        detail: detail ? excerpt(detail, 500) : undefined,
        text: 'Hook prompt',
        type: 'activity',
      };
    }
    case 'reasoning': {
      const summary = item.summary?.join('\n').trim();
      return summary
        ? { ...base, detail: excerpt(summary, 1200), text: 'Reasoning summary', type: 'activity' }
        : undefined;
    }
    case 'enteredReviewMode':
    case 'exitedReviewMode':
      return {
        ...base,
        text: item.type === 'enteredReviewMode' ? 'Started code review' : 'Finished code review',
        type: 'activity',
      };
    case 'contextCompaction':
      return {
        ...base,
        detail:
          item.status === 'inProgress'
            ? 'Codex is summarizing earlier messages for the model. Your chat history stays here.'
            : 'Codex summarized earlier messages for the model. Your chat history stays here.',
        text: item.status === 'inProgress' ? 'Compacting context…' : 'Context compacted',
        type: 'activity',
      };
    case 'userMessage': {
      const body = item.content
        ?.filter((c) => c.type === 'text')
        .map((c) => c.text)
        .join('\n');
      const text = item.content
        ?.filter(
          (c) => c.type !== 'skill' || !body?.split(/[^a-zA-Z0-9_$:-]+/).includes('$' + c.name),
        )
        .map((c) => (c.type === 'text' ? c.text : c.type === 'skill' ? '$' + c.name : c.name || ''))
        .filter(Boolean)
        .join('\n');
      const pictures = item.content
        ?.filter((c) => c.type === 'image' || c.type === 'localImage')
        .map((c, index) => ({ index, label: basename(c.path || 'Image') }));
      if (text || pictures?.length) {
        return {
          ...base,
          ...(item.clientId && { clientId: item.clientId }),
          ...(pictures?.length && { pictures }),
          text:
            item.clientId && !item.clientId.startsWith('gleam-question-')
              ? text || ''
              : replyText(text || ''),
          type: 'user',
        };
      }
      break;
    }
    case 'agentMessage': {
      if (item.text && !item.questions?.length && (!item.phase || item.phase === 'commentary')) {
        const title = browserTitle(item.text);
        if (title) {
          return { ...base, browser: true, text: title, type: 'activity' };
        }
      }
      return {
        ...base,
        phase: item.phase ?? undefined,
        questions: item.questions?.map((q) => ({ options: q.options ?? [], title: q.title })),
        text:
          item.questions?.map((q) => q.title).join('\n\n') ||
          answerText(item.text ?? '', item.phase, item.status === 'inProgress'),
        type: 'assistant',
      };
    }
    case 'plan':
      return { ...base, text: item.text ?? '', type: 'plan' };
    case 'fileChange': {
      const paths = item.changes?.map((c) => c.path) ?? [];
      return {
        ...base,
        paths,
        text: paths.length === 1 ? 'Edit file' : 'Edit files',
        type: 'activity',
      };
    }
    case 'commandExecution': {
      const shell = shellCommand(item);
      const command = shell ? commandPreview(shell) : undefined;
      return {
        ...base,
        command,
        exitCode: typeof item.exitCode === 'number' ? item.exitCode : undefined,
        failure: failure(item),
        inspector: 'command',
        previewHint: shell ? previewHint(shell, item.cwd) : undefined,
        text: commandName(item, command),
        type: 'activity',
      };
    }
    case 'mcpToolCall':
    case 'dynamicToolCall': {
      if (item.type === 'dynamicToolCall' && !item.namespace && item.tool === 'gleam_set_title') {
        return;
      }
      const data = codexEffect(item);
      if (data) {
        return toolItem(item.id, turnId, data);
      }
      return {
        ...base,
        inspector: 'tool',
        text: [item.server, item.tool].filter(Boolean).join(' · '),
        type: 'activity',
      };
    }
    case 'webSearch':
      return {
        ...base,
        text: item.query ? 'Search the web for “' + item.query + '”' : 'Search the web',
        type: 'activity',
      };
    case 'collabAgentToolCall': {
      const ids = new Set([
        ...(item.receiverThreadIds ?? []),
        ...Object.keys(item.agentsStates ?? {}),
      ]);
      const agents = Array.from(ids, (id) => {
        const state = item.agentsStates?.[id];
        return {
          id,
          message: state?.message ?? undefined,
          name: names.get(id)?.name || 'Agent',
          status: state?.status ?? names.get(id)?.status ?? 'running',
        };
      });
      return { ...base, agents, text: item.prompt || 'Agent activity', type: 'agent' };
    }
    case 'subAgentActivity': {
      const id = item.agentThreadId;
      if (!id) {
        return;
      }
      const name = names.get(id)?.name || item.agentPath?.split('/').at(-1) || 'Agent';
      const status = ['started', 'interacted'].includes(item.kind ?? '')
        ? 'running'
        : (item.kind ?? 'running');
      return { ...base, agents: [{ id, name, status }], text: name, type: 'agent' };
    }
  }
}
