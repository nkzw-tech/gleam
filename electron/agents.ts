import { constants, accessSync, statSync } from 'node:fs';
import { delimiter, join, isAbsolute } from 'node:path';
import type { CallAgent, AgentAPI } from '../agent/protocol.ts';
import { runner } from '../codex/runner.ts';
import { controlSocket } from '../codex/transport.ts';
import type { AgentMode, AgentConfig } from './bridge.ts';

function executable(name: string) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!isAbsolute(dir)) {
      continue;
    }
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) {
        return file;
      }
    } catch {
      continue;
    }
  }
}

export async function detectAgents(mode: AgentMode) {
  if (runner) {
    const url = new URL('/agents', runner.url);
    url.protocol = 'https:';
    const response = await fetch(url, {
      headers: { authorization: 'Bearer ' + runner.token },
      redirect: 'error',
      signal: AbortSignal.timeout(12_000),
    });
    // Older runners only serve /codex.
    if (!response.ok && response.status !== 404) {
      throw Error('Cannot read the cloud agent settings. Check your runner profile.');
    }
    const claude = response.ok && (await response.json()).claude === true;
    const choice: AgentMode = claude ? mode : 'codex';
    return {
      binary: claude && choice !== 'codex' ? 'claude' : undefined,
      config: { claude, codex: true, mode: choice, remote: true } satisfies AgentConfig,
    };
  }
  const test = process.env.GLEAM_TEST === '1';
  const claude = test
    ? process.env.GLEAM_TEST_CLAUDE
    : process.platform === 'win32'
      ? undefined
      : executable('claude');
  const codex = !!(
    process.env.GLEAM_CODEX_BIN ??
    (controlSocket() || executable(process.platform === 'win32' ? 'codex.exe' : 'codex'))
  );
  const config: AgentConfig = {
    claude: !!claude,
    codex,
    mode: mode === 'codex' || mode === 'claude' ? mode : 'auto',
    remote: false,
  };
  return { binary: config.mode === 'codex' ? undefined : claude, config };
}

// A disabled provider contributes no catalog entries and accepts no writes.
const empty = {
  account: { requiresAuth: false, signedIn: false },
  claudeHistory: false,
  list: { cursor: null, threads: [] },
  models: [],
  projects: [],
  requests: [],
  skills: [],
  usage: undefined,
} satisfies Partial<{ [K in keyof AgentAPI]: AgentAPI[K]['result'] }>;
export const disabledCodex: CallAgent = async <M extends keyof AgentAPI>(
  method: M,
  params: AgentAPI[M]['params'],
) => {
  if (!Object.hasOwn(empty, method) || 'threadId' in params || 'parentId' in params) {
    throw Error('Choose an available agent in Settings.');
  }
  return empty[method as keyof typeof empty] as AgentAPI[M]['result'];
};
