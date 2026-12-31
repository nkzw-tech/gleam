import type { Thread } from '../agent/protocol.ts';
import { recoverDelivery } from './delivery.ts';
import type { References } from './references.ts';
import type { Chat, Message, PendingMockup, Submission } from './workspaceModel.ts';
export function stored<T>(key: string, initial: T): T {
  if (typeof window === 'undefined') {
    return initial;
  }
  try {
    return JSON.parse(localStorage.getItem('gleam:' + key) ?? 'null') ?? initial;
  } catch {
    return initial;
  }
}
export function save<T>(key: string, value: T) {
  localStorage.setItem('gleam:' + key, JSON.stringify(value));
}

export function interrupted(
  id: string,
  pending: Array<Message>,
  outbox: Array<Submission>,
  previous: Array<Submission> = [],
) {
  const result = recoverDelivery(pending, outbox, stored('draft:' + id, ''));
  result.recover.unshift(...previous);
  // Persist the removal before reconciliation clears the matching outbox row.
  if (result.queue.length !== pending.length) {
    save('queue:' + id, result.queue);
  }
  return result;
}
export function fromThread(t: Thread): Chat {
  const { queue, recover } = interrupted(
    t.id,
    stored('queue:' + t.id, []),
    stored('outbox:' + t.id, []),
  );
  return {
    ...t,
    agents: [],
    changeCard: stored('changeCard:' + t.id, undefined),
    hasDraft: !!stored('draft:' + t.id, '').trim(),
    localUnread: stored('unread:' + t.id, false),
    mockups: stored<Array<PendingMockup>>('mockups:' + t.id, []),
    notes: stored('notes:' + t.id, false),
    override: stored('override:' + t.id, undefined),
    paused: !!queue.length,
    queue,
    recover,
    references: stored<References | undefined>('references:' + t.id, undefined),
    resolvedMockups: stored<Array<PendingMockup>>('resolvedMockups:' + t.id, []),
    revision: 0,
    sending: [],
  };
}

export function persistChanges(thread: Chat, fields: Partial<Chat>) {
  const { id } = thread;
  if ('references' in fields) {
    if (fields.references?.length) {
      save('references:' + id, fields.references);
    } else {
      localStorage.removeItem('gleam:references:' + id);
    }
  }
  if ('changeCard' in fields) {
    save('changeCard:' + id, fields.changeCard ?? null);
  }
  if (fields.queue?.length) {
    save('queue:' + id, fields.queue);
  } else if (fields.queue) {
    localStorage.removeItem('gleam:queue:' + id);
  }
  if (fields.sending || fields.recover) {
    save('outbox:' + id, [
      ...(fields.recover ?? thread.recover),
      ...(fields.sending ?? thread.sending).filter((m) => !m.turnId),
    ]);
  }
  if ('localUnread' in fields) {
    if (fields.localUnread) {
      save('unread:' + id, true);
    } else {
      localStorage.removeItem('gleam:unread:' + id);
    }
  }
  if ('override' in fields) {
    save('override:' + id, fields.override ?? null);
  }
  if ('notes' in fields) {
    save('notes:' + id, fields.notes);
  }
}
