import { isAbsolute } from 'node:path';
import { repositories, trackRepositories } from '../review/main.ts';

// Only the paired Mac can register folders. Never resolve a checkout from
// a phone-supplied path or an arbitrary project in the sidebar.
export class RepositoryTracker {
  private readonly dir: string;
  private folders = new Map<string, Array<string>>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly runs = new Map<string, Array<string>>();

  constructor(dir: string) {
    this.dir = dir;
  }

  replace(folders: Map<string, Array<string>>) {
    this.folders = folders;
    for (const id of this.runs.keys()) {
      if (!folders.has(id)) {
        void this.track(id, 'cancel');
      }
    }
  }
  disconnect() {
    for (const id of new Set([...this.runs.keys(), ...this.pending.keys()])) {
      void this.track(id, 'cancel');
    }
  }

  bind(thread: string, roots: Array<string>) {
    this.folders.set(thread, roots);
  }
  has(thread: string) {
    return this.folders.get(thread)?.some(isAbsolute) ?? false;
  }

  async track(thread: string, method: 'begin' | 'finish' | 'cancel') {
    const folders = this.folders.get(thread);
    const run = (this.pending.get(thread) ?? Promise.resolve())
      .then(async () => {
        if (method === 'begin') {
          if (!folders?.length || this.runs.has(thread)) {
            return;
          }
          const roots = await trackRepositories(folders, thread, this.dir, 'begin');
          if (roots.length) {
            this.runs.set(thread, roots);
          }
        } else {
          const roots = this.runs.get(thread);
          this.runs.delete(thread);
          if (roots) {
            await trackRepositories(roots, thread, this.dir, method);
          }
        }
      })
      .catch(() => {
        /* Git must never prevent delivery. */
      });
    this.pending.set(thread, run);
    await run;
    if (this.pending.get(thread) === run) {
      this.pending.delete(thread);
    }
  }

  async changes(thread: string) {
    await this.pending.get(thread);
    const folders = this.folders.get(thread);
    if (!folders) {
      throw Error('Chat unavailable');
    }
    const repos = await repositories(folders, thread, this.dir);
    if (
      this.folders.get(thread) !== folders &&
      JSON.stringify(this.folders.get(thread)) !== JSON.stringify(folders)
    ) {
      throw Error('Project changed');
    }
    return repos.flatMap((repo) => {
      const groups = [];
      for (const scope of ['working', 'thread'] as const) {
        const files = scope === 'working' ? (repo.dirty ? repo.files : []) : repo.threadFiles;
        if (!files.length) {
          continue;
        }
        groups.push({
          additions: files.reduce((sum, file) => sum + file.additions, 0),
          count: files.length,
          deletions: files.reduce((sum, file) => sum + file.deletions, 0),
          label: repo.label,
          scope,
        });
      }
      return groups;
    });
  }
}
