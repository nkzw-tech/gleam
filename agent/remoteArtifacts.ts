import { mkdirSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import { resolveReview, reviewProgress } from '../codex/reviewFiles.ts';
import { ReviewIndex } from '../codex/reviewIndex.ts';
import { reviewLinks } from '../codex/reviewLinks.ts';
import { appSnapshot, phoneLink } from '../mobile/phone-links.mjs';
import type { AgentAPI, AgentEvent, Item, Thread } from './protocol.ts';
import { ReviewResolutions } from './tools.ts';
import { previewVersion, visualAt } from './visual.ts';

export type RemoteSnapshot = { html: string; name: string; sourceID: string; version: string };

// Only assistant links seen on this connection or indexed in this chat can
// authorize a preview. Never treat a path supplied by a client as a root.
export class RemoteArtifacts {
  readonly roots: Array<string>;
  readonly index: ReviewIndex;
  private resolving = new ReviewResolutions();
  private published = new Map<string, string>();
  private emit: (e: AgentEvent) => void;
  private links = new Map<string, Set<string>>();
  constructor(data: string, emit: (e: AgentEvent) => void) {
    this.roots = [
      join(data, 'reviews'),
      join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'visualizations'),
    ];
    mkdirSync(this.roots[0], { mode: 0o700, recursive: true });
    this.emit = emit;
    this.index = ReviewIndex.open(join(data, 'reviews.sqlite'), this.roots, (threadId) =>
      this.publish(threadId),
    );
  }
  // The phone gateway and desktop own separate SSH sessions. Reconcile on
  // directory refresh too, so saves made through either session reach both.
  private publish(threadId: string) {
    const reviews = this.index.list(threadId);
    if (!reviews.length && !this.published.has(threadId)) {
      return;
    }
    const signature = JSON.stringify(reviews);
    if (this.published.get(threadId) !== signature) {
      this.published.set(threadId, signature);
      this.emit({ reviews, threadId, type: 'reviewIndex' });
    }
  }
  private record(id: string, item: Item) {
    if (!id || item.type !== 'assistant' || !item.text.includes('.htm')) {
      return;
    }
    for (const link of reviewLinks(item.text, this.roots)) {
      const paths = this.links.get(id) ?? new Set<string>();
      paths.add(link.path);
      this.links.set(id, paths);
    }
    void this.index.record(id, item.id, item.text).catch(() => {});
  }
  observe(method: keyof AgentAPI, result: unknown, params: { threadId?: string }) {
    if (method === 'list') {
      for (const thread of (result as AgentAPI['list']['result']).threads) {
        if (!thread.parentId) {
          this.publish(thread.id);
        }
      }
    }
    if (method === 'read' || method === 'resume' || method === 'branch' || method === 'history') {
      const t = result as Thread;
      for (const item of t?.items ?? []) {
        this.record(t.id ?? params.threadId!, item);
      }
    }
  }
  event(event: AgentEvent) {
    if (event.type === 'item') {
      this.record(event.threadId, event.item);
      if (event.item.resolvedReview?.length === 64) {
        this.resolving.add(event.threadId, event.item.turnId, event.item.resolvedReview);
      }
    } else if (event.type === 'completed') {
      for (const token of this.resolving.finish(event.threadId, event.turnId, event.status)) {
        void this.index.resolveToken(event.threadId, token).catch(() => {});
      }
    } else if (event.type === 'started') {
      this.index.invalidate(event.threadId);
    } else if (event.type === 'disconnected') {
      this.resolving.clear();
    }
    if (event.type === 'threadChange' && (event.change === 'delete' || event.change === 'revert')) {
      this.resolving.delete(event.threadId);
      this.links.delete(event.threadId);
      this.published.delete(event.threadId);
      this.index.forget(event.threadId);
    }
  }
  close() {
    this.index.close();
  }
  async call(id: string, input: unknown) {
    const { action, offset, path, reopen, revision, sync, version } = input as {
      action: string;
      offset?: number;
      path: string;
      reopen?: boolean;
      revision?: string;
      sync?: { base?: string; body?: string };
      version?: string;
    };
    const review = this.index.list(id).find((r) => r.path === path);
    if (
      (!this.links.get(id)?.has(path) && !review) ||
      (await resolveReview(this.roots, path)) !== path
    ) {
      throw Error('Reopen the remote chat to view this preview.');
    }
    if (action === 'dismiss' && revision) {
      this.index.dismiss(id, path, revision, !!reopen);
      return;
    }
    if (action === 'snapshot') {
      if (typeof version !== 'string' || !/^[a-f0-9]{64}$/.test(version)) {
        throw Error('Reopen the remote preview to add it to Apps.');
      }
      const { bytes, source } = await appSnapshot(path, id, version, this.roots);
      // Send the verified source, never the mounted preview with injected bridge markup.
      return {
        html: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes),
        name: basename(path),
        sourceID: source.id,
        version: source.version,
      } satisfies RemoteSnapshot;
    }
    if (action === 'read') {
      return phoneLink(path, offset ?? 0, version, true, undefined, this.roots);
    }
    if (action === 'sync' && sync && version) {
      const result = await phoneLink(path, 0, version, true, sync, this.roots);
      if (sync.body) {
        this.index.progress(path, await reviewProgress(this.roots, path, review?.revision));
      }
      return result;
    }
    const progress = await reviewProgress(this.roots, path, review?.revision);
    this.index.progress(path, progress);
    if (action === 'progress') {
      return progress;
    }
    if (action === 'describe') {
      const { height, presentation } = await visualAt(path);
      return {
        height,
        mockup: progress.mockup,
        presentation,
        version: previewVersion(await stat(path)),
      };
    }
    throw Error('Invalid preview request.');
  }
}
