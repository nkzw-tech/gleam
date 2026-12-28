import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { mkdir, open, readFile, realpath, rename, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ChangedFile, DiffSection, ReviewSource } from '@nkzw/codiff-core';
import { loadPullRequest } from './pull.ts';
import type {
  Commit,
  Repo,
  ReviewContent,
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
  const root = await text(cwd, 'rev-parse', '--show-toplevel').catch(() => null);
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
const active = new Map<string, Map<string, Turn>>();
const cache = new Map<string, Set<string>>();
async function commitsFor(key: string, dir?: string) {
  let tracked = cache.get(key);
  if (tracked) {
    return tracked;
  }
  const stored = dir
    ? await readFile(join(dir, 'review', key + '.json'), 'utf8').catch(() => '[]')
    : '[]';
  const ids = JSON.parse(stored);
  tracked = new Set<string>(
    Array.isArray(ids) ? ids.filter((v) => typeof v === 'string' && oid.test(v)) : [],
  );
  cache.set(key, tracked);
  return tracked;
}
async function record(
  method: 'begin' | 'finish' | 'cancel',
  repo: Head,
  thread: string,
  key: string,
  dir?: string,
) {
  const { branch, latest, root } = repo;
  const runs = active.get(root) ?? new Map<string, Turn>();
  if (method === 'begin') {
    for (const run of runs.values()) {
      run.ambiguous = true;
    }
    runs.set(thread, { ambiguous: runs.size > 0, branch, head: latest?.sha });
    active.set(root, runs);
    return null;
  }
  const run = runs.get(thread);
  runs.delete(thread);
  if (!runs.size) {
    active.delete(root);
  }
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
  const ids = await commitsFor(key, dir);
  for (const row of list.reverse()) {
    ids.add(sha(row.split(' ')[0]));
  }
  if (dir) {
    const path = join(dir, 'review', key + '.json');
    await mkdir(join(dir, 'review'), { recursive: true });
    await writeFile(path + '.tmp', JSON.stringify([...ids]), { mode: 0o600 });
    await rename(path + '.tmp', path);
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
async function rows(root: string, comparison: Comparison): Promise<Array<Row>> {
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
    let budget = maxTotal;
    for (const path of files) {
      const content = budget > 0 ? await workingFile(root, path) : null;
      if (content) {
        budget -= content.length;
      }
      const binary = content?.includes(0) ?? false;
      const additions =
        !binary && content?.length
          ? content.toString().split('\n').length - Number(content.at(-1) === 10)
          : 0;
      result.push({
        additions,
        binary,
        deletions: 0,
        mode: '100644',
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
  const working = await rows(repo.root, {
    refs: [repo.latest?.sha ?? (await text(repo.root, 'hash-object', '-t', 'tree', '--stdin'))],
    source: { type: 'working-tree' },
  });
  const dirty = !!working.length;
  const scope = dirty || !repo.latest ? 'working' : threadCommits ? 'thread' : 'commit';
  const sets: Array<Array<Row>> = [];
  if (scope === 'working') {
    sets.push(working);
  } else if (scope === 'thread') {
    for (const group of groups) {
      sets.push(await rows(repo.root, await commitRange(repo.root, group.first, group.last)));
    }
  }
  const files = summarize(sets);
  return {
    ...repo,
    dirty,
    files,
    revision: hash(JSON.stringify([repo.latest?.sha, threadCommits, files])),
    scope,
    threadCommits,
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
  userData?: string,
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
  const repo = await head(cwd);
  if (!repo) {
    return null;
  }
  const key = hash(JSON.stringify([repo.root, threadId]));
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
    case 'diff':
      return content(repo, await comparisons(repo, tracked, request.target));
    default:
      throw new Error('Unknown review request.');
  }
}
