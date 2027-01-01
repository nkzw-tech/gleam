import { Badge, Button, Card, ChangeCount, SearchField, Select } from '@nkzw/design';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { GitBranchIcon } from '@phosphor-icons/react/GitBranch';
import { GitCommitIcon } from '@phosphor-icons/react/GitCommit';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { pullRequest } from './github.ts';
import type { Commit, Repo, ReviewContent, ReviewMethods, ReviewTarget } from './types.ts';
import './styles.css';
export { ChangesCard } from './ChangesCard.tsx';
export type { Repo, ReviewTarget } from './types.ts';

function request<K extends keyof ReviewMethods>(method: K, params: ReviewMethods[K][0]) {
  return window.gleam.review(method, params);
}

// Expanded diffs refresh every turn. The inline summary keeps its identity across replies.
type LiveRepo = Repo & { refreshKey?: number | string };

export function useRepos(folders: Array<string>, threadId: string, refreshKey?: string | number) {
  const key = JSON.stringify(folders);
  const [result, setResult] = useState<{ key: string; repos: Array<LiveRepo>; threadId: string }>();
  useEffect(() => {
    const paths = JSON.parse(key) as Array<string>;
    if (!paths.length || !threadId) {
      return;
    }
    let live = true;
    let pending = false;
    async function refresh() {
      if (pending) {
        return;
      }
      pending = true;
      try {
        const repos = await request('repositories', {
          cwd: paths[0],
          folders: paths.slice(1),
          threadId,
        });
        if (live) {
          setResult({
            key,
            repos: repos.map((repo) => ({ ...repo, refreshKey, threadId })),
            threadId,
          });
        }
      } catch {
        /* Keep the last good review on transient connection failures. */
      } finally {
        pending = false;
      }
    }
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      live = false;
      window.removeEventListener('focus', refresh);
    };
  }, [key, threadId, refreshKey]);
  return result?.key === key && result.threadId === threadId ? result.repos : [];
}

export function RepoPicker({
  onChange,
  repo,
  repos,
}: {
  onChange: (repo: Repo) => void;
  repo: Repo;
  repos: Array<Repo>;
}) {
  if (repos.length < 2) {
    return null;
  }
  return (
    <div className="gleamRepoPicker">
      <Select
        aria-label="Repository"
        onChange={(root) => {
          const next = repos.find((r) => r.root === root);
          if (next) {
            onChange(next);
          }
        }}
        value={repo.root}
      >
        {repos.map((r) => (
          <option key={r.root} value={r.root}>
            {r.label}
          </option>
        ))}
      </Select>
    </div>
  );
}
function label(target: ReviewTarget) {
  return target.scope === 'working'
    ? 'Working tree'
    : target.scope === 'thread'
      ? 'This thread'
      : target.scope === 'range'
        ? 'Range'
        : (target.sha?.slice(0, 7) ?? 'Latest commit');
}
type PanelProps = {
  onChange: (target: ReviewTarget) => void;
  onClose?: () => void;
  repo: LiveRepo | null;
  repos?: Array<LiveRepo>;
  target: ReviewTarget;
  toolbar?: HTMLElement | null;
};
const shortDate = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});
function History({ onChange, repo, target }: { repo: Repo } & Omit<PanelProps, 'repo'>) {
  const [open, setOpen] = useState(false);
  const [start, setStart] = useState<Commit | false | null>(null);
  const [filter, setFilter] = useState('');
  const [rows, setRows] = useState<Array<Commit>>([]);
  const [more, setMore] = useState(false);
  const [completed, setCompleted] = useState('');
  const [error, setError] = useState('');
  const [skip, setSkip] = useState(0);
  const root = useRef<HTMLDivElement>(null),
    trigger = useRef<HTMLButtonElement>(null),
    list = useRef<HTMLDivElement>(null);
  const head = repo.latest?.sha;
  const query = JSON.stringify([repo.root, repo.threadId, head, filter, skip]);
  const pending = !!head && completed !== query;
  const close = (focus = false) => {
    setOpen(false);
    setCompleted('');
    setStart(null);
    setFilter('');
    setSkip(0);
    setRows([]);
    setMore(false);
    setError('');
    if (focus) {
      trigger.current?.focus({ preventScroll: true });
    }
  };
  useEffect(() => {
    if (!open) {
      return;
    }
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) {
        close();
      }
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopImmediatePropagation();
        e.preventDefault();
        close(true);
      }
    };
    const blur = () => {
      if (document.activeElement?.tagName === 'IFRAME') {
        close();
      }
    };
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('focusin', outside, true);
    window.addEventListener('keydown', key, true);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('focusin', outside, true);
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('blur', blur);
    };
  }, [open]);
  useEffect(() => {
    if (!open || !head) {
      return;
    }
    let live = true;
    const timer = setTimeout(
      () => {
        request('history', { cwd: repo.root, filter, head, skip, threadId: repo.threadId })
          .then((items) => {
            if (!live) {
              return;
            }
            setRows((existing) => (skip ? [...existing, ...items] : items));
            setMore(items.length === 60);
            setError('');
          })
          .catch(() => {
            if (live) {
              setError('Could not load commits.');
            }
          })
          .finally(() => {
            if (live) {
              setCompleted(query);
            }
          });
      },
      filter && !skip ? 160 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [open, filter, skip, repo.root, repo.threadId, head, query]);
  const pick = (next: ReviewTarget) => {
    close(true);
    onChange(next);
  };
  function select(commit: Commit) {
    if (start === false) {
      setStart(commit);
      return;
    }
    if (start && start.sha !== commit.sha) {
      // The main process resolves temporal order via ancestry, independent of filters and dates.
      pick({ base: start.sha, scope: 'range', sha: commit.sha });
    } else {
      pick({ scope: 'commit', sha: commit.sha });
    }
  }
  const first = rows.findIndex((c) => c.sha === target.base),
    last = rows.findIndex((c) => c.sha === target.sha);
  return (
    <div className="gleamHistory" ref={root}>
      <Button
        aria-expanded={open}
        className="gleamHistoryButton"
        icon={<GitBranchIcon />}
        onClick={() => (open ? close() : setOpen(true))}
        ref={trigger}
        variant="quiet"
      >
        <span>
          {repo.branch} · {label(target)}
        </span>
        <CaretDownIcon size={12} />
      </Button>
      {open && (
        <Card
          aria-label={'Commit history on ' + repo.branch}
          className="gleamCommitMenu"
          role="group"
        >
          <div className="gleamScopes">
            {repo.dirty && (
              <Button
                aria-pressed={start === null && target.scope === 'working'}
                onClick={() => pick({ scope: 'working' })}
                variant="quiet"
              >
                Working tree
              </Button>
            )}
            {repo.threadCommits > 0 && (
              <Button
                aria-pressed={start === null && target.scope === 'thread'}
                onClick={() => pick({ scope: 'thread' })}
                variant="quiet"
              >
                This thread
              </Button>
            )}
            {head && (
              <Button
                aria-pressed={start !== null}
                className="gleamRange"
                onClick={() => setStart(start === null ? false : null)}
                variant="quiet"
              >
                {start === null ? 'Select range' : 'Cancel'}
              </Button>
            )}
          </div>
          <SearchField
            label="Search commits"
            onChange={(next) => {
              setError('');
              setFilter(next);
              setSkip(0);
              setRows([]);
              setMore(false);
              list.current?.scrollTo(0, 0);
            }}
            placeholder="Search commits"
            value={filter}
          />
          <div
            className="gleamCommitRows"
            onScroll={(e) => {
              const node = e.currentTarget;
              if (
                more &&
                !pending &&
                node.scrollHeight - node.clientHeight - node.scrollTop < 180
              ) {
                setSkip(rows.length);
              }
            }}
            ref={list}
          >
            {rows.map((c, i) => {
              const selected =
                start !== null
                  ? start && c.sha === start.sha
                  : target.scope === 'thread'
                    ? c.inThread
                    : target.scope === 'commit'
                      ? target.sha === c.sha
                      : target.scope === 'range' &&
                        first >= 0 &&
                        last >= 0 &&
                        i >= Math.min(first, last) &&
                        i <= Math.max(first, last);
              return (
                <button
                  aria-pressed={!!selected}
                  className="gleamCommit"
                  key={c.sha}
                  onClick={() => select(c)}
                  type="button"
                >
                  {selected ? <CheckIcon size={16} weight="bold" /> : <GitCommitIcon size={16} />}
                  <span>
                    {c.message || c.sha.slice(0, 7)}
                    <small>
                      <code>{c.sha.slice(0, 7)}</code>
                      {shortDate.format(new Date(c.date))}
                      <ChangeCount additions={c.additions ?? 0} deletions={c.deletions ?? 0} />
                      {c.inThread && <Badge>This thread</Badge>}
                    </small>
                  </span>
                </button>
              );
            })}
            {more && !pending && (
              <Button onClick={() => setSkip(rows.length)} variant="quiet">
                Load more
              </Button>
            )}
            {(error || !rows.length) && (
              <p role="status">
                {error ||
                  (pending ? 'Loading commits…' : head ? 'No matching commits' : 'No commits yet')}
              </p>
            )}
          </div>
          <div className="gleamCommitSummary" role="status">
            {start === false
              ? 'Pick the first commit'
              : start
                ? 'Pick the other end of the range'
                : target.scope === 'range'
                  ? target.base?.slice(0, 7) + ' – ' + target.sha?.slice(0, 7)
                  : repo.branch + ' · ' + label(target)}
          </div>
        </Card>
      )}
    </div>
  );
}

const frameOrigin = location.protocol === 'gleam:' ? 'gleam://review' : location.origin;
export function ReviewPanel({ onChange, onClose, repo, repos = [], target, toolbar }: PanelProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  const [result, setResult] = useState<{ error?: string; key: string }>();
  const { base, path, scope, sha } = target;
  const url = scope === 'pull-request' ? target.url : undefined;
  const pr = url && pullRequest(url);
  const [attempt, retry] = useState(0);
  const key = JSON.stringify([
    url ?? repo?.root,
    url ? null : repo?.threadId,
    scope === 'working' || scope === 'thread' ? [repo?.revision, repo?.refreshKey] : null,
    target.scope,
    target.sha,
    target.base,
    target.path,
    attempt,
  ]);
  const pending = result?.key !== key;
  const error = pending ? undefined : result?.error;
  const root = url ? undefined : repo?.root,
    threadId = url ? undefined : repo?.threadId;
  useEffect(() => {
    if (!loaded) {
      return;
    }
    let active = true;
    const content = url
      ? request('pull', { url })
      : root && threadId
        ? request('diff', { cwd: root, target: { base, path, scope, sha }, threadId })
        : null;
    if (!content) {
      return;
    }
    content
      .then((data: ReviewContent) => {
        if (!active) {
          return;
        }
        if (!data?.files.length) {
          setResult({ error: 'No file changes in this comparison.', key });
        } else {
          frame.current?.contentWindow?.postMessage(
            { content: data, path, token: key, type: 'gleam:diff' },
            frameOrigin,
          );
          setResult({ key });
        }
      })
      .catch((error_: unknown) => {
        if (!active) {
          return;
        }
        setResult({
          error: error_ instanceof Error ? error_.message : 'Could not load changes.',
          key,
        });
      });
    return () => {
      active = false;
    };
  }, [root, threadId, key, loaded, base, path, scope, sha, url]);
  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== frameOrigin || event.source !== frame.current?.contentWindow) {
        return;
      }
      if (event.data?.type === 'gleam:review-ready') {
        setLoaded(true);
      }
      if (event.data?.type === 'gleam:close-diff') {
        onClose?.();
      }
    };
    window.addEventListener('message', receive);
    return () => window.removeEventListener('message', receive);
  }, [onClose]);
  const picker =
    pr && url ? (
      <Button
        action={() => window.gleam.open(url)}
        icon={<ArrowSquareOutIcon />}
        size="small"
        title="Open on GitHub"
        variant="quiet"
      >
        {pr.owner}/{pr.repo}#{pr.number}
      </Button>
    ) : (
      repo && (
        <>
          <RepoPicker
            onChange={(r) => onChange({ root: r.root, scope: r.scope, sha: r.latest?.sha })}
            repo={repo}
            repos={repos}
          />
          <History
            key={repo.root}
            onChange={(t) => onChange({ ...t, root: repo.root })}
            repo={repo}
            target={target}
          />
        </>
      )
    );
  return (
    <div className="gleamReview">
      {toolbar ? createPortal(picker, toolbar) : <div className="gleamReviewBar">{picker}</div>}
      <iframe
        allow="clipboard-write"
        ref={frame}
        sandbox="allow-scripts allow-same-origin"
        src={frameOrigin + '/review/frame.html'}
        title="Codiff"
      />
      {(pending || error || (!repo && !url)) && (
        <div className="gleamReviewNotice" role="status">
          {error || 'Opening code review…'}
          {error && <Button onClick={() => retry((n) => n + 1)}>Retry</Button>}
        </div>
      )}
    </div>
  );
}
