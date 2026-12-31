import {
  AdaptiveSelect,
  Button,
  Dialog,
  Popover,
  SearchField,
  SegmentedControl,
  Settings,
  Switch,
  useSearch,
} from '@nkzw/design';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { ChatsIcon } from '@phosphor-icons/react/Chats';
import { CommandIcon } from '@phosphor-icons/react/Command';
import { CpuIcon } from '@phosphor-icons/react/Cpu';
import { FolderIcon } from '@phosphor-icons/react/Folder';
import { GitDiffIcon } from '@phosphor-icons/react/GitDiff';
import { LightningIcon } from '@phosphor-icons/react/Lightning';
import { PlugsConnectedIcon } from '@phosphor-icons/react/PlugsConnected';
import { SparkleIcon } from '@phosphor-icons/react/Sparkle';
import { TrashIcon } from '@phosphor-icons/react/Trash';
import { XIcon } from '@phosphor-icons/react/X';
import { useEffect, useRef, useState } from 'react';
import type { Thread } from '../codex/types.ts';
import { Wordmark } from './Brand.tsx';
import { Connections } from './Connections.tsx';
import { chatSelection, isClaude, newChatChoices, selection } from './models.ts';
import { Shortcuts } from './ShortcutsPanel.tsx';
import { SkillsPanel } from './SkillsPanel.tsx';
import {
  chooseAgents,
  remove,
  rpc,
  reportError,
  restore,
  settings,
  setClaudeHistory,
  updateThread,
  upsert,
  useWorkspace,
  type Selection,
  type Chat,
} from './state.ts';
import { Excerpt, useThreadSearch } from './ThreadSearch.tsx';
import { Icon, Swatches } from './UI.tsx';
import './settings.css';

const efforts = new Map(
  Object.entries({
    high: 'High',
    low: 'Low',
    max: 'Max',
    medium: 'Medium',
    persistent: 'Persistent',
    ultra: 'Ultra',
    xhigh: 'Extra high',
  }),
);
function ModelControls({
  threadId,
  update,
  value,
}: {
  threadId?: string;
  update: (value: Selection) => void;
  value?: Selection;
}) {
  const { models: all } = useWorkspace();
  const claude = isClaude(threadId ?? selection(all, value)?.id ?? '');
  const choices = newChatChoices(all, value);
  const models = all.filter((m) => isClaude(m.id) === claude);
  const chosen = selection(models, value);
  if (!chosen) {
    return <p>No models available.</p>;
  }
  const model = models.find((m) => m.id === chosen.id)!;
  const priority = ['medium', 'high', 'max'];
  const options = [...new Set([...priority, ...model.efforts])].filter((e) =>
    model.efforts.includes(e),
  );
  const ordered = new Set(
    [
      ...['astra', 'sol'].map(
        (family) =>
          models
            .filter((m) => m.id.toLowerCase().endsWith(family))
            .sort((a, b) => b.id.localeCompare(a.id, 'en', { numeric: true }))[0],
      ),
      ...models,
    ].filter(Boolean),
  );
  return (
    <div className="modelControls">
      {!threadId && choices && (
        <div className="modelChoice">
          <span>New chats</span>
          <SegmentedControl
            label="New chats"
            onChange={(id) => update(selection(all.filter((m) => m.id === id))!)}
            options={choices}
            value={chosen.id}
          />
        </div>
      )}
      <div className="modelChoice">
        <span>Model</span>
        <AdaptiveSelect
          label="Model"
          onChange={(id) => update(selection(models, { ...chosen, id })!)}
          options={Array.from(ordered, (m) => ({ label: m.name, value: m.id }))}
          value={model.id}
          wide
        />
      </div>
      {!!options.length && (
        <div className="modelChoice">
          <span>Reasoning effort</span>
          <AdaptiveSelect
            label="Reasoning effort"
            onChange={(effort) => update({ ...chosen, effort })}
            options={options.map((e) => ({ label: efforts.get(e) ?? e, value: e }))}
            value={chosen.effort}
            wide
          />
        </div>
      )}
      {!claude && (
        <Switch
          checked={chosen.fast}
          disabled={!model.fast}
          label={
            <span className="speedLabel">
              <LightningIcon weight={chosen.fast ? 'fill' : 'regular'} />
              1.5× speed
            </span>
          }
          onChange={(fast) => update({ ...chosen, fast })}
        />
      )}
    </div>
  );
}
export function ThreadModel({ chat }: { chat: Chat }) {
  const { models, preferences } = useWorkspace();
  const [open, toggle] = useState(false);
  const value = chatSelection(models, chat, preferences);
  if (!preferences.modelOverrides || !value) {
    return null;
  }
  const model = models.find((m) => m.id === value.id)!;
  return (
    <Popover
      align="start"
      className="threadModelCard"
      label="Chat model"
      onOpenChange={toggle}
      open={open}
      side="top"
      trigger={
        <button
          aria-label="Chat model"
          className="model flat"
          title={[model.name, efforts.get(value.effort) ?? value.effort, value.fast ? '1.5×' : '']
            .filter(Boolean)
            .join(' · ')}
          type="button"
        >
          <span>{model.name}</span>
          <span className="modelEffort">{efforts.get(value.effort) ?? value.effort}</span>
          {value.fast && <LightningIcon aria-label="1.5× speed" weight="fill" />}
          <CaretDownIcon />
        </button>
      }
    >
      <div className="row">
        <strong>This chat</strong>
        <i />
        <Icon icon={<XIcon />} label="Close picker" onClick={() => toggle(false)} />
      </div>
      <ModelControls
        threadId={chat.id}
        update={(override) => updateThread(chat.id, { override })}
        value={value}
      />
      <Button
        disabled={!chat.override}
        onClick={() => {
          updateThread(chat.id, { override: undefined });
          toggle(false);
        }}
        variant="quiet"
      >
        Use global defaults
      </Button>
    </Popover>
  );
}
const options = [
  { icon: <SparkleIcon />, label: 'Appearance', value: 'appearance' },
  { icon: <CommandIcon />, label: 'Shortcuts', value: 'shortcuts' },
  { icon: <ChatsIcon />, label: 'Chat', value: 'chat' },
  { icon: <CpuIcon />, label: 'Agents', value: 'model' },
  { icon: <LightningIcon />, label: 'Skill picker', value: 'skills' },
  { icon: <GitDiffIcon />, label: 'Reviews', value: 'review' },
  { icon: <FolderIcon />, label: 'Projects', value: 'projects' },
  { icon: <PlugsConnectedIcon />, label: 'Connections', value: 'connections' },
];
function ArchivedChat({
  chat,
  onRemove,
  snippet,
}: {
  chat: Thread;
  onRemove: (id: string) => void;
  snippet?: string;
}) {
  const [busy, setBusy] = useState(false);
  async function apply(permanent: boolean) {
    setBusy(true);
    try {
      if (permanent) {
        await remove(chat, true);
      } else {
        await restore(chat);
      }
      onRemove(chat.id);
    } catch (error) {
      setBusy(false);
      reportError(error);
    }
  }
  return (
    <div className="row">
      <span title={chat.title}>
        {chat.title}
        {snippet && <Excerpt text={snippet} />}
      </span>
      <Button action={() => apply(false)} aria-label={'Restore ' + chat.title} disabled={busy}>
        Restore
      </Button>
      <Button
        action={() => apply(true)}
        aria-label={'Delete ' + chat.title}
        className="deleteArchived"
        disabled={busy}
        icon={<TrashIcon />}
        iconOnly
        title="Delete permanently"
        variant="quiet"
      />
    </div>
  );
}

type ArchivePage = { cursor: string | null; threads: Array<Thread> };

function Archive() {
  const { projects } = useWorkspace();
  const removed = projects.filter((p) => p.removed);
  const list = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<ArchivePage>();
  const [dismissed, setDismissed] = useState<Set<string>>(new Set());
  const [error, setError] = useState(false);
  const { query, results, setQuery } = useSearch(page?.threads ?? [], { getLabel: (t) => t.title });
  const term = query.trim();
  const search = useThreadSearch(term, true);
  useEffect(() => {
    let live = true;
    void rpc('list', { archived: true, limit: 100 }).then(
      (result) => {
        if (live) {
          setPage(result);
        }
      },
      () => {
        if (live) {
          setError(true);
        }
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const failed = term ? search.failed : error;
  const pending = term ? search.pending : !page;
  const matches = new Map(
    results.map((thread) => [thread.id, { snippet: undefined as string | undefined, thread }]),
  );
  for (const hit of search.hits) {
    if (!matches.has(hit.thread.id)) {
      matches.set(hit.thread.id, { snippet: hit.snippet, thread: hit.thread });
    }
  }
  for (const id of dismissed) {
    matches.delete(id);
  }
  async function more() {
    if (term) {
      search.more();
      return;
    }
    if (!page?.cursor) {
      return;
    }
    const result = await rpc('list', { archived: true, cursor: page.cursor, limit: 100 });
    setPage((current) =>
      current === page ? { ...result, threads: [...page.threads, ...result.threads] } : current,
    );
  }
  return (
    <>
      <SearchField
        aria-controls="archived-chats"
        label="Search archived chats"
        onChange={(value) => {
          list.current?.scrollTo(0, 0);
          setQuery(value);
        }}
        value={query}
      />
      <div
        aria-label="Archived chats and removed projects"
        className="settingsScroll restoreList"
        ref={list}
        role="region"
        tabIndex={0}
      >
        <section aria-busy={pending && !failed} className="restoreGroup" id="archived-chats">
          <h3>Archived chats</h3>
          {[...matches.values()].map(({ snippet, thread: chat }) => (
            <ArchivedChat
              chat={chat}
              key={chat.id}
              onRemove={(id) => setDismissed((ids) => new Set(ids).add(id))}
              snippet={snippet}
            />
          ))}
          {failed ? (
            <span role="alert">Couldn’t load archived chats.</span>
          ) : !pending && (term ? search.hasMore : page?.cursor) ? (
            <Button action={() => more().catch(reportError)} variant="quiet">
              Show more
            </Button>
          ) : (
            !matches.size &&
            !pending && (
              <span className="nkzw-hint" role="status">
                {search.indexing
                  ? 'Searching older chats…'
                  : term
                    ? 'No matching chats'
                    : 'No archived chats'}
              </span>
            )
          )}
        </section>
        {!!removed.length && (
          <section className="restoreGroup">
            <h3>Removed projects</h3>
            {removed.map((p) => (
              <div className="row" key={p.id}>
                <span>{p.name}</span>
                <Button onClick={() => upsert({ ...p, removed: false })}>Restore</Button>
              </div>
            ))}
          </section>
        )}
      </div>
    </>
  );
}
type PairState = Awaited<ReturnType<typeof window.gleam.mobileDevices>>;
function Devices() {
  const [state, set] = useState<PairState>({});
  const [pending, busy] = useState(false);
  const [error, fail] = useState('');
  const [mode, choose] = useState('read');
  const [remove, confirm] = useState('');
  const waiting = !!state.link && !state.check;
  useEffect(() => {
    let live = true;
    async function update() {
      try {
        const result = await window.gleam.mobileDevices(waiting ? 'poll' : 'list');
        if (live) {
          if (waiting && result.check) {
            set((s) => ({ ...s, check: result.check }));
          } else if (waiting) {
            timer = setTimeout(update, 1600);
          } else {
            set((s) => ({ ...s, devices: result.devices }));
          }
        }
      } catch (error_) {
        if (live) {
          fail(String(error_));
          set({});
        }
      }
    }
    let timer: ReturnType<typeof setTimeout>;
    if (!pending && !state.check) {
      void update();
    }
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [pending, waiting, state.check]);
  async function run(action: string, value?: string, access = mode) {
    busy(true);
    fail('');
    try {
      const result = await window.gleam.mobileDevices(action, value, access);
      set(result);
      confirm('');
      choose('read');
    } catch (error_) {
      fail(String(error_));
      set({});
    } finally {
      busy(false);
    }
  }
  return (
    <div className="deviceSetup">
      {state.check ? (
        <>
          <strong>Does this match your device?</strong>
          <code>{state.check}</code>
          <SegmentedControl
            label="Device access"
            onChange={choose}
            options={[
              { label: 'Read only', value: 'read' },
              { label: 'Use Codex settings', value: 'control' },
            ]}
            value={mode}
          />
          <p>
            {mode === 'control'
              ? 'This device can run Codex with your Mac’s permissions and approve requests.'
              : 'This device can read your chats and apps.'}
          </p>
          <Button disabled={pending} onClick={() => run('approve', state.check)}>
            Pair device
          </Button>
        </>
      ) : state.qr ? (
        <>
          <strong>Scan with the device camera</strong>
          <svg
            aria-label="Gleam pairing invitation"
            className="pairQR"
            role="img"
            viewBox={'0 0 ' + state.qr.length + ' ' + state.qr.length}
          >
            <defs>
              <linearGradient id="ink" x2="1" y2="1">
                <stop stopColor="#132348" />
                <stop offset="1" stopColor="#3b3270" />
              </linearGradient>
            </defs>
            <g fill="url(#ink)">
              {state.qr.map((row, y) =>
                row.map((dark, x) =>
                  dark ? (
                    <rect height="1.02" key={x + ',' + y} rx=".22" width="1.02" x={x} y={y} />
                  ) : null,
                ),
              )}
            </g>
          </svg>
          <p>The invitation expires in two minutes.</p>
          <div className="pairActions">
            <Button disabled={pending} onClick={() => navigator.clipboard.writeText(state.link!)}>
              Copy pairing link
            </Button>
            <Button disabled={pending} onClick={() => run('cancel')}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <>
          {state.devices?.map((d) => (
            <div className="deviceLine" key={d.id}>
              <div>
                {d.name}
                <p>
                  {d.mode === 'revoked'
                    ? 'Disconnect pending'
                    : d.mode === 'read'
                      ? 'Read only'
                      : 'Codex settings'}
                </p>
              </div>
              {remove === d.id ? (
                <>
                  <Button disabled={pending} onClick={() => run('remove', d.id)}>
                    Confirm removal
                  </Button>
                  <Button onClick={() => confirm('')}>Cancel</Button>
                </>
              ) : (
                <>
                  <Button
                    disabled={pending || d.mode === 'revoked'}
                    onClick={() => run('permissions', d.id, d.mode === 'read' ? 'control' : 'read')}
                  >
                    {d.mode === 'read' ? 'Allow control' : 'Make read only'}
                  </Button>
                  <Button disabled={pending} onClick={() => confirm(d.id)}>
                    Disconnect
                  </Button>
                </>
              )}
            </div>
          ))}
          <Button disabled={pending} onClick={() => run('start')}>
            Pair device
          </Button>
        </>
      )}
      {state.check && (
        <Button disabled={pending} onClick={() => run('cancel')}>
          Cancel
        </Button>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
function MobileSettings() {
  const [relay, setRelay] = useState<{ enabled: boolean; installed: boolean }>();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    void window.gleam.mobileRelay().then(setRelay, reportError);
  }, []);
  if (!relay) {
    return <p>Checking the relay…</p>;
  }
  if (!relay.installed) {
    return (
      <p>
        Run <code>gleam setup --host</code> on this Mac to connect an iPhone or iPad.
      </p>
    );
  }
  return (
    <>
      <Switch
        checked={relay.enabled}
        disabled={pending}
        label="Connect a device"
        onChange={async (enabled) => {
          setPending(true);
          try {
            setRelay(await window.gleam.mobileRelay(enabled));
          } catch (error) {
            reportError(error);
          } finally {
            setPending(false);
          }
        }}
      />
      {relay.enabled && <Devices />}
      <p>
        The relay runs even when Gleam is closed. Messages wait on the server while the relay is
        off.
      </p>
    </>
  );
}

export function Preferences({ close }: { close: () => void }) {
  const { agents, claudeHistory, loading, models, preferences: p } = useWorkspace();
  const onlyClaude = models.length > 0 && models.every((m) => isClaude(m.id));
  const [section, show] = useState('appearance');
  return (
    <Dialog
      className="preferences"
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
      open
      size="wide"
      title="Settings"
    >
      <Settings
        actions={<Icon icon={<XIcon />} label="Close settings" onClick={close} />}
        onChange={show}
        sections={onlyClaude ? options.filter((option) => option.value !== 'skills') : options}
        value={section}
      >
        {section === 'skills' ? (
          <SkillsPanel />
        ) : section === 'projects' ? (
          <>
            <Switch
              checked={p.icons}
              label="Use icons from repositories"
              onChange={(icons) => settings({ icons })}
            />
            <Archive />
          </>
        ) : (
          <div className="settingsScroll">
            {section === 'shortcuts' ? (
              <Shortcuts map={p.shortcuts} />
            ) : section === 'connections' ? (
              <Connections>
                <MobileSettings />
              </Connections>
            ) : section === 'appearance' ? (
              <>
                {(['tint', 'tintEnd'] as const).map((key, i) => (
                  <div className="settingLine tintRow" key={key}>
                    <span>{i ? 'Bottom accent' : 'Top accent'}</span>
                    <Swatches
                      label={i ? 'Bottom accent' : 'Top accent'}
                      onChange={(v) => settings({ [key]: v })}
                      value={p[key]}
                    />
                  </div>
                ))}
                <div className="tintSample">
                  <i aria-hidden="true" className="chromeEnd" data-nkzw-accent={p.tintEnd} />
                  <Wordmark />
                  <div>
                    <FolderIcon />
                    Apollo
                  </div>
                  <span>Release checks</span>
                </div>
                <Switch
                  checked={p.extensions}
                  label="Show file extensions in note tabs"
                  onChange={(extensions) => settings({ extensions })}
                />
              </>
            ) : section === 'model' ? (
              <>
                {agents && !agents.remote && (
                  <div className="overrideOption">
                    <div className="modelChoice">
                      <span>Use on this Mac</span>
                      <SegmentedControl
                        disabled={loading}
                        label="Agents on this Mac"
                        onChange={(mode) =>
                          void chooseAgents(
                            mode === 'codex' || mode === 'claude' ? mode : 'auto',
                          ).catch(reportError)
                        }
                        options={[
                          { label: 'Automatic', value: 'auto' },
                          { disabled: !agents.codex, label: 'Codex', value: 'codex' },
                          { disabled: !agents.claude, label: 'Claude Code', value: 'claude' },
                        ]}
                        value={agents.mode}
                      />
                    </div>
                    <p>
                      {agents.mode === 'auto'
                        ? 'Automatic uses all installed agents.'
                        : 'Chats from the other agent stay saved and hidden.'}
                    </p>
                  </div>
                )}
                <ModelControls update={(model) => settings({ model })} value={p.model} />
                <div className="overrideOption">
                  <Switch
                    checked={p.modelOverrides}
                    label="Allow per-chat overrides"
                    onChange={(modelOverrides) => settings({ modelOverrides })}
                  />
                  <p>Show the model picker in the composer.</p>
                </div>
                {claudeHistory !== undefined && (
                  <Switch
                    action={(enabled) => setClaudeHistory(enabled).catch(reportError)}
                    checked={claudeHistory}
                    label="Show Claude Code chats started outside Gleam"
                  />
                )}
              </>
            ) : section === 'review' ? (
              <>
                <div className="settingLine">
                  Mockups
                  <SegmentedControl
                    label="Mockups"
                    onChange={(presentation) =>
                      settings({
                        presentation: presentation === 'preview' ? 'preview' : 'workspace',
                      })
                    }
                    options={[
                      { label: 'Preview', value: 'preview' },
                      { label: 'Workspace', value: 'workspace' },
                    ]}
                    value={p.presentation}
                  />
                </div>
                <div className="settingLine">
                  Open reviews in
                  <SegmentedControl
                    label="Open reviews in"
                    onChange={(v) => settings({ browser: v === 'browser' })}
                    options={[
                      { label: 'Inline', value: 'inline' },
                      { label: 'Browser', value: 'browser' },
                    ]}
                    value={p.browser ? 'browser' : 'inline'}
                  />
                </div>
              </>
            ) : (
              <>
                {!onlyClaude && (
                  <div className="settingLine">
                    <div className="sendKeys">
                      While Codex works
                      <span>
                        <kbd>Enter</kbd> {p.delivery === 'queue' ? 'queues' : 'steers'} ·{' '}
                        <kbd>⌘Enter</kbd> {p.delivery === 'queue' ? 'steers' : 'queues'}
                      </span>
                    </div>
                    <SegmentedControl
                      label="Enter while busy"
                      onChange={(value) =>
                        settings({ delivery: value === 'queue' ? 'queue' : 'steer' })
                      }
                      options={[
                        { label: 'Queue', value: 'queue' },
                        { label: 'Steer', value: 'steer' },
                      ]}
                      value={p.delivery}
                    />
                  </div>
                )}
                <div className="settingLine">
                  Move drafts to pinned note
                  <SegmentedControl
                    label="Move drafts to pinned note"
                    onChange={(capturePlacement) => settings({ capturePlacement })}
                    options={[
                      { label: 'Prepend', value: 'prepend' },
                      { label: 'Append', value: 'append' },
                    ]}
                    value={p.capturePlacement}
                  />
                </div>
                <Switch
                  checked={p.emoji}
                  label="Complete GitHub emoji"
                  onChange={(emoji) => settings({ emoji })}
                />
              </>
            )}
          </div>
        )}
      </Settings>
    </Dialog>
  );
}
