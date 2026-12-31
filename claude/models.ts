import { execFile } from 'node:child_process';
import { tmpdir } from 'node:os';
import type { Model } from '../codex/types.ts';

const families = ['fable', 'opus', 'sonnet', 'haiku'];
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
type Choice = {
  resolvedModel?: string;
  supportedEffortLevels?: Array<string>;
  supportsEffort?: boolean;
  value: string;
};

export function claudeModels(choices?: Array<Choice>): Array<Model> {
  const recommended = choices?.find((c) => c.value === 'default')?.resolvedModel;
  return families.flatMap((name) => {
    const choice = choices?.find((c) => c.value === name);
    if (choices ? !choice : name === 'fable') {
      return [];
    }
    const levels =
      choice?.supportsEffort === false
        ? []
        : Array.isArray(choice?.supportedEffortLevels)
          ? efforts.filter((e) => choice.supportedEffortLevels!.includes(e))
          : name === 'haiku'
            ? []
            : name === 'sonnet'
              ? efforts.slice(0, 3)
              : efforts;
    return [
      {
        defaultEffort: levels.includes('high') ? 'high' : (levels[0] ?? ''),
        efforts: levels,
        fast: false,
        id: 'claude:' + name,
        isDefault: recommended ? choice?.resolvedModel === recommended : name === 'opus',
        name: 'Claude ' + name[0].toUpperCase() + name.slice(1),
      },
    ];
  });
}

// Initialize only. No user turn, project hooks, MCP servers or saved session.
export function discoverModels(binary: string): Promise<Array<Model>> {
  return new Promise((resolve) => {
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
      { cwd: tmpdir(), env, timeout: 3000, windowsHide: true },
      (error, stdout) => {
        if (!error) {
          for (const line of stdout.split('\n')) {
            try {
              const frame = JSON.parse(line);
              const choices = frame.response?.response?.models;
              if (
                frame.type === 'control_response' &&
                frame.response.request_id === 'models' &&
                Array.isArray(choices)
              ) {
                const models = claudeModels(choices);
                if (models.length) {
                  return resolve(models);
                }
              }
            } catch {
              continue;
            }
          }
        }
        resolve(claudeModels());
      },
    );
    proc.stdin?.on('error', () => {});
    proc.stdin?.end(
      JSON.stringify({
        request: { hooks: {}, subtype: 'initialize' },
        request_id: 'models',
        type: 'control_request',
      }) + '\n',
    );
  });
}
