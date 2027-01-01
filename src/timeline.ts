import type { AgentEvent, Item } from '../agent/protocol.ts';
import { closedTurns, itemKey } from '../agent/workspace.ts';
export function upsertById<T extends { id: string }>(
  items: Array<T>,
  item: T,
  matches: (a: T, b: T) => boolean = (a, b) => a.id === b.id,
) {
  const index = items.findLastIndex((i) => matches(i, item));
  return index === -1 ? [...items, item] : items.with(index, item);
}
// A history read can overlap hundreds of streaming updates. Merge once
// in history order and let live items replace older versions in place.
export function mergeItems(history: Array<Item>, live: Array<Item>, before: Array<Item> = []) {
  // The newest page slides forward as turns start. Cached turns before its
  // first overlap belong behind the history cursor, never after the reply.
  const turns = new Map<string, Map<string, Item>>();
  function add(item: Item) {
    let turn = turns.get(item.turnId);
    if (!turn) {
      turn = new Map();
      turns.set(item.turnId, turn);
    }
    turn.set(item.id, item);
  }
  for (const item of history) {
    add(item);
  }
  const start = live.findIndex((item) => turns.has(item.turnId));
  if (start === -1) {
    // A cold read may have no overlap with the newly streaming turn.
    const cached = new Set(before.map(itemKey));
    for (const item of live) {
      if (!cached.has(itemKey(item))) {
        add(item);
      }
    }
  } else {
    for (let i = start; i < live.length; i++) {
      add(live[i]);
    }
  }
  return Array.from(turns.values()).flatMap((turn) => [...turn.values()]);
}

export function streamEvents(
  applyEvent: (event: AgentEvent) => void,
  schedule: (action: () => void) => number = (action) => requestAnimationFrame(action),
) {
  // A burst of tokens should paint once per frame. Flush before any other
  // event so the authoritative final item always wins, even in a hidden window.
  const closed = closedTurns();
  const buffered = new Map<string, Extract<AgentEvent, { type: 'delta' }>>();
  let frame: number | undefined;
  function flushStream() {
    for (const event of buffered.values()) {
      applyEvent(event);
    }
    buffered.clear();
  }
  return function receive(event: AgentEvent) {
    if (event.type === 'completed') {
      closed.close(event.threadId, event.turnId);
    }
    if (event.type === 'delta') {
      if (closed.has(event.threadId, event.turnId)) {
        return;
      }
      const previous = buffered.get(event.threadId);
      if (previous?.id === event.id && previous.turnId === event.turnId) {
        previous.text += event.text;
        return;
      }
      if (previous) {
        applyEvent(previous);
      }
      buffered.set(event.threadId, { ...event });
      frame ??= schedule(() => {
        frame = undefined;
        flushStream();
      });
      return;
    }
    flushStream();
    applyEvent(event);
  };
}
