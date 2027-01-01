import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { AgentAPI, AgentEvent, CallAgent, Model, Usage } from '../agent/protocol.ts';
import { claudeSocket, connectClaude } from '../mobile/claude-channel.mjs';
import { discoverModels } from './models.ts';
import { discoverUsage } from './probe.ts';

type Method = keyof AgentAPI;
type PhoneRequest = { threadId: string } | (AgentAPI['send']['params'] & { receipt: string });
type Options = {
  binary: string;
  data: string;
  dir: string;
  emit: (event: AgentEvent) => void;
  instructions: string;
  remote?: { token: string; url: string };
};
type Link = ReturnType<typeof connectClaude>;

export class ClaudeClient {
  private readonly options: Options;
  private link?: Promise<Link>;
  private stopped = false;
  private catalog?: Promise<Array<Model>>;
  private nextUsage = 0;
  private usageTimer?: NodeJS.Timeout;
  constructor(options: Options) {
    this.options = options;
  }
  close() {
    this.stopped = true;
    clearTimeout(this.usageTimer);
    void this.link?.then(
      (link) => link.close(),
      () => {},
    );
  }
  private refreshUsage(afterTurn = false) {
    if (this.stopped) {
      return;
    }
    const wait = this.nextUsage - Date.now();
    if (wait > 0) {
      if (afterTurn && !this.usageTimer) {
        this.usageTimer = setTimeout(() => this.refreshUsage(), wait);
      }
      return;
    }
    clearTimeout(this.usageTimer);
    this.usageTimer = undefined;
    this.nextUsage = Date.now() + 30_000;
    const read = this.options.remote ? this.rpc('usage', {}) : discoverUsage(this.options.binary);
    void read.then((usage) => this.publishUsage(usage)).catch(() => {});
  }
  private publishUsage(usage: Usage) {
    if (this.stopped || !usage) {
      return;
    }
    const resets = [usage.primary?.reset, usage.secondary?.reset];
    for (const time of resets) {
      if (time && time > Date.now()) {
        this.nextUsage = Math.min(this.nextUsage, time);
      }
    }
    this.options.emit({ provider: 'claude', type: 'usage', usage });
  }
  private async open() {
    const { binary, data, dir, emit, instructions, remote } = this.options;
    let launched = false;
    for (let i = 0; i < 80 && !this.stopped; i++) {
      let connected = false;
      const link = connectClaude(
        data,
        (event) => {
          if (event.type === 'completed') {
            this.refreshUsage(true);
          }
          emit(event);
        },
        () => {
          if (connected) {
            this.link = undefined;
            if (!this.stopped) {
              emit({
                error: 'Claude Code disconnected. Reopen the chat before sending again.',
                provider: 'claude',
                type: 'disconnected',
              });
            }
          }
        },
        remote,
      );
      try {
        await link.ready;
        connected = true;
        return link;
      } catch (error) {
        link.close();
        if (remote) {
          throw Error('Could not connect to Claude Code on the runner.', { cause: error });
        }
        if (!['ENOENT', 'ECONNREFUSED'].includes((error as NodeJS.ErrnoException).code ?? '')) {
          throw error;
        }
      }
      if (!launched) {
        const child = spawn(process.execPath, [join(dir, 'claude.mjs'), data, binary], {
          cwd: homedir(),
          detached: true,
          env: {
            ...process.env,
            ELECTRON_RUN_AS_NODE: '1',
            GLEAM_CLAUDE_INSTRUCTIONS: instructions,
          },
          stdio: 'ignore',
        });
        child.on('error', () => {});
        child.unref();
        launched = true;
      }
      await delay(60);
    }
    throw Error('Could not start the local Claude Code host.');
  }
  private async rpc(
    method: Method | 'phoneRead' | 'phoneSend',
    params: AgentAPI[Method]['params'] | PhoneRequest,
  ) {
    this.link ??= this.open().catch((error) => {
      this.link = undefined;
      throw error;
    });
    return (await this.link).call(method, params);
  }
  async workspacePhone(method: 'phoneRead' | 'phoneSend', params: PhoneRequest) {
    return this.rpc(method, params);
  }
  // Keep the existing Codex catalog cursor. Add Claude rows only on page one.
  with(base: CallAgent): CallAgent {
    const invoke = async (method: Method, params: AgentAPI[Method]['params']) => {
      const p = params as {
        claudeOnly?: boolean;
        cursor?: string;
        enabled?: boolean;
        id?: string;
        model?: string;
        parentId?: string;
        threadId?: string;
      };
      if (method === 'usage') {
        this.refreshUsage();
      }
      const target = p.threadId ?? p.parentId ?? p.id;
      if (['phoneRead', 'phoneSend'].includes(method)) {
        throw Error('Unsupported desktop action.');
      }
      if (
        method !== 'claudeHistory' &&
        method !== 'requests' &&
        method !== 'list' &&
        method !== 'models' &&
        method !== 'account' &&
        !target?.startsWith('claude:') &&
        !p.model?.startsWith('claude:')
      ) {
        return base<Method>(method, params);
      }
      const tracked =
        this.options.remote ||
        this.link ||
        existsSync(join(this.options.data, 'Claude', 'state.sqlite')) ||
        existsSync(claudeSocket(this.options.data));
      if (method === 'claudeHistory' && !tracked && !p.enabled) {
        return false;
      }
      if (
        method === 'claudeHistory' ||
        target?.startsWith('claude:') ||
        (method === 'create' && p.model?.startsWith('claude:')) ||
        (method === 'list' && p.claudeOnly)
      ) {
        return this.rpc(method, params);
      }
      if (p.model?.startsWith('claude:')) {
        throw Error('Choose a Codex model for this chat.');
      }
      if (method === 'models') {
        if (!this.catalog) {
          if (this.options.remote) {
            this.refreshUsage();
            this.catalog = this.rpc('models', {}).catch((error) => {
              this.catalog = undefined;
              throw error;
            });
          } else {
            this.nextUsage = Date.now() + 30_000;
            this.catalog = discoverModels(this.options.binary, (usage) => this.publishUsage(usage));
          }
        }
        const [other, models] = await Promise.all([
          base('models', {}).catch(() => []),
          this.catalog,
        ]);
        return [...other, ...models];
      }
      if (method === 'account') {
        return base('account', {}).catch(() => ({ requiresAuth: true, signedIn: false }));
      }
      if (method === 'requests') {
        const [existing, extra] = await Promise.all([
          base('requests', {}).catch(() => []),
          tracked ? this.rpc('requests', {}).catch(() => []) : [],
        ]);
        return [...existing, ...extra];
      }
      if (method === 'list' && !target && !p.cursor) {
        const [existing, extra] = await Promise.all([
          base('list', params as AgentAPI['list']['params']).catch(() => ({
            cursor: null,
            threads: [],
          })),
          tracked ? this.rpc('list', params).catch(() => null) : null,
        ]);
        if (!extra?.threads.length) {
          return existing;
        }
        return {
          ...existing,
          threads: [...existing.threads, ...extra.threads].sort(
            (a, b) => b.updatedAt - a.updatedAt,
          ),
        };
      }
      return base<Method>(method, params);
    };
    return invoke as CallAgent;
  }
}
