import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Thread } from '../agent/protocol.ts';

type Assignment = { projectId: string; projectKind: string };

// Desktop still stores sidebar membership separately for older threads.
// Its IDs are local to a host and differ from project/list IDs.
export function desktopProjects(
  home = resolve(process.env.CODEX_HOME || join(homedir(), '.codex')),
) {
  try {
    const db = new DatabaseSync(join(home, '.codex-global-state.sqlite'), { readOnly: true });
    try {
      const query = db.prepare("SELECT value FROM settings WHERE scope = 'global' AND key = ?");
      function read<T>(key: string): T | undefined {
        const value = query.get(key)?.value;
        return typeof value === 'string' ? JSON.parse(value) : undefined;
      }
      const mappings = read<Record<string, Record<string, string>>>(
        'app-server-project-id-by-legacy-project-id-by-host',
      );
      const ids = mappings?.['local:' + home];
      const assignments = read<Record<string, Assignment>>('thread-project-assignments');
      if (!ids || !assignments) {
        return;
      }
      const hosts = read<Record<string, string>>('thread-project-membership-host-ids');
      const unassigned = new Set(read<Array<string>>('projectless-thread-ids'));
      const projects = read<Record<string, { rootPaths: Array<string> }>>('local-projects');
      const roots = new Map<string, string | undefined>();
      for (const [id, project] of Object.entries(projects ?? {})) {
        for (const root of project.rootPaths ?? []) {
          // Never guess between projects sharing a folder, including home.
          roots.set(root, roots.has(root) ? undefined : ids[id]);
        }
      }
      return ({ cwd, id }: Pick<Thread, 'id' | 'cwd'>) => {
        if (unassigned.has(id) || (hosts?.[id] && hosts[id] !== 'local')) {
          return;
        }
        const assignment = assignments[id];
        if (!assignment) {
          return roots.get(cwd);
        }
        return assignment.projectKind === 'local' ? ids[assignment.projectId] : undefined;
      };
    } finally {
      db.close();
    }
  } catch {
    // CLI-only installs, a busy database or a newer Desktop schema.
    return;
  }
}
