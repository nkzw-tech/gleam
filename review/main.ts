import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ChangedFile, DiffSection, ReviewSource } from '@nkzw/codiff-core';
import { loadPullRequest } from './pull.ts';
import type {
  Commit,
  Repo,
  ReviewContent,
  PreviewLine,
  ReviewFile,
  ReviewMethod,
  ReviewMethods,
  ReviewTarget,
} from './types.ts';

const maxFile = 1024 * 1024;
const maxTotal = 24 * maxFile;
const oid = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const sha = (value: unknown) => {
  if (typeof value !== 'string' || !oid.test(value)) {
    throw new Error('Invalid commit ID.');
  }
  return value;
};
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const env = {
  GIT_ALLOW_PROTOCOL: '',
  GIT_NO_LAZY_FETCH: '1',
  GIT_OPTIONAL_LOCKS: '0',
  GIT_PAGER: 'cat',
  GIT_TERMINAL_PROMPT: '0',
  LC_ALL: 'C',
};
function git(cwd: string, args: Array<string>, input?: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = execFile(
      'git',
      [
        '--no-pager',
        '--no-optional-locks',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'color.ui=false',
        ...args,
      ],
      {
        cwd,
        encoding: 'buffer',
        env: { ...process.env, ...env },
        maxBuffer: maxTotal + maxFile,
        timeout: 15_000,
        windowsHide: true,
      },
      (error, out, err) =>
        error
          ? reject(new Error(err.toString().trim().slice(0, 300) || error.message))
          : resolve(out),
    );
    child.stdin?.on('error', () => {});
    child.stdin?.end(input);
  });
}
async function text(root: string, ...args: Array<string>) {
  return (await git(root, args)).toString().replace(/\n$/, '');
}
function records(raw: string) {
  return raw ? raw.replace(/\0$/, '').split('\0') : [];
}
type Head = { branch: string; latest: Commit | null; root: string; upstream: string | null };
async function head(cwd: string): Promise<Head | null> {
  const root = await text(cwd, 'rev-parse', '--show-toplevel')
    .then((path) => realpath(path))
    .catch(() => null);
  if (!root || !isAbsolute(root)) {
    return null;
  }
  const [branch, latest, upstream] = await Promise.all([
    text(root, 'symbolic-ref', '--quiet', '--short', 'HEAD').catch(() => 'Detached HEAD'),
    text(root, 'log', '-1', '--no-show-signature', '--format=%H%x00%aI%x00%s').catch(() => ''),
    text(root, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}').catch(
      () => null,
    ),
  ]);
  const [id, date, message] = latest.split('\0');
  return {
    branch,
    latest: id ? { date, inThread: false, message, sha: sha(id) } : null,
    root,
    upstream,
  };
}

// Only claim straight-line commits made during a single, non-overlapping turn.
// Skip rebases, branch switches and ambiguous concurrent runs.
type Turn = { ambiguous: boolean; branch: string; head?: string };
// Both the desktop and the paired Mac relay can observe a checkout. Keep
// overlap detection and attributed commits in the same profile across processes.
function store(dir: string) {
  const db = new DatabaseSync(join(dir, 'review-commits.sqlite'));
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS commits (id TEXT, sha TEXT, PRIMARY KEY(id,sha));
    CREATE TABLE IF NOT EXISTS runs (root TEXT, thread TEXT, pid INTEGER, branch TEXT, head TEXT, ambiguous INTEGER, PRIMARY KEY(root,thread,pid));`);
  return db;
}
async function commitsFor(key: string, dir: string) {
  const legacy: unknown = await readFile(join(dir, 'review', key + '.json'), 'utf8')
    .then((raw) => JSON.parse(raw))
    .catch(() => []);
  const db = store(dir);
  try {
    const ids = new Set(
      db
        .prepare('SELECT sha FROM commits WHERE id=?')
        .all(key)
        .map((row) => String(row.sha)),
    );
    for (const id of Array.isArray(legacy) ? legacy : []) {
      if (typeof id === 'string' && oid.test(id)) {
        ids.add(id);
      }
    }
    return ids;
  } finally {
    db.close();
  }
}
function observeRun(
  method: 'begin' | 'finish' | 'cancel',
  repo: Head,
  thread: string,
  dir: string,
): Turn | undefined {
  const { branch, latest, root } = repo;
  const db = store(dir);
  try {
    db.exec('BEGIN IMMEDIATE');
    if (method === 'begin') {
      for (const owner of db.prepare('SELECT DISTINCT pid FROM runs WHERE root=?').all(root)) {
        try {
          process.kill(Number(owner.pid), 0);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ESRCH') {
            db.prepare('DELETE FROM runs WHERE pid=?').run(owner.pid);
          }
        }
      }
      const { changes } = db
        .prepare('UPDATE runs SET ambiguous=1 WHERE root=? AND thread<>?')
        .run(root, thread);
      db.prepare('INSERT OR IGNORE INTO runs VALUES(?,?,?,?,?,?)').run(
        root,
        thread,
        process.pid,
        branch,
        latest?.sha ?? null,
        Number(!!changes),
      );
      db.exec('COMMIT');
      return;
    }
    const row = db
      .prepare('DELETE FROM runs WHERE root=? AND thread=? AND pid=? RETURNING *')
      .get(root, thread, process.pid);
    db.exec('COMMIT');
    if (row) {
      return {
        ambiguous: !!row.ambiguous,
        branch: String(row.branch),
        head: row.head ? String(row.head) : undefined,
      };
    }
  } finally {
    db.close();
  }
}
async function record(
  method: 'begin' | 'finish' | 'cancel',
  repo: Head,
  thread: string,
  key: string,
  dir: string,
) {
  const { branch, latest, root } = repo;
  const run = observeRun(method, repo, thread, dir);
  if (
    method === 'cancel' ||
    !run ||
    run.ambiguous ||
    run.branch !== branch ||
    !latest ||
    run.head === latest.sha
  ) {
    return null;
  }
  const list = (
    await text(
      root,
      'rev-list',
      '--first-parent',
      '--parents',
      '--max-count=256',
      latest.sha,
      ...(run.head ? ['^' + run.head] : []),
    )
  ).split('\n');
  if (list.at(-1)?.split(' ')[1] !== run.head) {
    return null;
  }
  const ids = list.reverse().map((row) => sha(row.split(' ')[0]));
  const db = store(dir);
  try {
    db.exec('BEGIN IMMEDIATE');
    const insert = db.prepare('INSERT OR IGNORE INTO commits VALUES(?,?)');
    for (const id of ids) {
      insert.run(key, id);
    }
    db.exec('COMMIT');
  } finally {
    db.close();
  }

  return null;
}

type Comparison = { refs: Array<string>; source: ReviewSource };
async function commitRange(root: string, base: string, end: string): Promise<Comparison> {
  const parent = (await text(root, 'rev-list', '--parents', '-1', sha(base))).split(' ')[1];
  const old = parent ?? (await text(root, 'hash-object', '-t', 'tree', '--stdin'));
  return {
    refs: [sha(old), sha(end)],
    source:
      base === end
        ? { ref: end, type: 'commit' }
        : { base: old, head: end, symmetric: false, type: 'range' },
  };
}
async function scopes(repo: Head, tracked: Set<string>) {
  if (!repo.latest || !tracked.size) {
    return [];
  }
  const rows = (await text(repo.root, 'rev-list', '--first-parent', repo.latest.sha)).split('\n');
  const groups: Array<{ count: number; first: string; last: string }> = [];
  let previous = false;
  for (const id of rows) {
    const included = tracked.has(id);
    if (included) {
      const current = groups.at(-1);
      if (previous && current) {
        current.first = id;
        current.count++;
      } else {
        groups.push({ count: 1, first: id, last: id });
      }
    }
    previous = included;
  }
  return groups;
}
async function comparisons(repo: Head, tracked: Set<string>, target?: ReviewTarget) {
  const { root } = repo;
  if (!target || typeof target !== 'object') {
    throw new Error('Invalid review scope.');
  }
  switch (target.scope) {
    case 'working':
      return [
        {
          refs: [
            repo.latest?.sha ?? (await text(repo.root, 'hash-object', '-t', 'tree', '--stdin')),
          ],
          source: { type: 'working-tree' } as const,
        },
      ];
    case 'commit':
      return [await commitRange(root, sha(target.sha), sha(target.sha))];
    case 'range': {
      const a = sha(target.base);
      const b = sha(target.sha);
      const ancestor = await text(root, 'merge-base', a, b);
      if (ancestor !== a && ancestor !== b) {
        throw new Error('These commits are on different branches.');
      }
      return [await commitRange(root, ancestor, ancestor === a ? b : a)];
    }
    case 'thread': {
      const groups = await scopes(repo, tracked);
      if (!groups.length) {
        throw new Error('No commits from this chat on this branch.');
      }
      const ranges: Array<Comparison> = [];
      for (const group of groups.reverse()) {
        ranges.push(await commitRange(root, group.first, group.last));
      }
      return ranges;
    }
    default:
      throw new Error('Invalid review scope.');
  }
}

type Row = ReviewFile & {
  after?: string;
  before?: string;
  digest?: string;
  mode: string;
  oldMode: string;
  oldPath?: string;
  status: ChangedFile['status'];
  working: boolean;
};
async function workingFile(root: string, path: string): Promise<Buffer | null> {
  const full = resolve(root, path);
  const file = await realpath(full).catch(() => null);
  if (
    !file ||
    file !== full ||
    relative(root, file).split(sep)[0] === '..' ||
    isAbsolute(relative(root, file))
  ) {
    return null;
  }
  const fd = await open(
    full,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch(() => null);
  if (!fd) {
    return null;
  }
  try {
    const info = await fd.stat();
    if (!info.isFile() || info.size > maxFile) {
      return null;
    }
    const buf = Buffer.alloc(info.size);
    const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fd.close();
  }
}
// Git reports a zero object id for unstaged edits. Keep only the digest
// and counts, never the file body. A touch rehashes to the same revision.
type WorkingStats = { additions: number; binary: boolean; digest?: string; mode: string };
const statsCache = new Map<string, WorkingStats>();
async function workingStats(
  root: string,
  path: string,
  budget: { left: number },
): Promise<WorkingStats> {
  const file = resolve(root, path);
  const parent = dirname(file);
  const empty = { additions: 0, binary: false, mode: '100644' };
  if (
    relative(root, file).split(sep)[0] === '..' ||
    isAbsolute(relative(root, file)) ||
    (await realpath(parent).catch(() => null)) !== parent
  ) {
    return empty;
  }
  const info = await lstat(file, { bigint: true }).catch(() => null);
  if (!info) {
    return empty;
  }
  const key = [info.dev, info.ino, info.size, info.mode, info.mtimeNs, info.ctimeNs].join(':');
  const mode = info.isSymbolicLink() ? '120000' : info.mode & 0o100n ? '100755' : '100644';
  const fallback = { ...empty, digest: key, mode };
  if (!info.isFile() || info.size > BigInt(Math.min(maxFile, budget.left))) {
    return fallback;
  }
  budget.left -= Number(info.size);
  const cached = statsCache.get(key);
  if (cached) {
    return cached;
  }
  const content = await workingFile(root, path);
  if (!content || content.length !== Number(info.size)) {
    return fallback;
  }
  const binary = content.includes(0);
  const stats = {
    additions:
      !binary && content.length
        ? content.toString().split('\n').length - Number(content.at(-1) === 10)
        : 0,
    binary,
    digest: createHash('sha256').update(content).digest('hex'),
    mode,
  };
  if (statsCache.size >= 2048) {
    statsCache.delete(statsCache.keys().next().value!);
  }
  statsCache.set(key, stats);
  return stats;
}
async function rows(
  root: string,
  comparison: Comparison,
  fingerprint = false,
): Promise<Array<Row>> {
  const working = comparison.source.type === 'working-tree';
  const args = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--find-renames',
    '--raw',
    '--numstat',
    '--abbrev=64',
    '-z',
    ...comparison.refs,
    '--',
  ];
  const tokens = records(await text(root, ...args));
  const result: Array<Row> = [];
  let idx = 0;
  while (tokens[idx]?.startsWith(':')) {
    const [oldMode, mode, old, next, status] = tokens[idx++].slice(1).split(' ');
    const oldPath = status.startsWith('R') ? tokens[idx++] : undefined;
    const path = tokens[idx++];
    result.push({
      additions: 0,
      after: /^0+$/.test(next) ? undefined : sha(next),
      before: /^0+$/.test(old) ? undefined : sha(old),
      deletions: 0,
      mode,
      oldMode,
      oldPath,
      path,
      status: oldPath
        ? 'renamed'
        : status === 'A'
          ? 'added'
          : status === 'D'
            ? 'deleted'
            : status === 'U'
              ? 'conflicted'
              : 'modified',
      working,
    });
  }
  for (const row of result) {
    const [plus, minus] = tokens[idx++].split('\t');
    if (row.oldPath) {
      idx += 2;
    }
    row.binary = plus === '-' || minus === '-';
    row.additions = Number(plus) || 0;
    row.deletions = Number(minus) || 0;
  }
  if (working) {
    const files = records(
      await text(root, 'ls-files', '--others', '--exclude-standard', '-z', '--'),
    );
    const budget = { left: maxTotal };
    if (fingerprint) {
      for (const row of result) {
        if (row.after || row.status === 'deleted') {
          continue;
        }
        row.digest = (await workingStats(root, row.path, budget)).digest;
      }
    }
    for (const path of files) {
      result.push({
        ...(await workingStats(root, path, budget)),
        deletions: 0,
        oldMode: '000000',
        path,
        status: 'untracked',
        working: true,
      });
    }
  }
  return result;
}

async function blobs(root: string, files: Array<Row>, budget: { left: number }) {
  const ids = [
    ...new Set(
      files
        .flatMap((row) => (row.binary ? [] : [row.before, row.after]))
        .filter((id): id is string => !!id),
    ),
  ];
  const data = new Map<string, Buffer>();
  if (!ids.length) {
    return data;
  }
  const sizes = (await git(root, ['cat-file', '--batch-check'], ids.join('\n') + '\n'))
    .toString()
    .trim()
    .split('\n');
  const wanted: Array<string> = [];
  for (const line of sizes) {
    const [id, type, n] = line.split(' ');
    if (type !== 'blob' || Number(n) > maxFile || Number(n) > budget.left) {
      continue;
    }
    budget.left -= Number(n);
    wanted.push(sha(id));
  }
  if (!wanted.length) {
    return data;
  }
  const pack = await git(root, ['cat-file', '--batch'], wanted.join('\n') + '\n');
  let offset = 0;
  for (const id of wanted) {
    const start = pack.indexOf(10, offset) + 1;
    const end = start + Number(pack.toString('ascii', offset, start - 1).split(' ')[2]);
    data.set(id, pack.subarray(start, end));
    offset = end + 1;
  }
  return data;
}
// Send only the first hunk for the inline preview. Expanded Codiff reviews
// fetch full file content separately, including all other hunks and files.
async function preview(
  repo: Head,
  ranges: Array<Comparison>,
  path?: string,
): Promise<Array<PreviewLine>> {
  if (typeof path !== 'string' || !path || path.includes('\0')) {
    throw Error('Choose a changed file.');
  }
  for (const range of ranges) {
    const file = (await rows(repo.root, range)).find((row) => row.path === path);
    if (!file || file.binary) {
      continue;
    }
    if (file.status === 'untracked') {
      const bytes = await workingFile(repo.root, path);
      if (!bytes || bytes.includes(0)) {
        return [];
      }
      return bytes
        .toString()
        .replace(/\n$/, '')
        .split(/\r?\n/, 12)
        .map((line, i) => ({ line: i + 1, sign: '+', text: line.slice(0, 500) }));
    }
    const patch = await text(
      repo.root,
      '--literal-pathspecs',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '-U3',
      ...range.refs,
      '--',
      ...(file.oldPath ? [file.oldPath] : []),
      path,
    );
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@.*\n/m.exec(patch);
    if (!header) {
      continue;
    }
    let old = Number(header[1]),
      next = Number(header[2]);
    const lines: Array<PreviewLine> = [];
    for (const row of patch.slice(header.index + header[0].length).split(/\r?\n/, 14)) {
      const sign = row[0];
      if (sign === '\\') {
        continue;
      }
      if (lines.length === 12 || (sign !== ' ' && sign !== '+' && sign !== '-')) {
        break;
      }
      lines.push({ line: sign === '-' ? old : next, sign, text: row.slice(1, 501) });
      if (sign !== '+') {
        old++;
      }
      if (sign !== '-') {
        next++;
      }
    }
    return lines;
  }
  return [];
}
async function content(repo: Head, ranges: Array<Comparison>): Promise<ReviewContent> {
  const result = new Map<string, ChangedFile>();
  const budget = { left: maxTotal };
  for (const range of ranges) {
    const changes = await rows(repo.root, range);
    const data = await blobs(repo.root, changes, budget);
    for (const row of changes) {
      const { mode, oldMode, oldPath, path, status } = row;
      const before = row.before ? data.get(row.before) : Buffer.alloc(0);
      const local = row.working && !row.after && status !== 'deleted' && !row.binary;
      const after = local
        ? budget.left > 0
          ? await workingFile(repo.root, path)
          : null
        : row.after
          ? data.get(row.after)
          : Buffer.alloc(0);
      if (local && after) {
        budget.left -= after.length;
      }
      const binary = !!(row.binary || after?.includes(0) || before?.includes(0));
      const unavailable = !before || !after;
      const section: DiffSection = {
        binary,
        id: hash(JSON.stringify([range.refs, path])),
        kind: row.working ? 'unstaged' : 'commit',
        loadState: binary ? 'binary' : unavailable ? 'too-large' : 'ready',
        patch:
          oldMode === mode
            ? ''
            : status === 'added' || status === 'untracked'
              ? 'new file mode ' + mode
              : status === 'deleted'
                ? 'deleted file mode ' + oldMode
                : 'old mode ' + oldMode + '\nnew mode ' + mode,
      };
      if (!binary && before && after) {
        section.oldFile = { contents: before.toString(), name: oldPath ?? path };
        section.newFile = { contents: after.toString(), name: path };
      } else {
        section.summary = {
          canLoad: false,
          reason: binary ? 'Binary file' : 'File is unavailable or exceeds the preview limit.',
        };
      }
      const previous = result.get(path);
      const fingerprint = hash((previous?.fingerprint ?? '') + JSON.stringify(section));
      result.set(path, {
        fingerprint,
        oldPath,
        path,
        sections: [...(previous?.sections ?? []), section],
        status,
      });
    }
  }
  return {
    branch: repo.branch,
    files: [...result.values()],
    root: repo.root,
    source: ranges[0].source,
  };
}
function summarize(groups: Array<Array<Row>>) {
  const files = new Map<string, ReviewFile>();
  for (const { additions, binary, deletions, path } of groups.flat()) {
    const prev = files.get(path);
    files.set(path, {
      additions: additions + (prev?.additions ?? 0),
      binary: binary || prev?.binary,
      deletions: deletions + (prev?.deletions ?? 0),
      path,
    });
  }
  return [...files.values()];
}
async function status(repo: Head, threadId: string, tracked: Set<string>): Promise<Repo> {
  const groups = await scopes(repo, tracked);
  const threadCommits = groups.reduce((sum, g) => sum + g.count, 0);
  const working = await rows(
    repo.root,
    {
      refs: [repo.latest?.sha ?? (await text(repo.root, 'hash-object', '-t', 'tree', '--stdin'))],
      source: { type: 'working-tree' },
    },
    true,
  );
  const dirty = !!working.length;
  const scope = dirty || !repo.latest ? 'working' : threadCommits ? 'thread' : 'commit';
  const sets: Array<Array<Row>> = [];
  for (const group of groups) {
    sets.push(await rows(repo.root, await commitRange(repo.root, group.first, group.last)));
  }
  const threadFiles = summarize(sets);
  return {
    ...repo,
    dirty,
    files: dirty ? summarize([working]) : threadFiles,
    label: basename(repo.root),
    revision: hash(JSON.stringify([repo.root, groups, working])),
    scope,
    threadCommits,
    threadFiles,
    threadId,
  };
}
type ReviewInput = {
  cwd?: unknown;
  filter?: unknown;
  head?: unknown;
  skip?: unknown;
  target?: ReviewTarget;
  threadId?: unknown;
};
async function history(repo: Head, tracked: Set<string>, params: ReviewInput) {
  const { filter, head, skip } = params;
  if (
    !Number.isSafeInteger(skip) ||
    typeof skip !== 'number' ||
    skip < 0 ||
    typeof filter !== 'string' ||
    filter.length > 500 ||
    filter.includes('\0')
  ) {
    throw new Error('Invalid history query.');
  }
  const query = filter.trim();
  const tip = sha(head);
  const selected = [
    '--first-parent',
    '--skip=' + skip,
    '--max-count=60',
    ...(query ? ['--fixed-strings', '-i', '--grep=' + query] : []),
    tip,
  ];
  if (/^[0-9a-f]{4,64}$/i.test(query)) {
    // Resolve prefixes against this branch, never a user-provided revision expression.
    const matches = (await text(repo.root, 'rev-list', '--first-parent', tip))
      .split('\n')
      .filter((id) => id.startsWith(query.toLowerCase()));
    if (matches.length) {
      const page = matches.slice(skip, skip + 60);
      if (!page.length) {
        return [];
      }
      selected.splice(0, selected.length, '--no-walk=unsorted', ...page.map(sha));
    }
  }
  const values = (
    await text(
      repo.root,
      'log',
      '--no-show-signature',
      '--no-ext-diff',
      '--no-textconv',
      '--shortstat',
      '--format=%x00%H%x00%aI%x00%s%x00',
      ...selected,
      '--',
    )
  ).split('\0');
  const commits: Array<Commit> = [];
  for (let i = 1; i < values.length; i += 4) {
    const stats = values[i + 3];
    commits.push({
      additions: Number(stats.match(/(\d+) insertion/)?.[1] ?? 0),
      date: values[i + 1],
      deletions: Number(stats.match(/(\d+) deletion/)?.[1] ?? 0),
      inThread: tracked.has(values[i]),
      message: values[i + 2],
      sha: values[i],
    });
  }
  return commits;
}
export async function review(
  method: string,
  params: unknown,
  userData: string,
): Promise<ReviewMethods[ReviewMethod][1]> {
  if (!params || typeof params !== 'object') {
    throw new Error('Invalid repository request.');
  }
  if (method === 'pull' && 'url' in params && typeof params.url === 'string') {
    return loadPullRequest(params.url);
  }
  const request = params as ReviewInput;
  const { cwd, threadId } = request;
  if (
    typeof cwd !== 'string' ||
    !isAbsolute(cwd) ||
    cwd.includes('\0') ||
    typeof threadId !== 'string' ||
    !threadId ||
    threadId.length > 512
  ) {
    throw new Error('Invalid repository location.');
  }
  if (method === 'repositories' && 'folders' in params && Array.isArray(params.folders)) {
    return repositories([cwd, ...params.folders], threadId, userData);
  }
  const repo = await head(cwd);
  if (!repo) {
    return null;
  }
  const key = repoKey(repo, threadId);
  if (method === 'begin' || method === 'finish' || method === 'cancel') {
    return record(method, repo, threadId, key, userData);
  }
  const tracked = await commitsFor(key, userData);
  if (repo.latest) {
    repo.latest.inThread = tracked.has(repo.latest.sha);
  }
  switch (method) {
    case 'status':
      return status(repo, threadId, tracked);
    case 'history':
      return history(repo, tracked, request);
    case 'preview':
      return preview(repo, await comparisons(repo, tracked, request.target), request.target?.path);
    case 'diff':
      return content(repo, await comparisons(repo, tracked, request.target));
    default:
      throw new Error('Unknown review request.');
  }
}

async function eachRoot<T>(folders: Array<string>, fn: (repo: Head) => Promise<T>) {
  const seen = new Set<string>();
  const values: Array<T> = [];
  const paths = [
    ...new Set(folders.filter((path) => typeof path === 'string' && isAbsolute(path))),
  ];
  for (let i = 0; i < paths.length; i += 4) {
    const heads = await Promise.all(paths.slice(i, i + 4).map(head));
    const roots = heads.filter((repo): repo is Head => {
      if (!repo || seen.has(repo.root)) {
        return false;
      }
      seen.add(repo.root);
      return true;
    });
    const results = await Promise.allSettled(roots.map(fn));
    for (const result of results) {
      if (result.status === 'fulfilled') {
        values.push(result.value);
      }
    }
  }
  return values;
}
const repoKey = (repo: Head, thread: string) => hash(JSON.stringify([repo.root, thread]));
export async function repositories(folders: Array<string>, thread: string, dir: string) {
  const repos = await eachRoot(folders, async (repo) => {
    const tracked = await commitsFor(repoKey(repo, thread), dir);
    if (repo.latest) {
      repo.latest.inThread = tracked.has(repo.latest.sha);
    }
    return status(repo, thread, tracked);
  });
  for (const repo of repos) {
    const parts = repo.root.split(sep);
    for (let i = 1; i <= parts.length; i++) {
      const label = parts.slice(-i).join('/');
      if (
        !repos.some(
          (other) => other !== repo && other.root.split(sep).slice(-i).join('/') === label,
        )
      ) {
        repo.label = label;
        break;
      }
    }
  }
  return repos;
}
export async function trackRepositories(
  folders: Array<string>,
  thread: string,
  dir: string,
  method: 'begin' | 'finish' | 'cancel',
) {
  return eachRoot(folders, async (repo) => {
    await record(method, repo, thread, repoKey(repo, thread), dir);
    return repo.root;
  });
}
