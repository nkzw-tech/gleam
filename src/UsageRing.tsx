import { Popover } from '@base-ui/react/popover';
import { Button } from '@nkzw/design';
import { Progress } from '@nkzw/design';
import { GaugeIcon } from '@phosphor-icons/react/Gauge';
import { useEffect, useRef, useState } from 'react';
import type { Usage, UsageWindow } from '../agent/protocol.ts';
import type { Route } from './destinations.ts';
import { DeviceIcon } from './MachineIcon.tsx';
import { resetTime } from './resetTime.ts';
import { rpc } from './state.ts';

export function period(minutes: number | null, fallback: string) {
  if (!minutes) {
    return fallback;
  }
  if (minutes === 10_080) {
    return 'Weekly';
  }
  if (minutes === 60) {
    return 'Hourly';
  }
  if (minutes === 1440) {
    return 'Daily';
  }
  return minutes % 60 === 0 ? minutes / 60 + ' hours' : minutes + ' min';
}

function refresh() {
  void rpc('usage', {}).catch(() => {});
}

function ResetTime({ reset }: { reset: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const left = reset - Date.now();
    if (left > 0) {
      const timer = setTimeout(() => setNow(Date.now()), left % 60_000 || 60_000);
      return () => clearTimeout(timer);
    }
  }, [now, reset]);
  const date = new Date(reset);
  return (
    <small>
      <time dateTime={date.toISOString()} title={date.toLocaleString()}>
        {resetTime(reset - now)}
      </time>
    </small>
  );
}

export function WindowDetails({ label, limit }: { label: string; limit: UsageWindow }) {
  return (
    <div className="usageWindow">
      <span>{label}</span>
      {limit.reset != null && <ResetTime key={limit.reset} reset={limit.reset} />}
      <strong>{limit.remaining}%</strong>
      <Progress
        label={label + ' · ' + limit.remaining + '% left'}
        showValue={false}
        value={limit.remaining}
      />
    </div>
  );
}

function agentUsage(name: 'Codex' | 'Claude', usage: Usage) {
  const { primary, secondary } = usage;
  const left =
    primary || secondary ? Math.min(primary?.remaining ?? 100, secondary?.remaining ?? 100) : null;
  return { label: left === null ? 'Unavailable' : left + '% left', left, name, primary, secondary };
}

type AgentUsage = ReturnType<typeof agentUsage>;

function Rings({ agents, size }: { agents: Array<AgentUsage>; size: number }) {
  return (
    <svg aria-hidden height={size} viewBox="0 0 32 32" width={size}>
      {agents
        .filter((agent) => agent.left !== null)
        .map(({ left, name }, index) => {
          const r = index === 0 ? 13 : 7.5;
          return (
            <g data-agent={name.toLowerCase()} fill="none" key={name} strokeWidth={3.5}>
              <circle cx={16} cy={16} r={r} stroke="var(--bd)" />
              {left !== 0 && (
                <circle
                  cx={16}
                  cy={16}
                  pathLength={100}
                  r={r}
                  stroke="var(--usage-color)"
                  strokeDasharray={left + ' 100'}
                  strokeLinecap="round"
                  transform="rotate(-90 16 16)"
                />
              )}
            </g>
          );
        })}
    </svg>
  );
}

export function UsageRing({
  accounts,
  claude,
  codex,
  device,
}: {
  accounts?: () => void;
  claude?: Usage;
  codex?: Usage;
  device?: Route;
}) {
  const remote = device && device.id !== 'local';
  const agents = [];
  if (codex) {
    agents.push(agentUsage('Codex', codex));
  }
  if (claude) {
    agents.push(agentUsage('Claude', claude));
  }
  const [mode, setMode] = useState<'hover' | 'focus' | 'pinned' | null>(null);
  const container = useRef<HTMLElement | null>(null);
  const lastRefresh = useRef(0);
  function inspect() {
    const now = Date.now();
    if (!remote && now - lastRefresh.current >= 30_000) {
      lastRefresh.current = now;
      refresh();
    }
  }
  useEffect(() => {
    const now = Date.now();
    const reset = Math.min(
      ...[
        codex?.primary?.reset,
        codex?.secondary?.reset,
        claude?.primary?.reset,
        claude?.secondary?.reset,
      ].filter((time): time is number => !!time && time > now),
    );
    if (!remote && Number.isFinite(reset)) {
      const timer = setTimeout(refresh, Math.min(reset - now + 1000, 2_147_483_647));
      return () => clearTimeout(timer);
    }
  }, [claude, codex, remote]);
  if (!device && !agents.some((agent) => agent.left !== null)) {
    return null;
  }
  const title = agents.map((agent) => agent.name).join(' and ') + ' usage';
  const summary = agents.map((agent) => agent.name + ' usage · ' + agent.label).join(', ');
  return (
    <Popover.Root
      onOpenChange={(open, details) => {
        if (details.reason === 'trigger-press') {
          setMode(mode === 'pinned' ? null : 'pinned');
        } else if (details.reason === 'trigger-hover') {
          if (mode !== 'pinned' && mode !== 'focus') {
            setMode(open ? 'hover' : null);
          }
        } else if (!open) {
          setMode(null);
        }
      }}
      open={mode !== null}
    >
      <Popover.Trigger
        aria-label={device ? device.name + ' usage · ' + summary : summary}
        className="flat usageButton"
        closeDelay={device ? 160 : 0}
        delay={0}
        onBlur={() => {
          if (mode === 'focus') {
            setMode(null);
          }
        }}
        onFocus={(event) => {
          inspect();
          if (event.currentTarget.matches(':focus-visible') && !mode) {
            setMode('focus');
          }
        }}
        onPointerEnter={inspect}
        openOnHover
        ref={(node: HTMLElement | null) => {
          container.current = node?.closest<HTMLElement>('[data-nkzw-accent]') ?? null;
        }}
        type="button"
      >
        {device && !agents.some((a) => a.left !== null) ? (
          <GaugeIcon size={19} />
        ) : (
          <Rings agents={agents} size={agents.length === 2 ? 22 : 19} />
        )}
      </Popover.Trigger>
      <Popover.Portal className="nkzw-portal" container={container}>
        <Popover.Positioner
          align="end"
          className="nkzw-positioner"
          collisionAvoidance={{ align: 'shift' }}
          collisionPadding={12}
          side="top"
          sideOffset={7}
        >
          <Popover.Popup
            aria-label={title}
            className="nkzw-popup nkzw-popover usageDetails"
            finalFocus={false}
            initialFocus={false}
          >
            {device && (
              <div className="destinationTitle">
                <DeviceIcon device={device} />
                <strong>{device.name}</strong>
              </div>
            )}
            {device && !agents.length && <small>Limits unavailable</small>}
            {agents.length === 2 && (
              <div className="usageHeader">
                <Rings agents={agents} size={54} />
                <div>
                  {agents.map(({ label, name }) => (
                    <div className="usageSummary" data-agent={name.toLowerCase()} key={name}>
                      <span aria-hidden className="agentMark" data-agent={name.toLowerCase()} />
                      <strong>{name}</strong>
                      <strong>{label}</strong>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {agents.map(({ name, primary, secondary }) => (
              <div className="usagePeriods" data-agent={name.toLowerCase()} key={name}>
                <strong>{name}</strong>
                {primary && (
                  <WindowDetails label={period(primary.minutes, 'Primary')} limit={primary} />
                )}
                {secondary && (
                  <WindowDetails label={period(secondary.minutes, 'Secondary')} limit={secondary} />
                )}
                {!primary && !secondary && <small>{name} hasn’t shared its limits.</small>}
              </div>
            ))}
            {device && (
              <Button
                onClick={() => {
                  setMode(null);
                  accounts?.();
                }}
              >
                All accounts
              </Button>
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
