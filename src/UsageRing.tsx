import { Popover } from '@base-ui/react/popover';
import { Progress } from '@nkzw/design';
import { useEffect, useRef, useState } from 'react';
import type { Usage, UsageWindow } from '../codex/types.ts';
import { resetTime } from './resetTime.ts';
import { rpc } from './state.ts';

function period(minutes: number | null, fallback: string) {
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

function WindowDetails({ label, limit }: { label: string; limit: UsageWindow }) {
  return (
    <div>
      <Progress
        label={label + ' · ' + limit.remaining + '% left'}
        showValue={false}
        value={limit.remaining}
      />
      {limit.reset != null && <ResetTime key={limit.reset} reset={limit.reset} />}
    </div>
  );
}

export function UsageRing({ usage }: { usage: Usage }) {
  const { primary, secondary } = usage;
  const [mode, setMode] = useState<'hover' | 'focus' | 'pinned' | null>(null);
  const container = useRef<HTMLElement | null>(null);
  const lastRefresh = useRef(0);
  function inspect() {
    const now = Date.now();
    if (now - lastRefresh.current >= 30_000) {
      lastRefresh.current = now;
      refresh();
    }
  }
  useEffect(() => {
    const now = Date.now();
    const reset = Math.min(
      ...[primary?.reset, secondary?.reset].filter((time): time is number => !!time && time > now),
    );
    if (Number.isFinite(reset)) {
      const timer = setTimeout(refresh, Math.min(reset - now + 1000, 2_147_483_647));
      return () => clearTimeout(timer);
    }
  }, [primary?.reset, secondary?.reset]);
  if (!primary && !secondary) {
    return null;
  }
  const remaining = Math.min(primary?.remaining ?? 100, secondary?.remaining ?? 100);
  const summary = 'Codex usage · ' + remaining + '% left';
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
        aria-label={summary}
        className="flat usageButton"
        closeDelay={0}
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
        <span
          aria-hidden
          className="nkzw-round"
          style={{ background: `conic-gradient(var(--nkzw-accent) ${remaining}%, var(--bd) 0)` }}
        />
      </Popover.Trigger>
      <Popover.Portal className="nkzw-portal" container={container}>
        <Popover.Positioner align="end" className="nkzw-positioner" side="top" sideOffset={7}>
          <Popover.Popup
            aria-label="Codex usage"
            className="nkzw-popup nkzw-tooltip usageDetails"
            finalFocus={false}
            initialFocus={false}
          >
            {primary && (
              <WindowDetails label={period(primary.minutes, 'Primary')} limit={primary} />
            )}
            {secondary && (
              <WindowDetails label={period(secondary.minutes, 'Secondary')} limit={secondary} />
            )}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
