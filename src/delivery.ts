import type { Item } from '../codex/types.ts';
import type { Message } from './state.ts';

// A prompt can legitimately repeat. Only receipts after this send's starting
// point count, and each user item can acknowledge at most one submission.
export type Submission = Message & {
  after?: string | null;
  clientId?: string;
  queued?: boolean;
  turnId?: string;
};

export function outstanding(messages: Array<Submission>, items: Array<Item>) {
  if (!messages.length) {
    return messages;
  }
  const consumed = new Set<string>();
  // Older outboxes have no starting point. Check the loaded history, since
  // later prompts (including steers) may already have arrived.
  const remaining: Array<Submission> = [];
  for (const message of messages) {
    const { after, text, turnId } = message;
    if (message.clientId) {
      if (!items.some((item) => item.type === 'user' && item.clientId === message.clientId)) {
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
