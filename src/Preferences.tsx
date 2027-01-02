import {
  AdaptiveSelect,
  Button,
  Dialog,
  Disclosure,
  Popover,
  SearchField,
  SegmentedControl,
  Settings,
  Switch,
  useSearch,
} from '@nkzw/design';
import { ArrowCounterClockwiseIcon } from '@phosphor-icons/react/ArrowCounterClockwise';
import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft';
import { ChatsIcon } from '@phosphor-icons/react/Chats';
import { CommandIcon } from '@phosphor-icons/react/Command';
import { CpuIcon } from '@phosphor-icons/react/Cpu';
import { DesktopIcon } from '@phosphor-icons/react/Desktop';
import { FolderIcon } from '@phosphor-icons/react/Folder';
import { GaugeIcon } from '@phosphor-icons/react/Gauge';
import { GitDiffIcon } from '@phosphor-icons/react/GitDiff';
import { LightningIcon } from '@phosphor-icons/react/Lightning';
import { PlugsConnectedIcon } from '@phosphor-icons/react/PlugsConnected';
import { SparkleIcon } from '@phosphor-icons/react/Sparkle';
import { TrashIcon } from '@phosphor-icons/react/Trash';
import { XIcon } from '@phosphor-icons/react/X';
import { useEffect, useRef, useState } from 'react';
import type { Thread } from '../agent/protocol.ts';
import { Wordmark } from './Brand.tsx';
import { CloudflareSetup, Connections } from './Connections.tsx';
import { owningMachine } from './destinations.ts';
import { DeviceName } from './DeviceName.tsx';
import { MachineSettings, UsageLimits } from './MachineSettings.tsx';
import { chatSelection, isClaude, newChatChoices, selection, showModelPicker } from './models.ts';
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
function EffortSlider({
  onChange,
  options,
  value,
}: {
  onChange: (effort: string) => void;
  options: Array<string>;
  value: string;
}) {
  const index = Math.max(0, options.indexOf(value));
  const labels = options.map((e) => efforts.get(e) ?? e);
  return (
    <label className="effortSlider">
      <span>Reasoning effort</span>
      <span
        className="effortTrack"
        data-compact={options.length > 4 || labels.some((label) => label.length > 8)}
        style={{ '--step': index, '--steps': options.length } as React.CSSProperties}
      >
        <span aria-hidden className="effortThumb">
          {labels[index]}
        </span>
        {labels.map((label, i) => (
          <span
            aria-hidden
            className="effortStop"
            key={options[i]}
            style={{ '--stop': i } as React.CSSProperties}
          >
            {label}
          </span>
        ))}
        <input
          aria-label="Reasoning effort"
          aria-valuetext={labels[index]}
          max={options.length - 1}
          min={0}
          onChange={(e) => onChange(options[e.currentTarget.valueAsNumber])}
          step={1}
          type="range"
          value={index}
        />
      </span>
    </label>
  );
}

function ModelControls({
  catalog,
  claude,
  inline = false,
  update,
  value,
}: {
  catalog?: Array<import('../agent/protocol.ts').Model>;
  claude: boolean;
  inline?: boolean;
  update: (value: Selection) => void;
  value?: Selection;
}) {
  const { models: all } = useWorkspace();
  const models = (catalog ?? all).filter((m) => isClaude(m.id) === claude);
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
      <div className="modelChoice">
        <span>Model</span>
        <AdaptiveSelect
          className={!inline && claude && models.length > 3 ? 'claudeFamilies' : undefined}
          label={claude ? 'Claude model' : 'Codex model'}
          onChange={(id) => update(selection(models, { ...chosen, id })!)}
          options={Array.from(ordered, (m) => ({
            label: claude ? m.name.replace(/^Claude /, '') : m.name,
            value: m.id,
          }))}
          overflow={claude ? 'order' : 'promote'}
          value={model.id}
          wide
        />
      </div>
      {inline && model.efforts.length > 1 ? (
        <EffortSlider
          onChange={(effort) => update({ ...chosen, effort })}
          options={model.efforts}
          value={chosen.effort}
        />
      ) : (
        !!options.length && (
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
        )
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
  const { machines, models: localModels, preferences } = useWorkspace();
  const models = owningMachine(machines, chat.id)?.models ?? localModels;
  const [open, toggle] = useState(false);
  const value = chatSelection(models, chat, preferences);
  if (!value || !showModelPicker(models, preferences)) {
    return null;
  }
  const model = models.find((m) => m.id === value.id)!;
  const claude = isClaude(chat.id);
  const mark = <span aria-hidden className="agentMark" data-agent={claude ? 'claude' : 'codex'} />;
  const name = model.name.replace(/^Claude /, '').replace(/^GPT-[\d.]+[- ]/i, '');
  const effort = efforts.get(value.effort) ?? value.effort;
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
          aria-description={[model.name, effort, value.fast ? '1.5×' : '']
            .filter(Boolean)
            .join(' · ')}
          aria-label="Chat model"
          className="model"
          data-open={open}
          type="button"
        >
          {mark}
          <span className="modelInfo">
            <strong>{name}</strong>
            {effort && <span className="modelEffort">{effort}</span>}
            {value.fast && <LightningIcon aria-label="1.5× speed" weight="fill" />}
          </span>
        </button>
      }
    >
      <div className="row">
        {mark}
        <strong>{claude ? 'Claude' : 'Codex'}</strong>
        <i />
        <Icon
          disabled={!chat.override}
          icon={<ArrowCounterClockwiseIcon />}
          label="Use global defaults"
          onClick={() => updateThread(chat.id, { override: undefined })}
        />
        <Icon icon={<XIcon />} label="Close picker" onClick={() => toggle(false)} />
      </div>
      <ModelControls
        catalog={models}
        claude={claude}
        inline
        update={(override) => updateThread(chat.id, { override })}
        value={value}
      />
    </Popover>
  );
}
const options = [
  { icon: <SparkleIcon />, label: 'Appearance', value: 'appearance' },
  { icon: <CpuIcon />, label: 'Agents', value: 'model' },
  { icon: <ChatsIcon />, label: 'Chat', value: 'chat' },
  { icon: <CommandIcon />, label: 'Shortcuts', value: 'shortcuts' },
  { icon: <LightningIcon />, label: 'Skill picker', value: 'skills' },
  { icon: <GitDiffIcon />, label: 'Reviews', value: 'review' },
  { icon: <FolderIcon />, label: 'Projects', value: 'projects' },
  { icon: <GaugeIcon />, label: 'Usage limits', value: 'accounts' },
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
function Devices({ children }: { children: React.ReactNode }) {
  const [state, set] = useState<PairState>({});
  const [pending, busy] = useState(false);
  const [error, fail] = useState('');
  const [mode, choose] = useState('read');
  const [remove, confirm] = useState('');
  const saves = useRef(Promise.resolve());
  function rename(id: string, name: string, previous: string) {
    const change = (value: string) =>
      set((s) => ({
        ...s,
        devices: s.devices?.map((d) => (d.id === id ? { ...d, name: value } : d)),
      }));
    change(name);
    fail('');
    // Clicking a permission button blurs the name first. Finish the local
    // metadata write before that action reads the same device record.
    saves.current = saves.current.then(async () => {
      try {
        await window.gleam.mobileDevices('rename', id, undefined, name);
      } catch (error) {
        change(previous);
        fail(String(error));
      }
    });
  }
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
      await saves.current;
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
    <>
      <div className="deviceHeading">
        <h3>Your devices</h3>
        {!state.check && !state.qr && (
          <Button disabled={pending} onClick={() => run('start')}>
            {state.devices?.length ? 'Pair another device' : 'Pair device'}
          </Button>
        )}
      </div>
      {children}
      {state.check ? (
        <div className="deviceSetup">
          <strong>Does this match your device?</strong>
          <code>{state.check}</code>
          <SegmentedControl
            label="Device access"
            onChange={choose}
            options={[
              { label: 'Read only', value: 'read' },
              { label: 'Allow control', value: 'control' },
            ]}
            value={mode}
          />
          <p>
            {mode === 'control'
              ? 'This device can send messages, run agents with your Mac’s permissions and approve requests.'
              : 'This device can read your chats and apps.'}
          </p>
          <div className="pairActions">
            <Button disabled={pending} onClick={() => run('cancel')}>
              Cancel
            </Button>
            <Button disabled={pending} onClick={() => run('approve', state.check)}>
              Pair device
            </Button>
          </div>
        </div>
      ) : state.qr ? (
        <div className="deviceSetup">
          <strong>Scan with your iPhone or iPad</strong>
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
        </div>
      ) : (
        state.devices?.map((d) => (
          <div className="deviceLine" key={d.id}>
            <div>
              <DeviceName
                label={'Device name for ' + d.name}
                name={d.name}
                onSave={(name) => rename(d.id, name, d.name)}
              />
              <p>
                {d.mode === 'revoked'
                  ? 'Disconnect pending'
                  : d.mode === 'read'
                    ? 'Read only'
                    : 'Control'}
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
        ))
      )}
      {error && <p role="alert">{error}</p>}
    </>
  );
}
function MobileSettings() {
  const [relay, setRelay] = useState<{ enabled: boolean; installed: boolean }>();
  const [pending, setPending] = useState(false);
  useEffect(() => {
    void window.gleam.mobileRelay().then(setRelay, reportError);
  }, []);
  const heading = <h3>Your devices</h3>;
  if (!relay) {
    return (
      <>
        {heading}
        <p>Checking the relay…</p>
      </>
    );
  }
  if (!relay.installed) {
    return (
      <>
        {heading}
        <p>
          Run <code>gleam setup --host</code> on this Mac to connect your devices.
        </p>
      </>
    );
  }
  const controls = (
    <div className="relaySettings">
      <Switch
        checked={relay.enabled}
        disabled={pending}
        label="Enable the relay"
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
      <p>
        The relay runs even when Gleam is closed. Messages wait on the server while the relay is
        off.
      </p>
    </div>
  );
  return relay.enabled ? (
    <Devices>{controls}</Devices>
  ) : (
    <>
      {heading}
      {controls}
    </>
  );
}

export function Preferences({
  accounts = false,
  close,
}: {
  accounts?: boolean;
  close: () => void;
}) {
  const {
    agents,
    claudeHistory,
    configuration,
    loading,
    machines,
    models,
    preferences: p,
  } = useWorkspace();
  const choices = newChatChoices(models, p);
  const onlyClaude = models.length > 0 && models.every((m) => isClaude(m.id));
  const [section, show] = useState(accounts ? 'accounts' : 'appearance');
  const sections = onlyClaude
    ? options.filter((option) => option.value !== 'skills')
    : [...options];
  if (!agents?.remote) {
    sections.push({
      icon: <DesktopIcon />,
      label: machines?.length ? 'Workspaces' : 'Add workspace',
      value: 'machines',
    });
  }
  const [workspacePage, setWorkspacePage] = useState('');
  const workspaceHeading =
    section === 'machines' && !!machines?.length && workspacePage ? (
      <span className="workspaceHeading">
        <Icon
          icon={<ArrowLeftIcon />}
          label="Back to workspaces"
          onClick={() => setWorkspacePage('')}
        />
        {workspacePage === 'add'
          ? 'Add workspace'
          : workspacePage === 'defaults'
            ? 'New chat defaults'
            : 'Workspace'}
      </span>
    ) : undefined;
  const setup = section === 'cloudflare';
  const actions = <Icon icon={<XIcon />} label="Close settings" onClick={close} />;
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
        actions={actions}
        heading={setup ? null : workspaceHeading}
        onChange={(value) => {
          setWorkspacePage('');
          show(value);
        }}
        sections={sections}
        value={setup ? 'connections' : section}
      >
        {setup ? (
          <CloudflareSetup actions={actions} back={() => show('connections')} />
        ) : section === 'skills' ? (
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
            {section === 'accounts' ? (
              <UsageLimits />
            ) : section === 'machines' ? (
              <MachineSettings key={workspacePage} page={workspacePage} show={setWorkspacePage} />
            ) : section === 'shortcuts' ? (
              <Shortcuts map={p.shortcuts} />
            ) : section === 'connections' ? (
              <Connections onSetup={() => show('cloudflare')}>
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
                {agents && (!agents.remote || agents.claude) && (
                  <div className="overrideOption">
                    <div className="modelChoice">
                      <span>{agents.remote ? 'Use on this runner' : 'Use on this Mac'}</span>
                      <SegmentedControl
                        disabled={loading}
                        label={agents.remote ? 'Agents on this runner' : 'Agents on this Mac'}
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
                        ? agents.remote
                          ? 'Automatic uses all configured agents.'
                          : 'Automatic uses all installed agents.'
                        : 'Chats from the other agent stay saved and hidden.'}
                    </p>
                  </div>
                )}
                {choices && (
                  <div className="agentChoice">
                    <div className="modelChoice">
                      <span>New chat default</span>
                      <SegmentedControl<'ask' | 'codex' | 'claude'>
                        label="New chat default"
                        onChange={(agent) =>
                          settings({ newChatAgent: agent === 'ask' ? undefined : agent })
                        }
                        options={[
                          { label: 'Ask each time', value: 'ask' },
                          { label: 'Codex', value: 'codex' },
                          { label: 'Claude Code', value: 'claude' },
                        ]}
                        value={p.newChatAgent ?? 'ask'}
                      />
                    </div>
                    <p>
                      {p.newChatAgent
                        ? 'Right-click the new chat icon next to a project to choose another agent.'
                        : 'Choose an agent when you start a new chat.'}
                    </p>
                  </div>
                )}
                {models.some((m) => !isClaude(m.id)) && (
                  <section aria-label="Codex settings" className="agentDefaults">
                    <h3>Codex settings</h3>
                    {configuration &&
                      (configuration.details ? (
                        <Disclosure title={configuration.warning}>
                          <p>{configuration.details}</p>
                        </Disclosure>
                      ) : (
                        <p role="status">{configuration.warning}</p>
                      ))}
                    <ModelControls
                      claude={false}
                      update={(codexModel) => settings({ codexModel })}
                      value={p.codexModel}
                    />
                  </section>
                )}
                {models.some((m) => isClaude(m.id)) && (
                  <section aria-label="Claude settings" className="agentDefaults">
                    <h3>Claude settings</h3>
                    <ModelControls
                      claude
                      update={(claudeModel) => settings({ claudeModel })}
                      value={p.claudeModel}
                    />
                    {!agents?.remote && claudeHistory !== undefined && (
                      <Switch
                        action={(enabled) => setClaudeHistory(enabled).catch(reportError)}
                        checked={claudeHistory}
                        label="Show Claude Code chats started outside Gleam"
                      />
                    )}
                  </section>
                )}
                <div className="overrideOption">
                  <Switch
                    checked={showModelPicker(models, p)}
                    label="Allow per-chat overrides"
                    onChange={(modelPicker) => settings({ modelPicker })}
                  />
                  <p>Show the model picker in the composer.</p>
                </div>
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
