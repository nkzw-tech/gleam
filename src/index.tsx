import { Button, Dialog, DropdownMenu, Holo, TextShimmer } from '@nkzw/design';
import { FolderPlusIcon } from '@phosphor-icons/react/FolderPlus';
import { XIcon } from '@phosphor-icons/react/X';
import './machines.css';
import { useState, useEffect, useEffectEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { FateClient } from 'react-fate';
import { initialIcon, machineId } from '../agent/machines.ts';
import { flushNotes } from '../notes/state.ts';
import { Conversation } from './Chat.tsx';
import { ChatPicker } from './ChatPicker.tsx';
import { DestinationMenu } from './DestinationMenu.tsx';
import { targets, unavailable } from './destinations.ts';
import { shareProjects } from './mobileProjects.ts';
import { isClaude, newChatChoices } from './models.ts';
import { Preferences } from './Preferences.tsx';
import { adjacentChat } from './projects.ts';
import { projectsLayout } from './ResizableSidebar.tsx';
import { shortcutFor } from './shortcuts.ts';
import { Sidebar, Mark, ProjectDialog, blank, type Navigation } from './Sidebar.tsx';
import {
  chooseAgents,
  settings,
  client,
  useWindow,
  useDirectory,
  useWorkspace,
  start,
  stored,
  receive,
  attempt,
  markUnread,
  mobileDrop,
  isUnread,
  projectFor,
  move,
  create,
  load,
  readChat,
  refreshChoices,
  updateThread,
  toggleNotes,
  reportError,
  remove,
  type ChatSummary as Chat,
  type Project,
} from './state.ts';
import { transition } from './transition.ts';
import { Icon } from './UI.tsx';
import '@nkzw/design/apollo.css';
import './brand.css';
import './app.css';

const bridge = window.gleam;
const visible = (t: Chat) => !!t && !projectFor(t)?.removed;
function App() {
  const { change, state } = useWindow();
  const data = useWorkspace();
  const { agents, error, loading, machines, models, preferences: p, projects } = data;
  const [accounts, setAccounts] = useState(false);
  const threads = useDirectory();
  const { hostname } = data;
  useEffect(() => {
    if (machines?.length && hostname && !p.localMachine) {
      settings({ localMachine: { icon: initialIcon(hostname), name: hostname } });
    }
  }, [hostname, machines?.length, p.localMachine]);
  useEffect(() => {
    bridge.reviewAccents(p.tint, p.tintEnd);
  }, [p.tint, p.tintEnd]);
  useEffect(() => {
    const controller = new AbortController();
    void shareProjects(projects, p.icons, p.tint, controller.signal).catch(() => {});
    return () => controller.abort();
  }, [projects, p.icons, p.tint]);
  const [width, setWidth] = useState(innerWidth);
  const [agentMenu, setAgentMenu] = useState<{ anchor: DOMRect; project: Project }>();
  const choices = newChatChoices(models, p);
  const [picker, setPicker] = useState(false);
  const [recent, setRecent] = useState<Array<string>>([]);
  const [drawer, show] = useState(false);
  const [edit, setEdit] = useState<Parameters<Navigation['edit']>[0]>();
  const [dialog, setDialog] = useState<{ action: 'move' | 'delete'; chat: Chat }>();
  const needsAgent =
    agents &&
    !agents.remote &&
    !(agents.codex && agents.mode !== 'claude') &&
    !(agents.claude && agents.mode !== 'codex');
  const available = projects.filter((project) => !project.removed);
  const requested = threads[state.active] ?? threads[stored('active', '')];
  const active = visible(requested) ? requested : Object.values(threads).find(visible);
  const id = active?.id;
  const activeOffline = id && unavailable(data, id);
  const { reserve, small } = projectsLayout(width, !!active?.notes);
  const sidebar = small ? drawer : state.side;
  useEffect(() => {
    const resize = () => setWidth(innerWidth);
    window.addEventListener('resize', resize);
    window.addEventListener('focus', refreshChoices);
    const stop = bridge.listen(receive);
    const stopDrops = bridge.onMobileDrop(mobileDrop);
    const close = bridge.onClose(flushNotes);
    void start();
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('focus', refreshChoices);
      stop();
      stopDrops();
      close();
    };
  }, []);
  useEffect(() => {
    if (!id || activeOffline) {
      return;
    }
    if (id !== state.active) {
      change({ active: id });
    }
    attempt(load(id));
  }, [id, activeOffline, state.active, change]);
  async function navigate(
    threadId: string,
    origin?: Chat,
    jump: boolean | string = false,
    message?: string,
  ) {
    if (!(await flushNotes())) {
      return;
    }
    const go = () => {
      if (id && threadId !== id) {
        setRecent((previous) => [id, ...previous.filter((item) => item !== id).slice(0, 49)]);
      }
      const entry =
        jump && threads[threadId]?.mockups?.find((m) => jump === true || m.path === jump);
      if (message) {
        updateThread(threadId, {
          jumpToMessage: message,
          jumpToMockup: undefined,
          review: undefined,
        });
      } else if (entry) {
        updateThread(threadId, { jumpToMockup: entry, review: undefined });
      }
      show(!!origin && small);
      change({
        active: threadId,
        editing: origin ? threadId : '',
        editingTitle: origin ? (readChat(threadId)?.title ?? origin.title) : '',
        promptFocus: origin ? 0 : state.promptFocus + 1,
        query: '',
        ...(origin && { side: true }),
      });
      attempt(markUnread(threadId, false));
    };
    if (id === threadId) {
      go();
    } else {
      if (!unavailable(data, threadId)) {
        attempt(load(threadId));
      }
      transition(go, 'thread');
    }
  }
  function newChat(project?: Project, origin?: Chat, lastTurnId?: string, model?: string) {
    if (needsAgent && !machineId(project?.id) && !machineId(origin?.id)) {
      show(false);
      return;
    }
    if (!project?.folders.length) {
      setEdit({ kind: project ? 'folders' : 'create', project: project ?? blank() });
      return;
    }
    attempt(
      create(project, origin, lastTurnId, model).then((threadId) => navigate(threadId, origin)),
    );
  }
  async function discard(chat: Chat, permanent: boolean) {
    if (!(await flushNotes())) {
      return;
    }
    await remove(chat, permanent);
    setDialog(undefined);
  }
  function action(chat: Chat, key: string, lastTurnId?: string) {
    if (key === 'read' || key === 'unread') {
      attempt(markUnread(chat.id, key === 'unread'));
    }
    if (key === 'rename') {
      if (small) {
        show(true);
      }
      change({ editing: chat.id, editingTitle: chat.title, query: '', side: true });
    }
    if (key === 'branch') {
      newChat(projectFor(chat), chat, lastTurnId);
    }
    if (key === 'move' || key === 'delete') {
      setDialog({ action: key, chat });
    }
    if (key === 'archive') {
      attempt(discard(chat, false));
    }
  }
  function startChat(project?: Project, anchor?: DOMRect, forceChoice = false) {
    if (project && machines?.length && project.folders.length) {
      const rows = targets(data, project).flatMap((g) => g.rows);
      const preferred = rows.find((row) => row.id === p.machineDefaults?.[project.id]);
      const row = preferred ?? (rows.length === 1 ? rows[0] : undefined);
      if (!forceChoice && row && !row.disabled) {
        newChat(row.project, undefined, undefined, row.model);
        return;
      }
      setAgentMenu({ anchor: anchor ?? new DOMRect(innerWidth / 2, innerHeight / 2), project });
      return;
    }
    if (project?.folders.length && choices && (forceChoice || !p.newChatAgent)) {
      setAgentMenu({ anchor: anchor ?? new DOMRect(innerWidth / 2, innerHeight / 2), project });
    } else {
      newChat(project);
    }
  }
  const nav: Navigation = {
    action,
    edit: setEdit,
    mockup: (t, path) => attempt(navigate(t, undefined, path ?? true)),
    newChat: (project, model) => newChat(project, undefined, undefined, model),
    select: (t, origin, message) => attempt(navigate(t, origin, false, message)),
    startChat,
    toggle: () => (small ? show(!drawer) : change({ side: !state.side })),
  };
  const handle = useEffectEvent((e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      e.isComposing ||
      document.querySelector('[role=dialog],[role=menu]')
    ) {
      return;
    }
    if (e.key === 'Escape' && drawer && !state.editing) {
      e.preventDefault();
      show(false);
      return;
    }
    if (!e.metaKey && !e.ctrlKey) {
      return;
    }
    const shortcut = shortcutFor(e, p.shortcuts);
    if (!shortcut || shortcut === 'capture') {
      return;
    }
    e.preventDefault();
    if (e.repeat) {
      return;
    }
    switch (shortcut) {
      case 'sidebar':
        if (!state.editing) {
          nav.toggle();
        }
        break;
      case 'nextChat':
      case 'previousChat':
      case 'nextUnread':
      case 'previousUnread': {
        if (!active || state.editing) {
          return;
        }
        const target = adjacentChat(
          Object.values(threads),
          projects,
          projectFor,
          active.id,
          shortcut === 'nextChat' || shortcut === 'nextUnread' ? 1 : -1,
          shortcut === 'nextUnread' || shortcut === 'previousUnread' ? isUnread : undefined,
        );
        if (target) {
          nav.select(target.id);
        }
        break;
      }
      case 'branch':
      case 'rename':
        if (active && !state.editing) {
          action(active, shortcut);
        }
        break;
      case 'prompt':
        if (active && !state.editing && !document.activeElement?.closest('.promptText')) {
          show(false);
          change({ promptFocus: state.promptFocus + 1 });
        }
        break;
      case 'notes':
        if (active) {
          attempt(toggleNotes(active));
        }
        break;
      case 'newChat':
        startChat(active ? projectFor(active) : available[0]);
        break;
      case 'settings':
        change({ settings: true });
        break;
      case 'search':
        if (!sidebar) {
          setPicker(true);
          break;
        }
        requestAnimationFrame(() =>
          document.querySelector<HTMLInputElement>('.threadSearch input')?.focus(),
        );
        break;
    }
  });
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => handle(event);
    window.addEventListener('keydown', keydown, true);
    return () => window.removeEventListener('keydown', keydown, true);
  }, []);
  return (
    <div
      className="studio"
      data-density="compact"
      data-look="paper"
      data-mobile={small && drawer}
      data-nkzw-accent={p.tint}
      data-platform={bridge.platform}
    >
      {picker && (
        <ChatPicker active={id} close={() => setPicker(false)} nav={nav} recent={recent} />
      )}
      <i aria-hidden className="chromeEnd" data-nkzw-accent={p.tintEnd} />
      {agentMenu &&
        (machines?.length ? (
          <DestinationMenu
            {...agentMenu}
            close={() => setAgentMenu(undefined)}
            start={nav.newChat}
          />
        ) : (
          choices && (
            <DropdownMenu
              anchor={agentMenu.anchor}
              label={'New chat in ' + agentMenu.project.name}
              onClose={() => setAgentMenu(undefined)}
            >
              {choices.map(({ value }) => (
                <DropdownMenu.Item
                  key={value}
                  onClick={() => {
                    setAgentMenu(undefined);
                    nav.newChat(agentMenu.project, value);
                  }}
                >
                  {isClaude(value) ? 'New Claude chat' : 'New Codex chat'}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu>
          )
        ))}
      {sidebar && (
        <Sidebar
          accounts={() => {
            setAccounts(true);
            change({ settings: true });
          }}
          active={id ?? ''}
          nav={nav}
          reserve={reserve}
        />
      )}
      {small && drawer && (
        <button
          aria-label="Dismiss projects"
          className="veil"
          onClick={() => show(false)}
          type="button"
        />
      )}
      {active ? (
        <Conversation key={active.id} nav={nav} sidebar={sidebar} threadId={active.id} />
      ) : (
        <div className="threadRoot start">
          {loading ? (
            <TextShimmer className="startupMessage" duration={1600} variant="pulse">
              Thinking…
            </TextShimmer>
          ) : needsAgent ? (
            <div className="agentSetup">
              <Holo>Connect an agent</Holo>
              <p>
                {agents.mode === 'auto'
                  ? 'Install a command-line agent and sign in through Terminal.'
                  : `Gleam couldn’t find ${agents.mode === 'codex' ? 'Codex' : 'Claude Code'} on this Mac.`}
              </p>
              <div>
                {agents.mode !== 'claude' && (
                  <Button
                    onClick={() => attempt(bridge.open('https://developers.openai.com/codex/cli/'))}
                  >
                    Set up Codex
                  </Button>
                )}
                {agents.mode !== 'codex' && (
                  <Button
                    onClick={() =>
                      attempt(bridge.open('https://code.claude.com/docs/en/quickstart'))
                    }
                  >
                    Set up Claude Code
                  </Button>
                )}
                {agents.mode !== 'auto' && (
                  <Button onClick={() => attempt(chooseAgents('auto'))}>
                    Use automatic detection
                  </Button>
                )}
              </div>
              <Button onClick={() => attempt(start())} variant="quiet">
                Check again
              </Button>
            </div>
          ) : (
            <>
              <Holo>Think, Explore, Review</Holo>
              <Button
                icon={<FolderPlusIcon />}
                onClick={() => setEdit({ kind: 'create', project: blank() })}
              >
                New project
              </Button>
              {!sidebar && <Button onClick={nav.toggle}>Show projects</Button>}
            </>
          )}
        </div>
      )}
      {state.settings && (
        <Preferences
          accounts={accounts}
          close={() => {
            setAccounts(false);
            change({ settings: false });
          }}
        />
      )}
      {edit && <ProjectDialog close={() => setEdit(undefined)} created={nav.newChat} edit={edit} />}
      {dialog?.action === 'move' && (
        <Dialog
          onOpenChange={(open) => {
            if (!open) {
              setDialog(undefined);
            }
          }}
          open
          size="small"
          title="Move to project"
        >
          {available
            .filter(
              (p) => p !== projectFor(dialog.chat) && machineId(p.id) === machineId(dialog.chat.id),
            )
            .map((p) => (
              <Button
                action={async () => {
                  try {
                    await move(dialog.chat, p);
                    setDialog(undefined);
                  } catch (error_) {
                    reportError(error_);
                  }
                }}
                icon={<Mark project={p} />}
                key={p.id}
                variant="quiet"
              >
                {p.name}
              </Button>
            ))}
        </Dialog>
      )}
      {dialog?.action === 'delete' && (
        <Dialog
          action={async () => {
            try {
              await discard(dialog.chat, true);
            } catch (error_) {
              reportError(error_);
              return false;
            }
          }}
          confirmLabel="Delete chat"
          description={
            isClaude(dialog.chat.id)
              ? 'This permanently deletes the Claude Code conversation.'
              : 'This permanently deletes the conversation from Codex.'
          }
          onOpenChange={(v) => {
            if (!v) {
              setDialog(undefined);
            }
          }}
          open
          title={'Delete “' + dialog.chat.title + '”?'}
          tone="danger"
        />
      )}
      {error && (
        <div className="error row globalError" role="alert">
          {error}
          <Button onClick={() => attempt(start())} variant="quiet">
            Reconnect
          </Button>
          <Icon icon={<XIcon />} label="Dismiss" onClick={() => reportError(null)} />
        </div>
      )}
    </div>
  );
}
createRoot(document.querySelector('#root')!).render(
  <FateClient client={client}>
    <App />
  </FateClient>,
);
