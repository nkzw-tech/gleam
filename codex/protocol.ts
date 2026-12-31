import { homedir } from 'node:os';
import { isAbsolute, resolve } from 'node:path';
import { answerText, blockerInstruction, resolvedReview } from './blocker.ts';
import { browserTitle } from './browser.ts';
import { replyText } from './requests.ts';
import type { Agent, Item, Model, Thread } from './types.ts';

// Subset of the v2 wire format consumed by Gleam, verified against
// codex app-server generate-ts --experimental. Keep the rest in Codex.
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
  status: { type: string };
  updatedAt: number;
};
export type WireTurn = {
  error?: { message: string };
  id: string;
  items: Array<WireItem>;
  status: string;
};
export type WireItem = {
  agentPath?: string;
  agentsStates?: Record<string, { message?: string; status: string }>;
  agentThreadId?: string;
  changes?: Array<{ path: string }>;
  clientId?: string;
  command?: string;
  commandActions?: Array<{ command?: string; name?: string; type: string }>;
  content?: Array<{ name?: string; text?: string; type: string }>;
  cwd?: string;
  exitCode?: number | null;
  id: string;
  kind?: string;
  phase?: string;
  prompt?: string;
  query?: string;
  questions?: Array<{ options: Array<string> | null; title: string }>;
  receiverThreadIds?: Array<string>;
  server?: string;
  status?: string;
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

// Older transcripts and thread previews can omit the relay's client ID.
// Match only a leading instruction block, never quoted text or later examples.
function visiblePrompt(text: string, clientId?: string) {
  if (text.startsWith('[Gleam iPhone — ')) {
    return text.replace(
      /^\[Gleam iPhone — (?:use standalone HTML|follow the Gleam skill)[^\n]*\]\r?\n\r?\n/,
      '',
    );
  }
  if (text.startsWith('[Gleam app ')) {
    const header =
      /^\[Gleam app [a-z0-9][a-z0-9_-]{0,63}(?: at revision [a-f0-9]{64})?\]\r?\n(For local data edits,[^\n]*\n)?\r?\n/.exec(
        text,
      );
    if (header && (header[1] || /^gleam-[a-f0-9]{64}$/.test(clientId ?? ''))) {
      return text.slice(header[0].length);
    }
  }
  return text.startsWith('I sent feedback from Gleam on “')
    ? text.replace(' ' + blockerInstruction, '')
    : text;
}

export function previewTitle(text: string) {
  return visiblePrompt(text)
    .trim()
    .split('\n', 1)[0]
    .replaceAll(/<((?:https?|file):\/\/[^\s<>]+)>?/gi, '$1')
    .slice(0, 120);
}

export function toThread(t: WireThread): Thread {
  return {
    active: t.status.type === 'active',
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
      if (text) {
        return {
          ...base,
          ...(item.clientId && { clientId: item.clientId }),
          text: replyText(visiblePrompt(text, item.clientId)),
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
        ...(item.text && !item.questions?.length && resolvedReview(item.text, item.phase)
          ? { resolvedReview: resolvedReview(item.text, item.phase) }
          : null),
        questions: item.questions?.map((q) => ({ options: q.options ?? [], title: q.title })),
        text:
          item.questions?.map((q) => q.title).join('\n\n') ||
          answerText(item.text ?? '', item.phase),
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
        previewHint: shell ? previewHint(shell, item.cwd) : undefined,
        text: commandName(item, command),
        type: 'activity',
      };
    }
    case 'mcpToolCall':
    case 'dynamicToolCall':
      return {
        ...base,
        text: [item.server, item.tool].filter(Boolean).join(' · '),
        type: 'activity',
      };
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
