import { Popover } from '@base-ui/react/popover';
import {
  Badge,
  Button,
  Dialog,
  DropdownMenu,
  SearchField,
  SegmentedControl,
  TextField,
  TextShimmer,
  Tooltip,
  useSearch,
} from '@nkzw/design';
import { Path } from '@nkzw/design/path';
import { ArchiveIcon } from '@phosphor-icons/react/Archive';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CaretUpIcon } from '@phosphor-icons/react/CaretUp';
import { ChatsIcon } from '@phosphor-icons/react/Chats';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { CircleNotchIcon } from '@phosphor-icons/react/CircleNotch';
import { FolderIcon } from '@phosphor-icons/react/Folder';
import { FolderMinusIcon } from '@phosphor-icons/react/FolderMinus';
import { FolderPlusIcon } from '@phosphor-icons/react/FolderPlus';
import { FoldersIcon } from '@phosphor-icons/react/Folders';
import { GearSixIcon } from '@phosphor-icons/react/GearSix';
import { ImageIcon } from '@phosphor-icons/react/Image';
import { NotePencilIcon } from '@phosphor-icons/react/NotePencil';
import { SidebarSimpleIcon } from '@phosphor-icons/react/SidebarSimple';
import { XIcon } from '@phosphor-icons/react/X';
import {
  Fragment,
  lazy,
  Suspense,
  useState,
  useRef,
  useEffect,
  useLayoutEffect,
  type MouseEvent,
  type KeyboardEvent,
} from 'react';
import { machineId } from '../agent/machines.ts';
import { needsReply, questionTargets } from '../agent/workspace.ts';
import { Wordmark } from './Brand.tsx';
import { ChatFilters, matchesFilter, type ChatFilter } from './ChatFilters.tsx';
import { includesProject, owningMachine, thisMachine, unavailable } from './destinations.ts';
import { DeviceIcon } from './MachineIcon.tsx';
import { isClaude, newChatChoices, newChatModel } from './models.ts';
import { ungrouped } from './projects.ts';
import { ResizableSidebar } from './ResizableSidebar.tsx';
import { shortcutLabel } from './shortcuts.ts';
import {
  attempt,
  isUnread,
  workingOn,
  rpc,
  fromThread,
  includeThread,
  moreThreads,
  move,
  projectFor,
  rename,
  reorderProject,
  reportError,
  resolveReview,
  save,
  setCollapsed,
  stored,
  upsert,
  useDirectory,
  useRequests,
  useLimits,
  useWorkspace,
  useWindow,
  type ChatSummary as Chat,
  type Project,
} from './state.ts';
import { Excerpt, useThreadSearch } from './ThreadSearch.tsx';
import { chatItems, Icon, Swatches } from './UI.tsx';
import { UsageRing } from './UsageRing.tsx';

const ProjectIcons = lazy(() => import('./ProjectIcons.tsx'));
const icons = new Map<string, Promise<string | null>>();
export function Mark({ auto = true, project: p }: { auto?: boolean; project: Project }) {
  const path = machineId(p.id) ? undefined : p.folders[0];
  const [image, setImage] = useState<string | null>(null);
  useEffect(() => {
    if (!path || p.icon || !auto) {
      return;
    }
    let live = true;
    if (!icons.has(path)) {
      icons.set(
        path,
        window.gleam.icon(path).catch(() => null),
      );
    }
    void icons.get(path)?.then((icon) => {
      if (live) {
        setImage(icon);
      }
    });
    return () => {
      live = false;
    };
  }, [path, p.icon, auto]);
  const Default = p.id === ungrouped ? ChatsIcon : FolderIcon;
  const src = p.icon?.startsWith('data:image/') ? p.icon : auto && !p.icon && image;
  const fallback = <Default weight="duotone" />;
  return (
    <span aria-hidden className="markBox" data-nkzw-accent={p.tint}>
      {src ? (
        <img alt="" draggable={false} src={src} />
      ) : p.icon && p.icon !== 'Folder' ? (
        <Suspense fallback={fallback}>
          <ProjectIcons name={p.icon} />
        </Suspense>
      ) : (
        fallback
      )}
    </span>
  );
}
function Rename({ nav, thread }: { nav: Navigation; thread: Chat }) {
  const { change, state } = useWindow();
  const ref = useRef<HTMLInputElement>(null),
    done = useRef(false);
  useLayoutEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest' });
    ref.current?.focus({ preventScroll: true });
    ref.current?.select();
  }, []);
  function end(key?: string) {
    if (done.current) {
      return;
    }
    done.current = true;
    const title = ref.current?.value.trim();
    change({ editing: '', editingTitle: '' });
    if (key !== 'Escape' && title && title !== thread.title) {
      attempt(rename(thread, title));
    }
    if (key === 'Enter') {
      nav.select(thread.id);
    }
  }
  return (
    <input
      aria-label="Chat name"
      autoComplete="off"
      className="threadNameEdit"
      defaultValue={state.editingTitle}
      onBlur={() => end()}
      onKeyDown={(e) => {
        if (!e.nativeEvent.isComposing && ['Enter', 'Escape'].includes(e.key)) {
          e.preventDefault();
          e.stopPropagation();
          end(e.key);
        }
      }}
      ref={ref}
    />
  );
}
type Edit = { kind: 'create' | 'folders' | 'icon' | 'remove'; project: Project };
export const blank = (): Project => ({ folders: [], id: crypto.randomUUID(), name: '' });
export function ProjectDialog({
  close,
  created,
  edit,
}: {
  close: () => void;
  created: Navigation['newChat'];
  edit: Edit;
}) {
  const { models, preferences } = useWorkspace();
  const choices = newChatChoices(models, preferences);
  const [model, chooseModel] = useState<string>();
  const [p, update] = useState(edit.project);
  const [error, setError] = useState('');
  const { kind } = edit;
  const folders = kind === 'create' || kind === 'folders';
  async function choose() {
    const paths = await window.gleam.folder(true);
    if (paths.length) {
      update({
        ...p,
        folders: [...new Set([...p.folders, ...paths])],
        name: p.name || paths[0].split(/[\\/]/).at(-1) || paths[0],
      });
    }
  }
  return (
    <Dialog
      action={() => {
        if (folders && (!p.folders.length || !p.name.trim())) {
          setError('Choose a folder and a project name.');
          return false;
        }
        const next = { ...p, name: p.name.trim(), removed: kind === 'remove' };
        upsert(next);
        if (kind === 'create') {
          created(next, model);
        }
        close();
      }}
      confirmLabel={kind === 'create' ? 'Create project' : kind === 'remove' ? 'Remove' : 'Done'}
      onOpenChange={(v) => {
        if (!v) {
          close();
        }
      }}
      open
      size={kind === 'icon' ? 'default' : 'small'}
      title={
        kind === 'create'
          ? 'New project'
          : kind === 'folders'
            ? 'Default folders'
            : kind === 'icon'
              ? 'Project icon'
              : 'Remove ' + p.name + '?'
      }
      tone={kind === 'remove' ? 'danger' : 'neutral'}
    >
      {kind === 'remove' ? (
        <p>
          {models.some((m) => isClaude(m.id))
            ? 'Keep its chats and restore the project from Settings.'
            : 'Keep its chats in Codex and restore the project from Settings.'}
        </p>
      ) : folders ? (
        <>
          {kind === 'create' && (
            <TextField
              aria-label="Project name"
              onChange={(e) => update({ ...p, name: e.target.value })}
              placeholder="Project name"
              value={p.name}
            />
          )}
          <div className="folderList">
            {p.folders.map((f) => (
              <div className="row" key={f}>
                <Path path={f} shortening="middle-ellipsis" />
                <i />
                <Icon
                  icon={<XIcon />}
                  label={'Remove ' + f}
                  onClick={() => update({ ...p, folders: p.folders.filter((x) => x !== f) })}
                />
              </div>
            ))}
          </div>
          <Button action={choose} icon={<FoldersIcon />}>
            Choose folders
          </Button>
          {kind === 'create' && choices && (
            <div className="row">
              First chat
              <i />
              <SegmentedControl
                label="First chat"
                onChange={chooseModel}
                options={choices}
                value={model ?? newChatModel(models, preferences) ?? choices[0].value}
              />
            </div>
          )}
          {error && <div role="alert">{error}</div>}
        </>
      ) : (
        <>
          <div className="row iconPreview">
            <Mark project={p} />
            <strong>{p.name}</strong>
            <Swatches
              label="Project accent"
              onChange={(tint) => update({ ...p, tint })}
              value={p.tint ?? 'blue'}
            />
          </div>
          <Suspense fallback={<div className="iconLoading" />}>
            <ProjectIcons
              onChange={(icon) => update({ ...p, icon })}
              selected={p.icon}
              tint={p.tint}
            />
          </Suspense>
          <div className="row">
            <Button onClick={() => update({ ...p, icon: undefined })}>Automatic</Button>
            <Button
              action={async () => {
                const icon = await window.gleam.image();
                if (icon) {
                  update({ ...p, icon });
                }
              }}
            >
              Choose image
            </Button>
          </div>
        </>
      )}
    </Dialog>
  );
}
export type Navigation = {
  action: (t: Chat, key: string, lastTurnId?: string) => void;
  edit: (value: Edit) => void;
  mockup: (id: string, path?: string) => void;
  newChat: (p: Project, model?: string) => void;
  select: (id: string, origin?: Chat, message?: string) => void;
  startChat: (project: Project, anchor: DOMRect, forceChoice?: boolean) => void;
  toggle: () => void;
};
const actions = [
  { icon: <FoldersIcon />, label: 'Default folders', value: 'folders' },
  { icon: <ImageIcon />, label: 'Change icon', value: 'icon' },
  { icon: <FolderMinusIcon />, label: 'Remove project', tone: 'danger', value: 'remove' },
];
const threadLimit = 5;

function projectRows(chats: Array<Chat>, limit: number, active: string, editing: string) {
  if (chats.length <= limit) {
    return { overflow: [], visible: chats };
  }
  // Keep the selection and inline rename in their original order within the limit.
  const keep = (t: Chat) => t.id === active || t.id === editing;
  let remaining = limit - chats.filter(keep).length;
  const visible: Array<Chat> = [];
  const overflow: Array<Chat> = [];
  for (const chat of chats) {
    if (keep(chat)) {
      visible.push(chat);
    } else if (remaining > 0) {
      remaining--;
      visible.push(chat);
    } else {
      overflow.push(chat);
    }
  }
  return { overflow, visible };
}

function StatusDot({ chat, draft, nav }: { chat: Chat; draft: boolean; nav: Navigation }) {
  const container = useRef<HTMLElement | null>(null);
  const [show, setShow] = useState(false);
  const blocked = chat.blocker;
  const reviews = chat.mockups ?? [];
  const count = reviews.reduce((n, r) => n + (r.remaining ?? 0), 0);
  const label = blocked
    ? 'Blocked · ' + blocked
    : (reviews.some((r) => r.remaining === null)
        ? 'Choose a mockup option'
        : count === 1
          ? 'One choice left'
          : count + ' choices left') +
      ' · Open mockup in ' +
      chat.title;
  return (
    <Popover.Root onOpenChange={setShow} open={show}>
      <Popover.Trigger
        aria-label={draft ? 'Draft · ' + label : label}
        className="flat choiceDot"
        closeDelay={160}
        data-draft={draft || undefined}
        delay={110}
        onClick={
          blocked
            ? undefined
            : () => {
                setShow(false);
                nav.mockup(chat.id);
              }
        }
        openOnHover
        ref={(node: HTMLElement | null) => {
          container.current = node?.closest<HTMLElement>('[data-nkzw-accent]') ?? null;
        }}
      >
        {draft ? (
          <Badge className="threadBadge" data-status={blocked ? 'blocked' : 'choices'}>
            Draft
          </Badge>
        ) : (
          <span className="unreadDot nkzw-round" data-blocked={!!blocked || undefined} />
        )}
      </Popover.Trigger>
      <Popover.Portal className="nkzw-portal" container={container}>
        <Popover.Positioner className="nkzw-positioner" side="right" sideOffset={6}>
          <Popover.Popup
            aria-label={blocked ? 'Blocked' : 'Mockup choices'}
            className="nkzw-popup nkzw-popover statusDetails"
            finalFocus={false}
            initialFocus={false}
          >
            {blocked ? (
              <section>
                <strong>Blocked</strong>
                <p>{blocked}</p>
                <div>
                  <Button
                    onClick={() => {
                      setShow(false);
                      nav.select(chat.id);
                    }}
                    variant="quiet"
                  >
                    Open chat
                  </Button>
                  <Button
                    icon={<CheckIcon />}
                    onClick={() =>
                      attempt(window.gleam.dismissBlocker(chat.id, chat.blockerID ?? ''))
                    }
                  >
                    Dismiss
                  </Button>
                </div>
              </section>
            ) : (
              reviews.map((r) => (
                <section key={r.path}>
                  <strong>{r.label || 'Mockup'}</strong>
                  <p>
                    {r.remaining === null
                      ? 'Waiting for your choice'
                      : r.remaining === 1
                        ? 'One choice left'
                        : r.remaining + ' choices left'}
                  </p>
                  <div>
                    <Button
                      onClick={() => {
                        setShow(false);
                        nav.mockup(chat.id, r.path);
                      }}
                      variant="quiet"
                    >
                      Open mockup
                    </Button>
                    <Button icon={<CheckIcon />} onClick={() => resolveReview(chat.id, r)}>
                      Mark as resolved
                    </Button>
                  </div>
                </section>
              ))
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
function hiddenChatHint(chats: Array<Chat>, questions: Set<string>) {
  if (chats.some((t) => needsReply(t, questions) || workingOn(t))) {
    return;
  }
  const blocked = chats.filter((t) => t.blocker);
  if (blocked.length) {
    const first = blocked[0];
    const label =
      first.title +
      ' · ' +
      first.blocker +
      (blocked.length > 1 ? ' · ' + (blocked.length - 1) + ' more blocked' : '');
    return { blocked: true, choices: false, label };
  }
  const choices = chats.filter((t) => t.mockups?.length).length;
  const unread = chats.filter((t) => isUnread(t) && !t.mockups?.length).length;
  const labels = [];
  if (choices) {
    labels.push(
      choices === 1 ? '1 hidden chat needs your input' : choices + ' hidden chats need your input',
    );
  }
  if (unread) {
    labels.push(
      unread === 1
        ? '1 hidden chat has unread messages'
        : unread + ' hidden chats have unread messages',
    );
  }
  return labels.length
    ? { blocked: false, choices: !!choices, label: labels.join(' · ') }
    : undefined;
}
function Activity({ chats, questions }: { chats: Array<Chat>; questions: Set<string> }) {
  const waiting = chats.some((t) => needsReply(t, questions));
  const working = chats.some(workingOn);
  const choices = chats.some((t) => t.mockups?.length);
  if (!waiting && !working && !choices && !chats.some(isUnread)) {
    return null;
  }
  const label = waiting ? 'Needs input' : working ? 'Working' : choices ? 'Open choices' : 'Unread';
  return (
    <span aria-label={label} className="threadStatus" role="img" title={label}>
      {waiting ? (
        <Badge className="threadBadge">
          <TextShimmer duration={2600} intensity={38}>
            Reply
          </TextShimmer>
        </Badge>
      ) : working ? (
        <CircleNotchIcon className="threadSpinner" size={15} weight="bold" />
      ) : (
        <span className="unreadDot nkzw-round" data-choices={choices || undefined} />
      )}
    </span>
  );
}
export function Sidebar({
  accounts,
  active,
  nav,
  reserve,
}: {
  accounts: () => void;
  active: string;
  nav: Navigation;
  reserve: number;
}) {
  const { change, state } = useWindow();
  const requests = useRequests();
  const { claudeUsage, usage } = useLimits();
  const data = useWorkspace();
  const { collapsed: hidden, cursor, machines, models, offline, preferences, projects } = data;
  const multi = !!machines?.length;
  const local = thisMachine(data);
  const current = owningMachine(machines, active);
  const [kind, setKind] = useState<ChatFilter>('all');
  const [scope, setScope] = useState('');
  const devices: Array<typeof local | import('../agent/machines.ts').MachineView> = [
    local,
    ...(machines ?? []),
  ];
  const filter = multi ? devices.find((d) => d.id === scope) : undefined;
  function matches(id: string) {
    return !filter || (machineId(id) ?? local.id) === filter.id;
  }
  const threads = useDirectory();
  const [expanded, expand] = useState(() => stored<Array<string>>('expandedProjects', []));
  const [menu, open] = useState<{
    anchor: DOMRect;
    p?: Project;
    t?: Chat;
  } | null>(null);
  const [over, hover] = useState('');
  const [insertion, markInsertion] = useState<{ id: string; side: 'before' | 'after' } | null>(
    null,
  );
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  function cancelPrefetch() {
    clearTimeout(hoverTimer.current);
  }
  useEffect(() => cancelPrefetch, [active, offline]);
  const draggingProject = useRef('');
  function endDrag() {
    draggingProject.current = '';
    markInsertion(null);
    hover('');
  }
  function projectDrop(e: React.DragEvent<HTMLDivElement>) {
    const id = draggingProject.current;
    if (!id || !browsing || !e.dataTransfer.types.includes('application/x-gleam-project')) {
      return;
    }
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    let before: string | undefined;
    let last: string | undefined;
    for (const block of e.currentTarget.querySelectorAll<HTMLElement>('[data-project-id]')) {
      const target = block.dataset.projectId;
      if (target === ungrouped) {
        break;
      }
      if (target === id) {
        continue;
      }
      const { height, top } = block.getBoundingClientRect();
      if (e.clientY < top + height / 2) {
        before = target;
        break;
      }
      last = target;
    }
    if (e.type === 'drop') {
      endDrag();
      reorderProject(id, before);
    } else {
      const target = before ?? last;
      const side = before ? 'before' : 'after';
      if (target && (target !== insertion?.id || side !== insertion.side)) {
        markInsertion({ id: target, side });
      }
    }
  }
  const questions = questionTargets(requests);
  const q = state.query.trim();
  const browsing = !q && kind === 'all';
  const search = useThreadSearch(filter && filter !== local ? '' : q);
  const scoped = Object.values(threads).flatMap((chat) => {
    if (!matches(chat.id)) {
      return [];
    }
    const project = projectFor(chat, projects);
    return project && !project.removed ? [{ chat, project }] : [];
  });
  const candidates =
    kind === 'all' ? scoped : scoped.filter(({ chat }) => matchesFilter(chat, kind));
  const { results, setQuery } = useSearch(candidates, {
    getKeywords: ({ project }) => [project.name],
    getLabel: ({ chat }) => chat.title,
    onChange: (query) => change({ query }),
    query: state.query,
  });
  const byProject = new Map<Project, Array<Chat>>();
  if (browsing) {
    for (const project of projects) {
      if (
        !project.removed &&
        (!filter ||
          matches(project.id) ||
          machines?.some((m) => m.id === scope && includesProject(m, project)))
      ) {
        byProject.set(project, []);
      }
    }
  }
  function add({ chat, project }: { chat: Chat; project: Project }) {
    const group = byProject.get(project) ?? [];
    group.push(chat);
    byProject.set(project, group);
  }
  const indexed = search.hits.map((hit) => ({
    ...hit,
    chat: threads[hit.thread.id] ?? fromThread(hit.thread),
  }));
  const excerpts = new Map<string, { itemId?: string; snippet?: string }>();
  const shown = new Set<string>();
  const fallback: Project = { folders: [], id: ungrouped, name: 'Chats' };
  function show(hit: { chat: Chat; project: Project }) {
    if (shown.size >= search.limit || shown.has(hit.chat.id)) {
      return;
    }
    shown.add(hit.chat.id);
    add(hit);
  }
  if (!q) {
    results.forEach(add);
  } else {
    results.forEach(show);
    for (const hit of indexed) {
      if (shown.size >= search.limit) {
        break;
      }
      if (!matchesFilter(hit.chat, kind) || !matches(hit.thread.id) || shown.has(hit.thread.id)) {
        continue;
      }
      const { chat } = hit;
      const project = projectFor(chat, projects) ?? fallback;
      if (!project.removed) {
        show({ chat, project });
        excerpts.set(chat.id, hit);
      }
    }
  }
  function choose(chat: Chat) {
    includeThread(chat);
    nav.select(chat.id, undefined, excerpts.get(chat.id)?.itemId);
  }
  function context(p?: Project, t?: Chat, newOnly = false) {
    function display(e: MouseEvent | KeyboardEvent) {
      e.preventDefault();
      e.stopPropagation();
      const anchor =
        'clientX' in e
          ? new DOMRect(e.clientX, e.clientY)
          : e.currentTarget.getBoundingClientRect();
      if (newOnly && p) {
        nav.startChat(p, anchor, true);
        return;
      }
      open({
        anchor,
        p,
        t,
      });
    }
    return {
      onContextMenu: display,
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          display(e);
        }
      },
    };
  }
  const drag = (kind: 'thread' | 'project', id: string) => ({
    draggable: true,
    onDragEnd: endDrag,
    onDragStart: (e: React.DragEvent) => {
      // A single-chat project has a draggable thread inside its draggable header.
      e.stopPropagation();
      if (kind === 'project') {
        draggingProject.current = id;
      }
      e.dataTransfer.setData('application/x-gleam-' + kind, id);
      e.dataTransfer.effectAllowed = 'move';
    },
  });
  useLayoutEffect(() => {
    document
      .querySelector('.groups .navButton[aria-current="page"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  const searchShortcut = shortcutLabel(preferences.shortcuts, 'search');
  function row(t: Chat, p?: Project) {
    const available = !needsReply(t, questions) && !workingOn(t);
    const draft = available && t.hasDraft === true && t.id !== active;
    const blocked = available && t.blocker;
    const choices = !blocked && !!t.mockups?.length && available;
    const editing = t.id === state.editing;
    const snippet = excerpts.get(t.id)?.snippet;
    const label = editing ? (
      <Rename nav={nav} thread={t} />
    ) : snippet ? (
      <span className="searchMatch">
        <span>{t.title}</span>
        <Excerpt text={snippet} />
      </span>
    ) : (
      <span>{t.title}</span>
    );
    const device = owningMachine(machines, t.id) ?? local;
    const marked =
      multi && !editing ? (
        <>
          <DeviceIcon device={device} />
          {label}
        </>
      ) : (
        label
      );
    const content = p ? (
      <>
        <Mark auto={preferences.icons} project={p} />
        <span className="projectName">
          <strong>{p.name}</strong>
          <small {...(editing ? {} : drag('thread', t.id))}>{marked}</small>
        </span>
      </>
    ) : (
      marked
    );
    return (
      <div
        className={'navEntry ' + (p ? 'groupEntry' : 'threadEntry')}
        data-current={t.id === active || undefined}
        key={t.id}
      >
        {editing ? (
          <div className="navButton">{content}</div>
        ) : (
          <>
            <button
              className="navButton flat"
              type="button"
              {...context(p, t)}
              {...(p ? drag('project', p.id) : drag('thread', t.id))}
              aria-current={t.id === active ? 'page' : undefined}
              onClick={() => choose(t)}
              onPointerDown={cancelPrefetch}
              onPointerEnter={(event) => {
                cancelPrefetch();
                if (
                  event.pointerType === 'touch' ||
                  event.buttons ||
                  unavailable(data, t.id) ||
                  t.id === active ||
                  t.loaded ||
                  t.loading ||
                  t.active ||
                  t.pending
                ) {
                  return;
                }
                hoverTimer.current = setTimeout(() => {
                  void rpc('prefetch', { threadId: t.id }).catch(() => {});
                }, 100);
              }}
              onPointerLeave={cancelPrefetch}
              title={multi ? t.title + ' · ' + device.name : t.title}
            >
              {content}
              {!blocked &&
                !choices &&
                (draft ? (
                  <span className="threadStatus">
                    <Badge className="threadBadge" data-status={isUnread(t) ? 'unread' : undefined}>
                      Draft
                    </Badge>
                  </span>
                ) : (
                  <Activity chats={[t]} questions={questions} />
                ))}
            </button>
            {(blocked || choices) && (
              <StatusDot chat={t} draft={draft} key={blocked ? 'blocked' : 'choices'} nav={nav} />
            )}
            <div className="rowActions">
              {p && newButton(p)}
              <Icon
                icon={<ArchiveIcon />}
                label={'Archive ' + t.title}
                onClick={() => {
                  includeThread(t);
                  nav.action(t, 'archive');
                }}
              />
            </div>
          </>
        )}
      </div>
    );
  }
  const choices = newChatChoices(models, preferences);
  function newButton(p: Project) {
    if (multi || choices) {
      const label = 'New chat in ' + p.name;
      return (
        <Button
          {...context(p, undefined, true)}
          aria-haspopup="menu"
          aria-label={label}
          className="ic"
          icon={<NotePencilIcon />}
          iconOnly
          onClick={(e) => nav.startChat(p, e.currentTarget.getBoundingClientRect())}
          title={preferences.newChatAgent ? label + ' · Right-click to choose an agent' : label}
          variant="quiet"
        />
      );
    }
    return (
      <Icon
        icon={<NotePencilIcon />}
        label={'New chat in ' + p.name}
        onClick={() => nav.newChat(p)}
      />
    );
  }
  const project = menu?.p;
  const chat = menu?.t && threads[menu.t.id];
  const projectItems = project && (
    <>
      {((multi ? undefined : choices) ?? [{ value: undefined }]).map(({ value: model }) => (
        <DropdownMenu.Item
          key={model ?? 'new'}
          onClick={() => {
            open(null);
            if (multi && menu) {
              nav.startChat(project, menu.anchor, true);
            } else {
              nav.newChat(project, model);
            }
          }}
        >
          <NotePencilIcon />
          {model ? (isClaude(model) ? 'New Claude chat' : 'New Codex chat') : 'New chat'}
        </DropdownMenu.Item>
      ))}
      {!machineId(project.id) &&
        actions.map((item) => (
          <DropdownMenu.Item
            className={item.tone}
            key={item.value}
            onClick={() => {
              open(null);
              nav.edit({ kind: item.value as Edit['kind'], project });
            }}
          >
            {item.icon}
            {item.label}
          </DropdownMenu.Item>
        ))}
    </>
  );
  return (
    <ResizableSidebar panel="projects" reserve={reserve}>
      <div className="navTools row">
        <Wordmark />
        <i />
        <Icon icon={<SidebarSimpleIcon />} label="Hide sidebar" onClick={nav.toggle} />
        {!!models.length && (
          <Icon
            icon={<FolderPlusIcon />}
            label="New project"
            onClick={() => nav.edit({ kind: 'create', project: blank() })}
          />
        )}
      </div>
      <div className="threadSearch">
        <SearchField
          aria-controls="project-threads"
          icon={false}
          label="Search threads"
          onChange={setQuery}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              change({ query: '' });
            }
            if (e.key === 'Enter') {
              const first = [...byProject.values()].flat()[0];
              if (first) {
                choose(first);
              }
            }
          }}
          placeholder={kind === 'all' ? 'Search threads' : 'Search ' + kind}
          value={state.query}
        />
        {!multi && !state.query && searchShortcut && <kbd>{searchShortcut}</kbd>}
        <ChatFilters
          chats={scoped}
          device={filter}
          devices={devices}
          kind={kind}
          onDevice={setScope}
          onKind={setKind}
          shortcut={searchShortcut}
        />
      </div>
      <div
        aria-busy={search.pending}
        className="groups"
        id="project-threads"
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node)) {
            markInsertion(null);
          }
        }}
        onDragOver={projectDrop}
        onDrop={projectDrop}
      >
        {[...byProject].map(([p, chats]) => {
          if (q && !chats.length) {
            return null;
          }
          const solo = browsing && p.id !== ungrouped && chats.length === 1 ? chats[0] : null;
          const folded = browsing && hidden.includes(p.id);
          const canExpand = browsing && !folded && chats.length > threadLimit;
          const showAll = expanded.includes(p.id);
          const { overflow, visible } = projectRows(
            chats,
            folded ? 0 : canExpand && !showAll ? threadLimit : chats.length,
            active,
            state.editing,
          );
          const hint = hiddenChatHint(overflow, questions);
          const setExpanded = (value: boolean) => {
            const next = value ? [...expanded, p.id] : expanded.filter((id) => id !== p.id);
            expand(next);
            save('expandedProjects', next);
          };
          const toggleLabel = (showAll ? 'Show fewer chats in ' : 'Show all chats in ') + p.name;
          return (
            <section
              className="projectBlock"
              data-drop={p.id === over || undefined}
              data-insert={insertion?.id === p.id ? insertion.side : undefined}
              data-project-id={p.id}
              key={p.id}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node)) {
                  hover('');
                }
              }}
              onDragOver={(e) => {
                if (e.dataTransfer.types.includes('application/x-gleam-thread')) {
                  e.preventDefault();
                  hover(p.id);
                }
              }}
              onDrop={(e) => {
                if (!e.dataTransfer.types.includes('application/x-gleam-thread')) {
                  return;
                }
                e.preventDefault();
                hover('');
                const t = threads[e.dataTransfer.getData('application/x-gleam-thread')];
                if (t && machineId(t.id) === machineId(p.id) && projectFor(t) !== p) {
                  attempt(move(t, p));
                }
              }}
            >
              {solo ? (
                row(solo, p)
              ) : (
                <>
                  <div className="navEntry groupEntry">
                    <button
                      className="flat navButton"
                      type="button"
                      {...(p.id === ungrouped ? {} : context(p))}
                      {...(browsing && p.id !== ungrouped ? drag('project', p.id) : {})}
                      aria-expanded={!folded}
                      onClick={(e) => {
                        if (!chats.length) {
                          return nav.startChat(p, e.currentTarget.getBoundingClientRect());
                        }
                        const next = folded
                          ? hidden.filter((id) => id !== p.id)
                          : [...hidden, p.id];
                        setCollapsed(next);
                      }}
                    >
                      <Mark auto={preferences.icons} project={p} />
                      <strong>{p.name}</strong>
                      {folded && !hint && <Activity chats={overflow} questions={questions} />}
                    </button>
                    {canExpand && (
                      <Button
                        aria-expanded={showAll}
                        aria-label={toggleLabel}
                        className="threadLimit"
                        onClick={() => setExpanded(!showAll)}
                        title={toggleLabel}
                        variant="quiet"
                      >
                        {!hint && <Activity chats={overflow} questions={questions} />}
                        <span className="threadCount">
                          {showAll ? 'Less' : '+' + overflow.length}
                        </span>
                        {showAll ? <CaretUpIcon aria-hidden /> : <CaretDownIcon aria-hidden />}
                      </Button>
                    )}
                    {hint && (
                      <Tooltip content={hint.label} delay={140} side="right">
                        <button
                          aria-label={hint.label + ' · Show all chats in ' + p.name}
                          className="flat projectDot"
                          onClick={() => {
                            if (folded) {
                              setCollapsed(hidden.filter((id) => id !== p.id));
                            }
                            if (!showAll && chats.length > threadLimit) {
                              setExpanded(true);
                            }
                          }}
                          type="button"
                        >
                          <span
                            className="unreadDot nkzw-round"
                            data-blocked={hint.blocked || undefined}
                            data-choices={hint.choices || undefined}
                          />
                        </button>
                      </Tooltip>
                    )}
                    <div className="rowActions">{newButton(p)}</div>
                  </div>
                  {visible.map((t) => row(t))}
                </>
              )}
            </section>
          );
        })}
        {q &&
          (search.hasMore ||
            results.length > search.limit ||
            (shown.size >= search.limit &&
              search.hits.some((hit) => !shown.has(hit.thread.id)))) && (
            <Button onClick={search.more} variant="quiet">
              Show more
            </Button>
          )}
        {!q && kind !== 'all' && !byProject.size && (
          <div role="status">
            <p>
              {
                {
                  drafts: 'No drafts',
                  reviews: 'No open reviews',
                  unread: 'You’re all caught up',
                  unsent: 'All messages sent',
                }[kind]
              }
            </p>
            <Button
              onClick={() => {
                setScope('');
                setKind('all');
              }}
              variant="quiet"
            >
              Show all chats
            </Button>
          </div>
        )}
        {q && !search.pending && !shown.size && (
          <p role="status">
            {search.failed
              ? 'Couldn’t search chats'
              : search.indexing
                ? 'Searching older chats…'
                : 'No matching chats'}
          </p>
        )}
        {!q &&
          ((cursor && (!filter || filter.id === 'local')) ||
            machines?.some((m) => m.cursor && m.online && (!filter || filter.id === m.id))) && (
            <Button
              action={() =>
                moreThreads(filter?.id)
                  .then(() => {})
                  .catch(reportError)
              }
              variant="quiet"
            >
              Show older chats
            </Button>
          )}
      </div>
      <div className="row">
        <Icon icon={<GearSixIcon />} label="Settings" onClick={() => change({ settings: true })} />
        <i />
        <UsageRing
          accounts={accounts}
          claude={current ? current.claudeUsage : claudeUsage}
          codex={current ? current.usage : usage}
          device={multi ? (current ?? local) : undefined}
        />
      </div>
      {menu && (
        <DropdownMenu
          anchor={menu.anchor}
          label={menu.p?.name ?? menu.t!.title}
          onClose={() => open(null)}
        >
          {project && chat ? (
            <>
              <DropdownMenu.Submenu icon={<FolderIcon />} label="Project">
                {projectItems}
              </DropdownMenu.Submenu>
              <div className="nkzw-menu-separator" role="separator" />
            </>
          ) : (
            projectItems
          )}
          {chat &&
            chatItems(isUnread(chat), chat.id === active ? preferences.shortcuts : undefined).map(
              ({ icon, label, separatorBefore, shortcut, tone, value }) => (
                <Fragment key={value}>
                  {separatorBefore && <div className="nkzw-menu-separator" role="separator" />}
                  <DropdownMenu.Item
                    className={tone}
                    onClick={() => {
                      open(null);
                      includeThread(chat);
                      nav.action(chat, value);
                    }}
                  >
                    {icon}
                    {label}
                    {shortcut && <kbd aria-hidden>{shortcut}</kbd>}
                  </DropdownMenu.Item>
                </Fragment>
              ),
            )}
        </DropdownMenu>
      )}
    </ResizableSidebar>
  );
}
