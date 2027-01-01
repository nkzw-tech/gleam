import { Button, Disclosure, Holo, Popover, TextShimmer } from '@nkzw/design';
import { Path } from '@nkzw/design/path';
import { ArrowDownIcon } from '@phosphor-icons/react/ArrowDown';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { FolderOpenIcon } from '@phosphor-icons/react/FolderOpen';
import { GitBranchIcon } from '@phosphor-icons/react/GitBranch';
import { GitCommitIcon } from '@phosphor-icons/react/GitCommit';
import { GitDiffIcon } from '@phosphor-icons/react/GitDiff';
import { PlusIcon } from '@phosphor-icons/react/Plus';
import { SidebarSimpleIcon } from '@phosphor-icons/react/SidebarSimple';
import { XIcon } from '@phosphor-icons/react/X';
import { Markdown as Stream } from '@pierre/words/react';
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
  memo,
} from 'react';
import { machineId } from '../agent/machines.ts';
import type { Item } from '../agent/protocol.ts';
import { itemKey, sameItem, selectConversation } from '../agent/workspace.ts';
import { answerText } from '../codex/blocker.ts';
import { pendingBrowserTitle } from '../codex/browser.ts';
import type { Feedback } from '../electron/bridge.ts';
import { NotesPanel } from '../notes/NotesPanel.tsx';
import {
  ChangesCard,
  ReviewPanel,
  RepoPicker,
  useRepos,
  type Repo,
  type ReviewTarget,
} from '../review/index.tsx';
import { Activity, Pictures, ProblemDetails } from './Activity.tsx';
import { Agents } from './AgentViews.tsx';
import { ArtifactCard } from './ArtifactCard.tsx';
import { openArtifact, visualParts } from './artifacts.ts';
import { useChatLinks } from './ChatLinks.tsx';
import { ChatMarkdown } from './ChatMarkdown.tsx';
import { Composer } from './Composer.tsx';
import { owningMachine, thisMachine } from './destinations.ts';
import { MessageOutline } from './MessageOutline.tsx';
import { Questions } from './Questions.tsx';
import { addReference, noteReference, replyLabel, type Reference } from './references.ts';
import { ReplyMenu, trackReplyProximity } from './ReplyMenu.tsx';
import { ReviewHeader } from './ReviewHeader.tsx';
import { shortcutLabel } from './shortcuts.ts';
import type { Navigation } from './Sidebar.tsx';
import {
  attempt,
  history,
  load,
  foldersFor,
  isUnread,
  toggleNotes,
  reportError,
  updateThread,
  useWorkspace,
  useConversation,
  useRequests,
  type Review,
} from './state.ts';
import { transition } from './transition.ts';
import { Icon, Title } from './UI.tsx';

function AddApp({ thread, url }: { thread: string; url: string }) {
  const [state, setState] = useState<'hidden' | 'ready' | 'adding' | 'added'>('hidden');
  useEffect(() => {
    void window.gleam.mobileRelay().then(({ installed }) => {
      if (installed) {
        setState('ready');
      }
    }, reportError);
  }, []);
  if (state === 'hidden') {
    return null;
  }
  return (
    <Icon
      disabled={state !== 'ready'}
      icon={state === 'added' ? <CheckIcon /> : <PlusIcon />}
      label={state === 'added' ? 'Added to Apps' : 'Add to Apps'}
      onClick={() => {
        setState('adding');
        void window.gleam.addApp(url, thread).then(
          () => setState('added'),
          (error) => {
            setState('ready');
            reportError(error);
          },
        );
      }}
    />
  );
}

function Repository({
  choose,
  folders,
  remote,
  repos,
}: {
  choose: (target: ReviewTarget) => void;
  folders: Array<string>;
  remote: boolean;
  repos: Array<Repo>;
}) {
  const [open, toggle] = useState(false);
  const [selected, select] = useState('');
  const repo =
    repos.find((r) => r.root === selected) ?? repos.find((r) => r.files.length) ?? repos[0];
  function go(target: ReviewTarget) {
    toggle(false);
    choose({ ...target, root: repo?.root });
  }
  return (
    <Popover
      align="end"
      className="repoDetails"
      label="Repository details"
      onOpenChange={toggle}
      open={open}
      trigger={
        <button aria-label="Repository details" className="flat repoTrigger" type="button">
          <GitBranchIcon size={16} />
          <span>{repo?.branch ?? 'Folders'}</span>
          <CaretDownIcon size={11} />
        </button>
      }
    >
      <div className="checkoutList">
        {folders.map((path) => (
          <button
            className="flat row"
            key={path}
            onClick={() => {
              attempt(remote ? navigator.clipboard.writeText(path) : window.gleam.open(path));
              toggle(false);
            }}
            title={path}
            type="button"
          >
            <FolderOpenIcon />
            {folders.length > 1 ? (
              <Path focusable={false} path={path} />
            ) : (
              <strong>{path.split(/[\\/]/).at(-1)}</strong>
            )}
            <i />
            {remote ? 'Copy path' : 'Open'}
            {!remote && <ArrowSquareOutIcon />}
          </button>
        ))}
      </div>
      {repo && (
        <>
          <RepoPicker onChange={(r) => select(r.root)} repo={repo} repos={repos} />
          <div className="row">
            <GitBranchIcon />
            <span>{repo.branch}</span>
            <i />
            <small>{repo.upstream}</small>
          </div>
          {(repo.dirty || repo.threadCommits > 0) && (
            <button className="flat row" onClick={() => go({ scope: repo.scope })} type="button">
              <GitDiffIcon />
              {repo.dirty ? 'Working changes' : 'Review thread commits'}
              <i />
              <CaretRightIcon />
            </button>
          )}
          {repo.latest && (
            <button
              className="flat lastCommit"
              onClick={() => go({ scope: 'commit', sha: repo.latest!.sha })}
              title={repo.latest.message}
              type="button"
            >
              <GitCommitIcon />
              Latest commit
              <CaretRightIcon />
              <small>{repo.latest.message}</small>
            </button>
          )}
        </>
      )}
    </Popover>
  );
}
type Previews = ReadonlyMap<string, NonNullable<Item['previewHint']>>;
const Bubble = memo(function Bubble({
  cwd,
  item,
  previews,
  streaming,
  threadId,
}: {
  cwd: string;
  item: Item;
  previews?: Previews;
  streaming: boolean;
  threadId: string;
}) {
  return (
    <div className={item.type === 'user' ? 'mine' : 'prose'} data-phase={item.phase}>
      {item.pictures && <Pictures item={item} threadId={threadId} />}
      {streaming ? (
        <Stream className="nkzw-markdown" controls={false} math={false} mode="streaming">
          {item.text}
        </Stream>
      ) : (
        <ChatMarkdown
          charts={item.type === 'assistant'}
          cwd={cwd}
          headingOffset={2}
          previews={previews}
        >
          {item.text}
        </ChatMarkdown>
      )}
    </div>
  );
});
function rows(items: ReadonlyArray<Item>) {
  const result: Array<{ activities?: Array<Item>; item: Item; previews?: Previews }> = [];
  let previews: Previews | undefined;
  for (const item of items) {
    if (item.type === 'agent') {
      continue;
    }
    if (item.type === 'activity') {
      if (item.previewHint) {
        previews = new Map(previews).set(item.previewHint.port, item.previewHint);
      }
      const last = result.at(-1);
      if (
        last?.activities &&
        !item.standalone &&
        !last.item.standalone &&
        !item.problem &&
        !last.item.problem &&
        last.item.turnId === item.turnId
      ) {
        last.activities.push(item);
      } else {
        result.push({ activities: [item], item });
      }
    } else if (item.text || item.pictures) {
      result.push({
        item,
        previews: item.type === 'assistant' || item.text.includes('://') ? previews : undefined,
      });
    }
  }
  return result;
}
// A new item replaces the transcript, while streamed text replaces only the live reply.
// A position belongs to that snapshot, never to a later reply in the same thread.
type ReadingPosition = { message?: string; offset: number; top: number };
const positions = new WeakMap<Array<Item> | Item, ReadingPosition>();

function readingPosition(el: HTMLDivElement): ReadingPosition {
  const edge = el.getBoundingClientRect().top;
  const message = Array.from(el.querySelectorAll<HTMLElement>('[data-message-id]')).find(
    (node) => node.getBoundingClientRect().bottom > edge,
  );
  return {
    message: message?.dataset.messageId,
    offset: message ? message.getBoundingClientRect().top - edge : 0,
    top: el.scrollTop,
  };
}

export function Conversation({
  nav,
  sidebar,
  threadId,
}: {
  nav: Navigation;
  sidebar: boolean;
  threadId: string;
}) {
  const { chat, live } = useConversation(threadId);
  const requests = useRequests();
  const data = useWorkspace();
  const { artifacts, machines, preferences: p, visualizations } = data;
  const { id, review } = chat;
  const machine = machineId(id);
  const remote = !!machine;
  const notes = chat.notes;
  const items = useMemo<Array<Item>>(
    () =>
      chat.sending.length
        ? [
            ...chat.items,
            ...chat.sending
              .filter((m) => !m.queued)
              .map((m) => ({
                id: m.key,
                text: m.text,
                turnId: m.turnId ?? m.key,
                type: 'user' as const,
              })),
          ]
        : chat.items,
    [chat.items, chat.sending],
  );
  const folders = [...new Set([chat.cwd, ...(foldersFor(chat) ?? [])].filter(Boolean))];
  const repos = useRepos(folders, id, chat.revision);
  const repo = repos.find((r) => r.files.length) ?? repos.find((r) => r.latest) ?? repos[0];
  const selectedRoot = review?.kind === 'code' ? review.target.root : undefined;
  const selectedRepo = selectedRoot ? repos.find((r) => r.root === selectedRoot) : repo;
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const { references } = chat;
  function attach(reference: Reference) {
    updateThread(id, { references: addReference(references, reference) });
  }
  const [feedback, setFeedback] = useState<Feedback>();
  const openMockups = new Set(chat.mockups?.map((m) => 'mockup:' + m.itemId + ':' + m.path));
  const [above, setAbove] = useState(false);
  const count = chat.visibleCount ?? 60;
  const scroll = useRef<HTMLDivElement>(null);
  const tracking = useRef(true);
  const pinnedTop = useRef(0);
  const pinnedHeight = useRef(0);
  const snapshot = live ?? chat.items;
  const transcript = useRef(snapshot);
  const reading = useRef<ReadingPosition | undefined>(undefined);
  useLayoutEffect(() => {
    transcript.current = snapshot;
  }, [snapshot]);
  const {
    agents,
    items: visibleItems,
    requests: [question],
    waiting,
  } = useMemo(
    () => selectConversation(chat, items, requests, chat.agents),
    [chat, items, requests],
  );
  const groups = useMemo(() => rows(visibleItems), [visibleItems]);
  const lastPrompt = groups.findLastIndex(({ item }) => item.type === 'user');
  const prompt = groups[lastPrompt]?.item.text ?? '';
  const work = /\b(mock[ -]?ups?|design variants)\b/i.test(prompt)
    ? 'Preparing mockups…'
    : /\breports?\b/i.test(prompt)
      ? 'Preparing a report…'
      : null;
  const pending = chat.active || chat.pending;

  function follow() {
    reading.current = undefined;
    setAbove(false);
    tracking.current = true;
    scrollToBottom();
  }
  function scrollToBottom() {
    const el = scroll.current;
    if (el) {
      el.scrollTop = el.scrollHeight;
      pinnedTop.current = el.scrollTop;
      pinnedHeight.current = el.scrollHeight - el.clientHeight;
    }
  }
  // Restore before the outline measures. Reapply the message offset when
  // previews above it finish loading, until the reader moves elsewhere.
  const restoreScroll = useCallback((el: HTMLDivElement | null) => {
    scroll.current = el;
    if (!el) {
      return;
    }
    reading.current = positions.get(transcript.current);
    tracking.current = !reading.current;
    const align = () => {
      const saved = reading.current;
      if (tracking.current) {
        scrollToBottom();
      } else if (saved && el.scrollTop === pinnedTop.current) {
        const anchor =
          saved.message &&
          el.querySelector<HTMLElement>(`[data-message-id="${CSS.escape(saved.message)}"]`);
        el.scrollTop = anchor
          ? el.scrollTop +
            anchor.getBoundingClientRect().top -
            el.getBoundingClientRect().top -
            saved.offset
          : saved.top;
        pinnedTop.current = el.scrollTop;
        setAbove(el.scrollHeight - el.clientHeight - el.scrollTop >= 40);
      }
    };
    align();
    const observer = new ResizeObserver(align);
    observer.observe(el.firstElementChild!);
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (!tracking.current) {
        positions.set(transcript.current, reading.current ?? readingPosition(el));
      } else {
        positions.delete(transcript.current);
      }
      scroll.current = null;
    };
  }, []);
  // The composer can shrink and the new message can arrive in the same frame.
  // Pin the new row before the browser delivers the scroll event from that resize.
  const latest = groups.at(-1)?.item.id;
  useLayoutEffect(() => {
    if (tracking.current) {
      scrollToBottom();
    }
  }, [latest, pending]);
  const { changeCard } = chat;
  const revisions = repos
    .filter((r) => r.files.length)
    .map((r) => r.revision)
    .sort();
  const summary = revisions.length ? revisions.join(':') : undefined;
  useEffect(() => {
    if (!repo || !chat.loaded || pending || changeCard?.revision === summary) {
      return;
    }
    if (!summary) {
      updateThread(id, { changeCard: undefined });
    } else if (latest) {
      updateThread(id, { changeCard: { after: latest, revision: summary } });
    }
  }, [id, repo, chat.loaded, pending, changeCard, latest, summary]);
  const messageId = chat.jumpToMessage;
  const requested = chat.jumpToMockup;
  const marker = requested && 'mockup:' + requested.itemId + ':' + requested.path;
  const [manualTarget, setTarget] = useState<string>();
  const target =
    messageId && groups.slice(-count).some(({ item }) => item.id === messageId)
      ? messageId
      : marker && openMockups.has(marker)
        ? marker
        : manualTarget;
  const fetching = useRef<string | undefined>(undefined);
  useEffect(() => {
    const itemId = messageId ?? requested?.itemId;
    if (!itemId || !chat.loaded || chat.loading) {
      return;
    }
    const index = groups.findIndex(({ item }) => item.id === itemId);
    if (index < 0 && chat.cursor) {
      if (fetching.current === itemId) {
        return;
      }
      fetching.current = itemId;
      attempt(
        history(chat, itemId)
          .catch((error) => {
            updateThread(id, { jumpToMessage: undefined, jumpToMockup: undefined });
            throw error;
          })
          .finally(() => {
            fetching.current = undefined;
          }),
      );
    } else if (
      index < 0 ||
      (!messageId && !chat.mockups?.some((m) => m.path === requested?.path))
    ) {
      updateThread(id, { jumpToMessage: undefined, jumpToMockup: undefined });
    } else if (groups.length - index > count) {
      updateThread(id, { visibleCount: groups.length - index });
    }
  }, [chat, groups, requested, id, count, messageId]);
  useLayoutEffect(() => {
    if (!target) {
      return;
    }
    const el = scroll.current!;
    const message = el.querySelector<HTMLElement>(
      `[data-${messageId ? 'message' : 'prompt'}-id="${CSS.escape(target)}"]`,
    );
    if (message) {
      reading.current = undefined;
      tracking.current = false;
      el.scrollTop += message.getBoundingClientRect().top - el.getBoundingClientRect().top - 16;
      tracking.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 10;
      setAbove(!tracking.current);
    }
    if (target === marker || target === messageId) {
      updateThread(id, { jumpToMessage: undefined, jumpToMockup: undefined });
    }
    setTarget(undefined);
  }, [target, marker, id, messageId]);
  function jump(promptId: string) {
    if (openMockups.has(promptId)) {
      setTarget(promptId);
    } else {
      // Resolve the anchor after Fate has committed both history and visibleCount.
      updateThread(id, { jumpToMessage: promptId });
    }
  }
  const loadingOlder = useRef(false);
  const loadOlder = useEffectEvent(async () => {
    const el = scroll.current;
    if (
      !el ||
      !el.clientHeight ||
      el.scrollTop > 100 ||
      loadingOlder.current ||
      !chat.loaded ||
      chat.loading ||
      messageId ||
      requested ||
      target ||
      (groups.length <= count && !chat.cursor)
    ) {
      return;
    }
    // Capture the current reader position when the page arrives. They may
    // have kept scrolling while Codex was fetching it.
    function anchor() {
      if (el && scroll.current === el && el.scrollHeight - el.clientHeight - el.scrollTop >= 40) {
        tracking.current = false;
        reading.current = readingPosition(el);
        pinnedTop.current = el.scrollTop;
      }
    }
    loadingOlder.current = true;
    try {
      if (groups.length <= count) {
        await history(chat, undefined, anchor);
      } else {
        anchor();
      }
      if (scroll.current === el) {
        updateThread(id, { visibleCount: count + 60 });
      }
    } finally {
      loadingOlder.current = false;
    }
  });
  useEffect(() => {
    const el = scroll.current;
    if (!el) {
      return;
    }
    const check = () => void loadOlder().catch(reportError);
    el.addEventListener('scroll', check);
    const observer = new ResizeObserver(check);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', check);
    };
  }, [chat.cursor, chat.loaded, chat.loading, count]);
  const expand = useCallback(
    (view: Review) => transition(() => updateThread(id, { resume: view, review: view }), 'review'),
    [id],
  );
  function code(target: ReviewTarget) {
    expand({ kind: 'code', target });
  }
  const back = useCallback(
    () => transition(() => updateThread(id, { review: undefined }), 'review'),
    [id],
  );
  const togglePanel = useCallback(() => toggleNotes({ id, notes }), [id, notes]);
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (
        e.key !== 'Escape' ||
        e.defaultPrevented ||
        document.querySelector(
          '[role=dialog],[role=menu],.nkzw-popup,.threadNameEdit,[aria-activedescendant]',
        )
      ) {
        return;
      }
      if (references?.length) {
        updateThread(id, {
          references: references.length > 1 ? references.slice(0, -1) : undefined,
        });
      } else if (review) {
        back();
      } else if (notes) {
        attempt(togglePanel());
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [id, notes, review, references, togglePanel, back]);
  useEffect(() => {
    if (chat.loaded && !chat.loading && !chat.pending && chat.active && !chat.streaming) {
      const timer = setTimeout(() => attempt(load(id, true)), 3500);
      return () => clearTimeout(timer);
    }
  }, [chat.loaded, chat.pending, chat.active, chat.streaming, chat.loading, id]);
  const offer = useCallback(
    (value: Feedback) =>
      setFeedback((prev) => {
        if (prev && prev.version >= value.version) {
          return prev;
        }
        if (!value.count && !value.comments) {
          return prev?.path === value.path ? undefined : prev;
        }
        return value;
      }),
    [],
  );
  const roots = remote
    ? (machines?.find((m) => m.id === machine)?.reviewRoots ?? [])
    : [artifacts, visualizations];
  const { collapseImage, handlers, imageExpanded, images, overlay } = useChatLinks(
    chat.cwd,
    roots,
    code,
    remote
      ? (path) => {
          for (const repo of repos) {
            const file = repo.files.find((f) => repo.root + '/' + f.path === path);
            if (file) {
              return { path: file.path, root: repo.root, scope: repo.scope };
            }
            const committed = repo.threadFiles.find((f) => repo.root + '/' + f.path === path);
            if (committed) {
              return { path: committed.path, root: repo.root, scope: 'thread' };
            }
          }
        }
      : undefined,
    id,
  );
  const empty = chat.loaded && !items.length && !pending;
  const preview = review?.kind === 'page' ? review : null;
  return (
    <div className="threadRoot" data-note={notes}>
      <main className="chat" data-full={!!review || imageExpanded}>
        {!imageExpanded && !review && (
          <header className="row top">
            {!sidebar && (
              <Icon icon={<SidebarSimpleIcon />} label="Show projects" onClick={nav.toggle} />
            )}
            <Title
              action={(key) => nav.action(chat, key)}
              context={chat.insight?.context}
              device={
                machines?.length
                  ? remote
                    ? owningMachine(machines, id)
                    : thisMachine(data)
                  : undefined
              }
              name={chat.title}
              shortcuts={p.shortcuts}
              unread={isUnread(chat)}
            />
            <i />
            {!!agents.size && (
              <Agents
                agents={[...agents.values()]}
                onAsk={(agent) =>
                  attach({
                    id: 'agent:' + agent.id,
                    label: agent.name,
                    text:
                      'Agent ' +
                      agent.name +
                      ' (' +
                      agent.id +
                      ') ' +
                      (agent.message ?? '').slice(0, 6000),
                  })
                }
              />
            )}
            {!!folders.length && (
              <Repository choose={code} folders={folders} remote={remote} repos={repos} />
            )}
            {chat.resume ? (
              <Button onClick={() => expand(chat.resume!)} variant="quiet">
                Resume review
              </Button>
            ) : repo && (repo.latest || repo.dirty) ? (
              <Icon
                icon={<GitDiffIcon />}
                label="Review code"
                onClick={() => code({ root: repo.root, scope: repo.scope, sha: repo.latest?.sha })}
              />
            ) : null}
          </header>
        )}
        <div className="transcript">
          <div
            className="scroll"
            data-following={!above}
            {...handlers}
            onScroll={(e) => {
              const el = e.currentTarget;
              // Chromium can clamp scrollTop when a preview shrinks and dispatch
              // that scroll after it grows again, before ResizeObserver runs.
              const bottom = el.scrollHeight - el.clientHeight;
              if (tracking.current && bottom !== pinnedHeight.current) {
                scrollToBottom();
                return;
              }
              if ((tracking.current || reading.current) && el.scrollTop === pinnedTop.current) {
                return;
              }
              reading.current = undefined;
              tracking.current = bottom - el.scrollTop < 40;
              if (tracking.current) {
                pinnedHeight.current = bottom;
                pinnedTop.current = el.scrollTop;
              }
              setAbove(!tracking.current);
            }}
            ref={restoreScroll}
          >
            <div className="messages">
              {empty && (
                <div className="empty">
                  <Holo>Think, Explore, Review</Holo>
                </div>
              )}
              {groups
                .slice(-count)
                .map(({ activities, item: storedItem, previews }, index, all) => {
                  const item = live && sameItem(storedItem, live) ? live : storedItem;
                  const streaming =
                    !!pending && index === all.length - 1 && item.type === 'assistant';
                  if (streaming && pendingBrowserTitle(item)) {
                    return null;
                  }
                  const text = streaming ? answerText(item.text, item.phase, true) : item.text;
                  if (streaming && !text && !item.pictures?.length) {
                    return null;
                  }
                  const parts =
                    item.type === 'assistant' &&
                    (!remote || !streaming || !live) &&
                    text.includes('](')
                      ? visualParts(text, roots)
                      : [text];
                  return (
                    <Fragment key={itemKey(item)}>
                      {activities ? (
                        activities[0].problem ? (
                          <ProblemDetails
                            problem={activities[0].problem}
                            text={activities[0].text}
                            threadId={id}
                          />
                        ) : (
                          <Activity
                            active={!!chat.active && (!chat.turnId || chat.turnId === item.turnId)}
                            items={activities}
                            threadId={id}
                          />
                        )
                      ) : (
                        <div
                          className={item.type === 'user' ? 'message userMessage' : 'message'}
                          data-message-id={item.id}
                          data-prompt-id={item.type === 'user' ? item.id : undefined}
                          onPointerMove={
                            item.type === 'assistant' && !streaming
                              ? trackReplyProximity
                              : undefined
                          }
                        >
                          {parts.map((link, part) =>
                            typeof link === 'string' ? (
                              <Bubble
                                cwd={remote ? '' : chat.cwd}
                                item={
                                  link === item.text
                                    ? item
                                    : {
                                        ...item,
                                        pictures: part === 0 ? item.pictures : undefined,
                                        text: link,
                                      }
                                }
                                key={part}
                                previews={previews}
                                streaming={streaming}
                                threadId={id}
                              />
                            ) : (
                              <ArtifactCard
                                chat={chat}
                                earlier={index + groups.length - all.length < lastPrompt}
                                expand={expand}
                                feedback={offer}
                                itemId={item.id}
                                key={link.path}
                                link={link}
                                marker={`mockup:${item.id}:${link.path}`}
                                prefs={p}
                              />
                            ),
                          )}
                          {item.type === 'assistant' && !streaming && (
                            <ReplyMenu
                              onAsk={() =>
                                attach({
                                  id: 'reply:' + item.id,
                                  label: replyLabel(item.text),
                                  text: 'Regarding this earlier reply: ' + item.text.slice(0, 6000),
                                })
                              }
                              onBranch={
                                item.turnId &&
                                !(
                                  pending &&
                                  item.turnId === (chat.turnId ?? all.at(-1)?.item.turnId)
                                )
                                  ? () => nav.action(chat, 'branch', item.turnId)
                                  : undefined
                              }
                              text={item.text}
                            />
                          )}
                        </div>
                      )}
                      {changeCard?.after === item.id && changeCard.revision === summary && (
                        <ChangesCard
                          key={summary}
                          onDismiss={() =>
                            updateThread(id, { changeCard: { ...changeCard, after: null } })
                          }
                          onOpen={code}
                          repos={repos}
                        />
                      )}
                    </Fragment>
                  );
                })}
              {chat.insight?.notice && (
                <Disclosure
                  caret="end"
                  className="activity"
                  key={chat.insight.notice}
                  title="Agent notice"
                >
                  {chat.insight.notice}
                </Disclosure>
              )}
              {(!question || question.nonBlocking) &&
                !chat.insight?.compacting &&
                (chat.active || chat.loading) && (
                  <div
                    className="thinking"
                    data-opening={(!chat.loaded && !items.length && chat.loading) || undefined}
                    role="status"
                  >
                    {waiting ? (
                      waiting === 'approval' ? (
                        'Waiting for approval in another client'
                      ) : (
                        'Waiting for input in another client'
                      )
                    ) : (
                      <TextShimmer variant={work && !chat.loading ? 'pearl' : 'silver'}>
                        {chat.loading && !chat.loaded
                          ? 'Opening chat…'
                          : (chat.insight?.retry ?? work ?? 'Working…')}
                      </TextShimmer>
                    )}
                  </div>
                )}
            </div>
          </div>
          {images}
          {overlay}
          {chat.loaded && (
            <MessageOutline
              cursor={chat.cursor}
              following={!above}
              items={items}
              onChange={jump}
              openMockups={openMockups}
              outline={chat.outline}
              roots={roots}
              scroll={scroll}
              threadId={id}
            />
          )}
        </div>
        {!imageExpanded && !review && above && (
          <Icon
            className="follow"
            icon={<ArrowDownIcon />}
            label="Return to latest"
            onClick={follow}
          />
        )}
        {review && (
          <div className="reviewShell">
            <ReviewHeader back={back}>
              {preview && (
                <>
                  <strong>{preview.label}</strong>
                  <i />
                  <AddApp key={preview.page.url} thread={id} url={preview.page.url} />
                  <Icon
                    icon={<ArrowSquareOutIcon />}
                    label="Open in browser"
                    onClick={() => attempt(openArtifact(preview.page.path, id))}
                  />
                </>
              )}
              {review.kind === 'code' && <div className="reviewToolbar" ref={setToolbar} />}
            </ReviewHeader>
            {review.kind === 'code' && (
              <ReviewPanel
                onChange={code}
                onClose={back}
                repo={selectedRepo ?? null}
                repos={repos}
                target={review.target}
                toolbar={toolbar}
              />
            )}
          </div>
        )}
        {chat.error && (
          <div className="error row" role="alert">
            {chat.error}
            <i />
            <Button onClick={() => attempt(load(id, true))} variant="quiet">
              Retry
            </Button>
            <Icon
              icon={<XIcon />}
              label="Dismiss"
              onClick={() => updateThread(id, { error: undefined })}
            />
          </div>
        )}
        <Composer
          chat={chat}
          clear={() => setFeedback(undefined)}
          collapseImage={collapseImage}
          feedback={
            chat.resolvedMockups?.some(
              (m) => m.path.replace(/\.html?$/i, '.decisions.json') === feedback?.path,
            )
              ? undefined
              : feedback
          }
          follow={follow}
          imageExpanded={imageExpanded}
          select={nav.select}
        >
          {question && (
            <Questions
              agent={
                agents.get(question.threadId)?.name ??
                (question.threadId !== id ? 'Subagent' : undefined)
              }
              key={question.id}
              request={question}
            />
          )}
        </Composer>
      </main>
      {notes && (
        <NotesPanel
          onAttach={(note) => {
            attach(noteReference(note));
            if (innerWidth < 730) {
              attempt(togglePanel());
            }
          }}
          onClose={() => attempt(togglePanel())}
          showExtensions={p.extensions}
          threadId={id}
        />
      )}
      <Icon
        className="notesToggle"
        icon={<SidebarSimpleIcon mirrored />}
        label={notes ? 'Hide notes' : 'Open notes'}
        onClick={() => attempt(togglePanel())}
        title={[notes ? 'Hide notes' : 'Open notes', shortcutLabel(p.shortcuts, 'notes')]
          .filter(Boolean)
          .join(' · ')}
      />
    </div>
  );
}
