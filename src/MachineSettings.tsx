import {
  Box,
  Button,
  CopyButton,
  DropdownMenu,
  SegmentedControl,
  Switch,
  TextField,
} from '@nkzw/design';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { PlusIcon } from '@phosphor-icons/react/Plus';
import { useEffect, useState } from 'react';
import { machineIcons, machineId, type Machine, type MachineView } from '../agent/machines.ts';
import { targets, thisMachine, type Route } from './destinations.ts';
import { DeviceIcon } from './MachineIcon.tsx';
import { isClaude } from './models.ts';
import { ungrouped } from './projects.ts';
import { reportError, settings, useWorkspace, useLimits } from './state.ts';
import { period, WindowDetails } from './UsageRing.tsx';

const icons = {
  cloud: 'Cloud',
  cube: 'Virtual machine',
  display: 'Display',
  laptop: 'Laptop',
  mini: 'Mac mini',
  server: 'Server',
  terminal: 'Terminal',
  tower: 'Desktop tower',
};
const phoneOptions = [
  { label: 'Off', value: 'off' },
  { label: 'Read only', value: 'read' },
  { label: 'Control', value: 'control' },
] as const;
function Phone({
  change,
  value,
}: {
  change: (value: Machine['phone']) => void;
  value: Machine['phone'];
}) {
  return (
    <section className="machineGroup">
      <b>Paired phones</b>
      <SegmentedControl
        label="Phone access"
        onChange={(v) => change(v as Machine['phone'])}
        options={[...phoneOptions]}
        value={value}
      />
      {value === 'control' && (
        <p>Paired phones with control access can run commands on this workspace.</p>
      )}
    </section>
  );
}

const pairCommand = 'npx @nkzw/gleam workspace pair';

function Pair({ done }: { done: (id: string) => void }) {
  const [host, changeHost] = useState('');
  const [code, changeCode] = useState('');
  const [phone, setPhone] = useState<Machine['phone']>('off');
  const [error, fail] = useState('');
  const [busy, setBusy] = useState(false);
  async function add() {
    if (busy) {
      return;
    }
    setBusy(true);
    fail('');
    try {
      const views = await window.gleam.machines({ code, host: host.trim(), phone, type: 'add' });
      done(views.find((m) => m.host === host.trim())?.id ?? '');
    } catch (error_) {
      fail(message(error_));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <section className="machineGroup">
        <p>Run this on a trusted computer you can reach over SSH.</p>
        <Box className="machineCode">
          <code>{pairCommand}</code>
          <CopyButton iconOnly size="small" text={pairCommand} variant="quiet">
            Copy pairing command
          </CopyButton>
        </Box>
      </section>
      <label className="machineGroup">
        SSH destination
        <TextField
          autoFocus
          disabled={busy}
          onChange={(e) => changeHost(e.target.value)}
          placeholder="user@hostname"
          value={host}
        />
      </label>
      <label className="machineGroup">
        Pairing code
        <TextField
          autoComplete="one-time-code"
          disabled={busy}
          inputMode="numeric"
          onChange={(e) => changeCode(e.target.value.replaceAll(/\D/g, '').slice(0, 6))}
          placeholder="Six digits"
          value={code}
        />
      </label>
      <Phone change={setPhone} value={phone} />
      {error && <p role="alert">{error}</p>}
      <Button action={add} disabled={busy || !host.trim() || code.length !== 6}>
        Pair workspace
      </Button>
    </>
  );
}
function message(error: unknown) {
  return error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : 'Could not update this workspace.';
}
function MachineEditor({
  device,
  done,
  machine,
}: {
  device: Route;
  done: () => void;
  machine?: MachineView;
}) {
  const { projects } = useWorkspace();
  const [draft, rename] = useState<string>();
  const name = draft ?? device.name;
  const { icon } = device;
  const agents = machine?.agents ?? [];
  const links = machine?.links ?? {};
  const [error, fail] = useState('');
  const [disconnect, confirm] = useState(false);
  const [busy, setBusy] = useState(false);
  function edit(
    fields: Partial<Pick<Machine, 'agents' | 'icon' | 'links' | 'name' | 'phone' | 'wake'>>,
  ) {
    if (!machine) {
      settings({ localMachine: { icon: fields.icon ?? icon, name: fields.name ?? device.name } });
      return;
    }
    void window.gleam
      .machines({ machine: { id: machine.id, ...fields }, type: 'update' })
      .catch(reportError);
  }
  async function apply(action: 'pause' | 'remove' | 'wake') {
    if (!machine || busy) {
      return;
    }
    setBusy(true);
    fail('');
    try {
      const { id } = machine;
      await window.gleam.machines(
        action === 'pause'
          ? { machine: { id, paused: !machine.paused }, type: 'update' }
          : { id, type: action },
      );
      if (action === 'remove') {
        done();
      } else {
        confirm(false);
      }
    } catch (error_) {
      fail(message(error_));
    } finally {
      setBusy(false);
    }
  }
  const local = projects.filter((p) => !p.removed && !machineId(p.id) && p.id !== ungrouped);
  const selection = JSON.stringify(local.map(({ folders, id }) => ({ folders, id })));
  const id = machine?.online ? machine.id : undefined;
  type Matches = Awaited<ReturnType<typeof window.gleam.projectMatches>>;
  const [snapshot, found] = useState<{ origins: Matches; selection: string }>();
  const origins = snapshot?.selection === selection ? snapshot.origins : undefined;
  useEffect(() => {
    if (!id || selection === '[]') {
      return;
    }
    let live = true;
    void window.gleam.projectMatches(id, JSON.parse(selection)).then(
      (result) => {
        if (live) {
          found({ origins: result, selection });
        }
      },
      () => {
        if (live) {
          found({ origins: {}, selection });
        }
      },
    );
    return () => {
      live = false;
    };
  }, [id, selection]);
  if (machine && disconnect) {
    return (
      <>
        <strong>Disconnect {device.name}?</strong>
        <p>
          Chats and files stay on the other machine. To reconnect, you’ll need a new pairing code.
        </p>
        {error && <p role="alert">{error}</p>}
        {!machine.paused && (
          <section className="machineGroup">
            <p>Pause to stop connecting while keeping this workspace paired.</p>
            <Button action={() => apply('pause')} disabled={busy}>
              Pause instead
            </Button>
          </section>
        )}
        <Button action={() => apply('remove')} disabled={busy} tone="danger">
          Disconnect workspace
        </Button>
        <Button disabled={busy} onClick={() => confirm(false)} variant="quiet">
          Cancel
        </Button>
      </>
    );
  }

  return (
    <>
      <section className="machineGroup">
        <div className="machinePreview">
          <TextField
            aria-label="Workspace name"
            maxLength={80}
            onBlur={() => {
              const next = name.trim();
              if (next && next !== device.name) {
                edit({ name: next });
              }
              rename(undefined);
            }}
            onChange={(e) => rename(e.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.currentTarget.blur();
              }
            }}
            value={name}
          />
          <DeviceIcon device={{ icon, name }} size={28} />
        </div>
        <div aria-label="Workspace icon" className="machineIconTray" role="group">
          {machineIcons.map((mark) => (
            <Button
              aria-label={icons[mark]}
              aria-pressed={mark === icon}
              icon={<DeviceIcon device={{ icon: mark, name: icons[mark] }} size={21} />}
              iconOnly
              key={mark}
              onClick={() => edit({ icon: mark })}
              title={icons[mark]}
              variant="quiet"
            />
          ))}
        </div>
      </section>
      {machine && (
        <>
          {machine.error && <p role="alert">{machine.error}</p>}
          <section className="machineGroup">
            <b>Agents on {machine.host}</b>
            {(machine.available ?? machine.agents).map((a) => (
              <Switch
                checked={agents.includes(a)}
                disabled={agents.length === 1 && agents.includes(a)}
                key={a}
                label={a === 'codex' ? 'Codex' : 'Claude Code'}
                onChange={(on) =>
                  edit({ agents: on ? [...agents, a] : agents.filter((v) => v !== a) })
                }
              />
            ))}
          </section>
          <Phone change={(phone) => edit({ phone })} value={machine.phone} />
          <Switch
            checked={!!machine.wake}
            label="Ask before reconnecting"
            onChange={(wake) => edit({ wake })}
          />
          {!!local.length && !!machine.projects.length && (
            <section className="machineGroup">
              <b>Link projects</b>
              {machine.projects.map((remote) => {
                const source = origins?.[remote.id];
                const matches = local.filter((p) =>
                  source?.matches.length
                    ? source.matches.includes(p.id)
                    : (!id || origins !== undefined) &&
                      (!source || source.unknown.includes(p.id)) &&
                      p.name.toLowerCase() === remote.name.toLowerCase(),
                );
                const suggestion = matches.length === 1 ? matches[0] : undefined;
                const choices = suggestion
                  ? [suggestion, ...local.filter((p) => p !== suggestion)]
                  : local;
                const selected = local.find((p) => p.id === links[remote.id]);
                return (
                  <div className="machinePair" key={remote.id}>
                    <span title={remote.folders.join(', ')}>{remote.name}</span>
                    <WorkspaceChoice
                      items={[
                        { label: 'Keep separate', value: '' },
                        ...choices.map((p) => ({
                          disabled: selected !== p && Object.values(links).includes(p.id),
                          label:
                            p.name +
                            (p === suggestion
                              ? source?.matches.length
                                ? ' · Same Git remote'
                                : ' · Same name'
                              : ''),
                          value: p.id,
                        })),
                      ]}
                      label={'Link ' + remote.name}
                      onChange={(id) => {
                        const next = { ...links };
                        if (id) {
                          next[remote.id] = id;
                        } else {
                          delete next[remote.id];
                        }
                        edit({ links: next });
                      }}
                      text={selected?.name ?? 'Keep separate'}
                      value={selected?.id ?? ''}
                    />
                  </div>
                );
              })}
            </section>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {machine && (
        <div className="row">
          {machine.paused && (
            <Button action={() => apply('pause')} disabled={busy}>
              Resume workspace
            </Button>
          )}
          {!machine.online && !machine.paused && (
            <Button action={() => apply('wake')} disabled={busy}>
              Reconnect
            </Button>
          )}
          <i />
          <Button disabled={busy} onClick={() => confirm(true)} variant="quiet">
            Disconnect
          </Button>
        </div>
      )}
    </>
  );
}
function WorkspaceChoice({
  items,
  label,
  onChange,
  text,
  value,
}: {
  items: Array<{ disabled?: boolean; label: string; value: string }>;
  label: string;
  onChange: (value: string) => void;
  text: string;
  value: string;
}) {
  return (
    <DropdownMenu
      align="end"
      items={items}
      label={label}
      onChange={onChange}
      trigger={
        <Button aria-label={label} className="linkProject">
          <span>{text}</span>
          <CaretDownIcon size={14} />
        </Button>
      }
      value={value}
    />
  );
}
function ProjectDefaults() {
  const data = useWorkspace();
  const {
    preferences: { machineDefaults = {} },
    projects,
  } = data;
  return (
    <>
      <p>Right-click the new chat button to choose another destination.</p>
      {projects
        .filter((p) => !p.removed && p.id !== ungrouped)
        .map((project) => {
          const choices = targets(data, project).flatMap(({ device, rows }) =>
            rows.map((row) => ({ id: row.id, name: device.name + ' · ' + row.label })),
          );
          if (choices.length < 2) {
            return null;
          }
          const selected = choices.find((choice) => choice.id === machineDefaults[project.id]);
          return (
            <div className="machinePair" key={project.id}>
              <span>{project.name}</span>
              <WorkspaceChoice
                items={[
                  { label: 'Ask each time', value: '' },
                  ...choices.map(({ id, name }) => ({ label: name, value: id })),
                ]}
                label={'New chats in ' + project.name}
                onChange={(id) =>
                  settings({ machineDefaults: { ...machineDefaults, [project.id]: id } })
                }
                text={selected?.name ?? 'Ask each time'}
                value={selected?.id ?? ''}
              />
            </div>
          );
        })}
    </>
  );
}
export function UsageLimits() {
  const data = useWorkspace();
  const limits = useLimits();
  const list = [{ ...thisMachine(data), ...limits, models: data.models }, ...(data.machines ?? [])];
  return (
    <>
      {(['codex', 'claude'] as const).flatMap((agent) =>
        list.map((device) => {
          const claude = agent === 'claude';
          const name = claude ? 'Claude' : 'Codex';
          const key = device.id + ':' + agent;
          const usage = claude ? device.claudeUsage : device.usage;
          if (!usage && !device.models.some((m) => isClaude(m.id) === claude)) {
            return null;
          }
          return (
            <Box className="machineGroup" key={key}>
              <div className="row">
                <span className="agentMark" data-agent={agent} />
                <strong>
                  {name}
                  {list.length > 1 && ' · ' + device.name}
                </strong>
              </div>
              {usage?.primary && (
                <WindowDetails
                  label={period(usage.primary.minutes, 'Primary')}
                  limit={usage.primary}
                />
              )}
              {usage?.secondary && (
                <WindowDetails
                  label={period(usage.secondary.minutes, 'Secondary')}
                  limit={usage.secondary}
                />
              )}
              {!usage?.primary && !usage?.secondary && <p>Limits unavailable</p>}
            </Box>
          );
        }),
      )}
    </>
  );
}
export function MachineSettings({ page, show }: { page: string; show: (page: string) => void }) {
  const data = useWorkspace();
  const { machines = [] } = data;
  const local = thisMachine(data);
  const remote = machines.find((m) => m.id === page);
  const home = () => show('');
  if (!machines.length) {
    return <Pair done={show} />;
  }
  return (
    <>
      {page === 'add' ? (
        <Pair done={show} />
      ) : page === 'defaults' ? (
        <ProjectDefaults />
      ) : page === local.id || remote ? (
        <MachineEditor device={remote ?? local} done={home} key={page} machine={remote} />
      ) : (
        <>
          <Box className="machineList">
            {([local, ...machines] as Array<Route | MachineView>).map((device) => (
              <Button
                className="machineLine"
                icon={<DeviceIcon device={device} size={23} />}
                key={device.id}
                onClick={() => show(device.id)}
                variant="quiet"
              >
                <span>
                  {device.name}
                  <small>
                    {'online' in device
                      ? device.paused
                        ? 'Paused'
                        : device.online
                          ? device.host
                          : 'Offline'
                      : 'This computer'}
                  </small>
                </span>
                <CaretRightIcon />
              </Button>
            ))}
          </Box>
          <Button icon={<PlusIcon />} onClick={() => show('add')}>
            Add workspace
          </Button>
          <Button onClick={() => show('defaults')}>New chat defaults</Button>
        </>
      )}
    </>
  );
}
