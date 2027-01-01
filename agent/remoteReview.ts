import { isAbsolute } from 'node:path';
import { review, repositories } from '../review/main.ts';
import type { AgentAPI, AgentEvent, Thread } from './protocol.ts';
import { RepositoryTracker } from './repositories.ts';

// The renderer only selects a repository that this worker has already
// associated with a provider thread. Never accept a local checkout as a root.
export class RemoteReview {
  private readonly data: string;
  private readonly tracker: RepositoryTracker;
  private readonly folders = new Map<string, Array<string>>();
  private readonly roots = new Map<string, Set<string>>();
  private readonly tracking = new Map<string, Promise<void>>();
  private projects: AgentAPI['projects']['result'] = [];
  constructor(data: string) {
    this.data = data;
    this.tracker = new RepositoryTracker(data);
  }
  observe(method: keyof AgentAPI, result: unknown) {
    if (method === 'projects') {
      this.projects = result as AgentAPI['projects']['result'];
    } else if (method === 'list') {
      for (const t of (result as AgentAPI['list']['result']).threads) {
        this.bind(t);
      }
    } else if (
      method === 'read' ||
      method === 'create' ||
      method === 'resume' ||
      method === 'branch'
    ) {
      this.bind(result as Thread);
    }
  }
  private bind(t: Thread) {
    if (!t?.id || !t.cwd || !isAbsolute(t.cwd)) {
      return;
    }
    const project = this.projects.find((p) => p.id === (t.projectId ?? t.desktopProjectId));
    const paths = [...new Set([t.cwd, ...(project?.folders ?? [])])];
    const old = this.folders.get(t.id);
    if (old?.length === paths.length && paths.every((p, i) => p === old[i])) {
      return;
    }
    this.folders.set(t.id, paths);
    this.tracker.bind(t.id, paths);
    this.roots.delete(t.id);
  }
  track(id: string, action: 'begin' | 'finish' | 'cancel') {
    const pending = this.tracker.track(id, action);
    this.tracking.set(id, pending);
    void pending.finally(() => {
      if (this.tracking.get(id) === pending) {
        this.tracking.delete(id);
      }
    });
    return pending;
  }
  event(e: AgentEvent) {
    if (e.type === 'completed') {
      void this.track(e.threadId, 'finish');
    }
    if (e.type === 'threadChange' && e.change === 'delete') {
      this.folders.delete(e.threadId);
      this.roots.delete(e.threadId);
      void this.track(e.threadId, 'cancel');
    }
  }
  close() {
    this.tracker.disconnect();
  }
  async read(params: { cwd?: string; method: string; target?: unknown; threadId: string }) {
    const { cwd, method, threadId } = params;
    const folders = this.folders.get(threadId);
    if (!folders) {
      throw Error('Reopen the remote chat to review changes.');
    }
    if (method === 'changes') {
      return this.tracker.changes(threadId);
    }
    await this.tracking.get(threadId);
    if (method === 'repositories') {
      const repos = await repositories(folders, threadId, this.data);
      if (this.folders.get(threadId) !== folders) {
        throw Error('Remote checkout changed.');
      }
      this.roots.set(threadId, new Set(repos.map((r) => r.root)));
      return repos;
    }
    if (
      !cwd ||
      !this.roots.get(threadId)?.has(cwd) ||
      !['diff', 'history', 'preview'].includes(method)
    ) {
      throw Error('Select a remote checkout from this chat.');
    }
    return review(method, params, this.data);
  }
}
