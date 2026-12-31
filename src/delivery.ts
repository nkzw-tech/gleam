import { observeDelivery } from '../codex/delivery.ts';
export { isUncertainDelivery } from '../codex/delivery.ts';
import type { Item } from '../agent/protocol.ts';
import type { Message, Submission } from './workspaceModel.ts';
export type { Submission } from './workspaceModel.ts';

// A local follow-up may be in both stores if the app quit after dispatch.
// Outbox ownership wins until Codex confirms the receipt or the user intervenes.
export function recoverDelivery(queue: Array<Message>, outbox: Array<Submission>, draft: string) {
  const uncertain = new Set(
    outbox
      .values()
      .filter((m) => m.clientId)
      .map((m) => m.key),
  );
  return {
    queue: queue.filter((m) => !uncertain.has(m.key)),
    recover: outbox.filter(
      (m) => !m.turnId && (m.clientId || (!queue.some((q) => q.key === m.key) && m.text !== draft)),
    ),
  };
}

// A prompt can legitimately repeat. Only receipts after this send's starting
// point count, and each user item can acknowledge at most one submission.
export function outstanding(
  messages: Array<Submission>,
  items: Array<Item>,
  queue?: ReadonlyArray<{ clientId: string }>,
) {
  if (!messages.length) {
    return messages;
  }
  const consumed = new Set<string>();
  // Older outboxes have no starting point. Check the loaded history, since
  // later prompts (including steers) may already have arrived.
  const remaining: Array<Submission> = [];
  for (const message of messages) {
    const { after, text, turnId } = message;
    const { clientId } = message;
    if (clientId) {
      if (observeDelivery('sending', clientId, items, queue) === 'sending') {
        remaining.push(message);
      }
      continue;
    }
    const start = after ? items.findIndex((item) => item.id === after) : -1;
    if (after && start < 0 && !turnId) {
      remaining.push(message);
      continue;
    }
    const receipt = items.find(
      (item, index) =>
        index > start &&
        item.type === 'user' &&
        !item.clientId &&
        (!turnId || turnId === item.turnId) &&
        item.text === text &&
        !consumed.has(item.id),
    );
    if (receipt) {
      consumed.add(receipt.id);
    } else {
      // A later history refresh must not spend the same receipt again.
      const previous = items.findLast(
        (item, index) =>
          index > start &&
          consumed.has(item.id) &&
          item.text === text &&
          (!turnId || turnId === item.turnId),
      );
      remaining.push(previous ? { ...message, after: previous.id } : message);
    }
  }
  return remaining;
}
