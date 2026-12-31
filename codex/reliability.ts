import { setTimeout as delay } from 'node:timers/promises';
import type { Request } from '../agent/protocol.ts';

// The daemon may predate the CLI on PATH. This is the version we exercise in
// integration tests, not a claim that every earlier release lacks every method.
export function compatibility(userAgent?: string) {
  const match = userAgent?.match(/^[^\s/]+\/(\d+)\.(\d+)\.(\d+)/);
  if (match && Number(match[1]) === 0 && Number(match[2]) < 180) {
    return (
      'Connected to Codex ' +
      match.slice(1).join('.') +
      '. Update Codex to 0.180.0 or later and restart its server for shared queues.'
    );
  }
}

// Only follow spawn edges. A fork is an independent conversation.
export class Ancestry {
  private readonly parents = new Map<string, string>();
  parent(id: string) {
    return this.parents.get(id);
  }
  clear() {
    this.parents.clear();
  }
  remember(id: string, parent?: string | null) {
    if (id && parent && id !== parent) {
      this.parents.set(id, parent);
    }
  }
  root(id: string) {
    const seen = new Set<string>();
    let current = id;
    while (this.parents.has(current)) {
      if (seen.has(current)) {
        return id;
      }
      seen.add(current);
      current = this.parents.get(current)!;
    }
    return current;
  }
  route(request: Request) {
    const root = this.root(request.threadId);
    if (root === (request.rootThreadId ?? request.threadId)) {
      return false;
    }
    request.rootThreadId = root;
    return true;
  }
  async discover(
    id: string,
    read: (id: string) => Promise<{ id: string; parentThreadId?: string | null }>,
    reroute?: () => void,
    pending: () => boolean = () => true,
  ) {
    const seen = new Set<string>();
    for (let n = 0; n < 32 && pending(); n++) {
      const current = this.root(id);
      if (seen.has(current)) {
        return;
      }
      seen.add(current);
      let thread;
      try {
        thread = await read(current);
      } catch {
        if (!pending()) {
          return;
        }
        await delay(500, undefined, { ref: false });
        if (!pending()) {
          return;
        }
        thread = await read(current);
      }
      if (!pending() || thread.id !== current || !thread.parentThreadId) {
        return;
      }
      this.remember(current, thread.parentThreadId);
      // Each edge is useful even if the next ancestor cannot be read.
      reroute?.();
    }
  }
}
