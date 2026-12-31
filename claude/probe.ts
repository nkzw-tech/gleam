import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import type { Usage, UsageWindow } from '../agent/protocol.ts';
import type { Choice } from './models.ts';

function request(
  id: string,
  payload:
    | { hooks: Record<string, never>; subtype: 'initialize' }
    | { skip_behaviors: true; subtype: 'get_usage' },
) {
  return JSON.stringify({ request: payload, request_id: id, type: 'control_request' }) + '\n';
}

// Read-only discovery. No user turn, project hooks, MCP servers or saved session.
export function probe(binary: string, readUsage: boolean) {
  const models = Promise.withResolvers<Array<Choice> | undefined>();
  const usage = Promise.withResolvers<Usage>();
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CODEX_THREAD_ID;
  const proc = execFile(
    binary,
    [
      '--restricted',
      '--no-session-persistence',
      '--strict-mcp-config',
      '--no-chrome',
      '-p',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
    ],
    { cwd: tmpdir(), env, timeout: readUsage ? 8000 : 3000, windowsHide: true },
  );
  // Resolve model discovery immediately, even if the plan request is slow
  // or the installed CLI predates get_usage.
  function finish() {
    models.resolve(undefined);
    usage.resolve({});
  }
  proc.once('error', finish);
  const lines = createInterface({ input: proc.stdout! });
  lines.once('error', finish);
  lines.once('close', finish);
  lines.on('line', (line) => {
    try {
      const { response, type } = JSON.parse(line);
      if (type !== 'control_response') {
        return;
      }
      if (response?.request_id === 'models') {
        models.resolve(response.response?.models);
      } else if (response?.request_id === 'usage') {
        usage.resolve(planUsage(response.response));
      }
    } catch {
      // Ignore unrelated CLI output.
    }
  });
  proc.stdin?.on('error', () => {});
  proc.stdin?.end(
    request('models', { hooks: {}, subtype: 'initialize' }) +
      (readUsage ? request('usage', { skip_behaviors: true, subtype: 'get_usage' }) : ''),
  );
  return { models: models.promise, usage: usage.promise };
}

type Window = { resets_at?: string | null; utilization?: number | null };
type Plan = {
  rate_limits?: { five_hour?: Window | null; seven_day?: Window | null } | null;
  rate_limits_available?: boolean;
};

function remaining(window: Window | null | undefined, minutes: number): UsageWindow | undefined {
  const used = window?.utilization;
  if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) {
    return;
  }
  const reset = window?.resets_at ? Date.parse(window.resets_at) : Number.NaN;
  return {
    minutes,
    remaining: Math.ceil(100 - used),
    reset: Number.isFinite(reset) ? reset : null,
  };
}

// Only the two account-wide windows cross IPC. Session costs and per-model
// allowances don't describe how much of the overall plan remains.
export function planUsage(plan?: Plan): Usage {
  const limits = plan?.rate_limits_available === true ? plan.rate_limits : null;
  return {
    primary: remaining(limits?.five_hour, 300),
    secondary: remaining(limits?.seven_day, 10_080),
  };
}

export function discoverUsage(binary: string) {
  return probe(binary, true).usage;
}
