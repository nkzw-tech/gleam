import type { Usage, UsageWindow } from '../agent/protocol.ts';

type Window = { resetsAt: number | null; usedPercent: number; windowDurationMins: number | null };
export type Limits = {
  limitId?: string | null;
  primary?: Window | null;
  secondary?: Window | null;
};
export type UsageResponse = {
  rateLimits: Limits;
  rateLimitsByLimitId?: Record<string, Limits> | null;
};

// Keep account identifiers, credits and billing metadata out of renderer IPC.
function remaining(value?: Window | null): UsageWindow | undefined {
  if (!value || !Number.isFinite(value.usedPercent)) {
    return;
  }
  return {
    minutes: value.windowDurationMins,
    remaining: Math.min(100, Math.max(0, 100 - value.usedPercent)),
    reset: value.resetsAt ? value.resetsAt * 1000 : null,
  };
}

export function usage(limits: Limits, previous?: Usage): Usage {
  return {
    primary: remaining(limits.primary) ?? previous?.primary,
    secondary: remaining(limits.secondary) ?? previous?.secondary,
  };
}

// A partial live update can arrive while the full account read is in flight.
export function usageSnapshot(limits: Limits, before?: Usage, current?: Usage): Usage {
  const snapshot = usage(limits);
  return {
    primary: before?.primary === current?.primary ? snapshot.primary : current?.primary,
    secondary: before?.secondary === current?.secondary ? snapshot.secondary : current?.secondary,
  };
}
