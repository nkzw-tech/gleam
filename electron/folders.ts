import { readFile, readdir, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, resolve, relative, sep } from 'node:path';

// Fish z stores path|rank|last visit. Read it lazily once, including a missing file.
export function folderSearch(
  home = homedir(),
  file = process.env.Z_DATA ||
    join(process.env.XDG_DATA_HOME || join(home, '.local', 'share'), 'z', 'data'),
) {
  let history: Promise<Map<string, number>> | undefined;
  let last: { dir: string; names: Promise<Array<string>>; until: number } | undefined;
  async function ranks() {
    const data = await readFile(file, 'utf8').catch(() => '');
    const result = new Map<string, number>();
    for (const line of data.split('\n')) {
      const [path, rank, time] = line.split('|');
      if (!path.startsWith(home + sep) || !Number.isFinite(Number(rank))) {
        continue;
      }
      const age = Date.now() / 1000 - Number(time);
      result.set(
        relative(home, path).split(sep).join('/'),
        Number(rank) * (age < 3600 ? 4 : age < 86_400 ? 2 : age < 604_800 ? 0.5 : 0.25),
      );
    }
    return result;
  }
  return async (input: string) => {
    if (
      typeof input !== 'string' ||
      input.length > 1024 ||
      !input.startsWith('~') ||
      input.includes('\0')
    ) {
      return [];
    }
    const scores = await (history ??= ranks());
    const sort = (a: string, b: string) =>
      (scores.get(b) ?? 0) - (scores.get(a) ?? 0) || a.localeCompare(b);
    if (!input.startsWith('~/')) {
      const key = input.slice(1).toLowerCase();
      const matches = Array.from(scores.keys())
        .filter((p) => p.split('/').at(-1)?.toLowerCase().startsWith(key))
        .sort(sort)
        .slice(0, 12);
      const found = await Promise.all(
        matches.map(
          async (path) =>
            await stat(join(home, path)).then(
              (s) => s.isDirectory(),
              () => false,
            ),
        ),
      );
      return matches
        .filter((_, i) => found[i])
        .slice(0, 6)
        .map((p) => '~/' + p);
    }
    const at = input.lastIndexOf('/') + 1;
    const prefix = input.slice(2, at);
    const dir = resolve(home, prefix);
    if (dir !== home && !dir.startsWith(home + sep)) {
      return [];
    }
    const key = input.slice(at).toLowerCase();
    if (!last || last.dir !== dir || last.until < Date.now()) {
      last = {
        dir,
        names: readdir(dir, { withFileTypes: true }).then(
          (rows) => rows.filter((r) => r.isDirectory()).map((r) => r.name),
          () => [],
        ),
        until: Date.now() + 10_000,
      };
    }
    return (await last.names)
      .filter((n) => n.toLowerCase().startsWith(key) && (!n.startsWith('.') || key.startsWith('.')))
      .map((n) => prefix + n)
      .sort(sort)
      .slice(0, 6)
      .map((p) => '~/' + p)
      .filter((p) => p !== input);
  };
}
