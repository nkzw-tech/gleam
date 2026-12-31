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
export function mergeItems(history: Array<Item>, live: Array<Item>) {
  const items = new Map(history.map((item) => [itemKey(item), item]));
  for (const item of live) {
    items.set(itemKey(item), item);
  }
  return [...items.values()];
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
