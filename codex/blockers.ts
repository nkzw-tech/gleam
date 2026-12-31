import { chmodSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { ThreadReset } from '../agent/protocol.ts';
import { codexEffect } from '../agent/tools.ts';
import type { WireItem, WireTurn } from './protocol.ts';

type Signal = {
  goal?: { status: string; threadId: string };
  item?: WireItem;
  status?: { type: string };
  threadId?: string;
  turn?: WireTurn;
  turnId?: string;
};

// Keep just the verified reason when a prefetched page releases its raw tool output.
export function turnBlocker(turn: WireTurn) {
  const tool = turn.items?.findLast((item) => codexEffect(item)?.kind === 'blocked');
  const data = tool && codexEffect(tool);
  return data?.kind === 'blocked' ? data.reason : undefined;
}

// The desktop client and paired relay may be subscribed to different turns.
// Persist only outstanding reasons, never transcripts or streamed deltas.
export class Blockers {
  private db?: DatabaseSync;
  private dismissed = new Set<string>();
  private pending = new Map<string, { id: string; reason?: string }>();
  private fallback = new Map<string, { goal: boolean; reason: string; turn: string }>();

  constructor(path = ':memory:') {
    try {
      const db = new DatabaseSync(path);
      if (path !== ':memory:' && process.platform !== 'win32') {
        chmodSync(path, 0o600);
      }
      db.exec(`PRAGMA busy_timeout=100;
        CREATE TABLE IF NOT EXISTS dismissed_questions (id TEXT PRIMARY KEY);
        CREATE TABLE IF NOT EXISTS blockers (
          id TEXT PRIMARY KEY, turn TEXT NOT NULL, reason TEXT NOT NULL, goal INTEGER NOT NULL
        )`);
      this.db = db;
    } catch {
      // A profile without a writable cache must still be able to chat.
    }
  }

  // The ID contains only the thread and item IDs, never the question or answer.
  dismissQuestion(id: string) {
    this.dismissed.add(id);
    try {
      this.db?.prepare('INSERT OR IGNORE INTO dismissed_questions VALUES (?)').run(id);
    } catch {
      // Keep the dismissal for this session when the cache is unavailable.
    }
  }

  questionDismissed(id: string) {
    if (this.dismissed.has(id)) {
      return true;
    }
    try {
      return !!this.db?.prepare('SELECT 1 FROM dismissed_questions WHERE id=?').get(id);
    } catch {
      return false;
    }
  }

  reset({ change, threadId }: ThreadReset) {
    this.pending.delete(threadId);
    // A restored conversation can still have a valid unanswered blocker.
    if (change !== 'archive') {
      return this.set(threadId, '');
    }
  }

  disconnect() {
    this.pending.clear();
  }

  snapshot() {
    const reasons = new Map<string, { blocker: string; blockerID: string }>();
    try {
      for (const row of this.db
        ?.prepare("SELECT id, reason, turn FROM blockers WHERE reason != ''")
        .all() ?? []) {
        reasons.set(String(row.id), { blocker: String(row.reason), blockerID: String(row.turn) });
      }
    } catch {
      // The next directory refresh can retry the read.
    }
    for (const [id, entry] of this.fallback) {
      if (entry.reason) {
        reasons.set(id, { blocker: entry.reason, blockerID: entry.turn });
      }
    }
    return reasons;
  }

  visible(id: string) {
    const current = this.get(id);
    return { blocker: current?.reason || undefined, blockerID: current?.turn };
  }

  // Retain the dismissed turn ID so reopening history cannot restore the same alert.
  dismiss(id: string, turn: string) {
    const current = this.get(id);
    if (!current?.reason || current.turn !== turn) {
      return false;
    }
    if (this.db) {
      return !!this.db
        .prepare("UPDATE blockers SET reason='' WHERE id=? AND turn=? AND reason=?")
        .run(id, turn, current.reason).changes;
    }
    this.fallback.set(id, { ...current, reason: '' });
    return true;
  }

  get(id: string) {
    try {
      const row = this.db?.prepare('SELECT * FROM blockers WHERE id=?').get(id);
      if (row) {
        return { goal: !!row.goal, reason: String(row.reason), turn: String(row.turn) };
      }
    } catch {
      // Use the in-memory cache if storage is unavailable.
    }
    return this.fallback.get(id);
  }

  report(id: string, turn: string, reason?: string) {
    return this.set(id, turn, reason);
  }

  private set(id: string, turn: string, reason?: string, goal = false) {
    const old = this.get(id);
    if (reason && old?.reason === '' && old.turn === turn) {
      return;
    }
    if (old?.reason === reason && (!reason || (old?.turn === turn && old.goal === goal))) {
      return;
    }
    try {
      if (this.db) {
        if (reason) {
          this.db
            .prepare('INSERT OR REPLACE INTO blockers VALUES (?,?,?,?)')
            .run(id, turn, reason, Number(goal));
        } else {
          this.db.prepare('DELETE FROM blockers WHERE id=?').run(id);
        }
      } else if (reason) {
        this.fallback.set(id, { goal, reason, turn });
      } else {
        this.fallback.delete(id);
      }
    } catch {
      // Cache failures must never interrupt delivery of Codex events.
    }
    return { blockerID: turn, reason, threadId: id, type: 'blocker' as const };
  }

  // Reconcile only the newest turn on an existing history read.
  reconcile(id: string, turn: WireTurn | (Omit<WireTurn, 'items'> & { reason?: string })) {
    const reason = 'items' in turn ? turnBlocker(turn) : turn.reason;
    if (turn.status === 'failed') {
      return this.set(
        id,
        turn.id,
        turn.error?.message?.trim().replaceAll(/\s+/g, ' ').slice(0, 240) ||
          'The agent could not finish this turn.',
      );
    }
    if (turn.status === 'completed') {
      const reported =
        reason ?? (this.pending.get(id)?.id === turn.id ? this.pending.get(id)?.reason : undefined);
      if (reported) {
        return this.set(id, turn.id, reported);
      }
      const old = this.get(id);
      // A summary can contain final prose but omit the blocker tool entirely.
      if (old && ((old.goal && !old.turn) || old.turn === turn.id)) {
        return;
      }
    }
    return this.set(id, turn.id);
  }

  receive(method: string, p: Signal) {
    const id = p?.threadId ?? p?.goal?.threadId;
    if (!id) {
      return;
    }
    switch (method) {
      case 'thread/closed':
        this.pending.delete(id);
        break;
      case 'thread/status/changed':
        if (p.status?.type === 'active') {
          return this.set(id, '');
        }
        break;
      case 'turn/started':
        if (p.turn) {
          this.pending.set(id, { id: p.turn.id });
          return this.set(id, p.turn.id);
        }
        break;
      case 'item/completed': {
        const data = p.item && codexEffect(p.item);
        if (data?.kind === 'blocked' && p.turnId) {
          const pending = this.pending.get(id);
          if (!pending || pending.id === p.turnId) {
            this.pending.set(id, { id: p.turnId, reason: data.reason });
          }
          break;
        }
        break;
      }
      case 'turn/completed': {
        const pending = this.pending.get(id);
        if (p.turn && (!pending || pending.id === p.turn.id)) {
          const event = this.reconcile(id, p.turn);
          this.pending.delete(id);
          return event;
        }
        break;
      }
      case 'thread/goal/updated':
      case 'thread/goal/cleared': {
        const pending = this.pending.get(id);
        if (pending && p.turnId && pending.id !== p.turnId) {
          return;
        }
        const old = this.get(id);
        if (p.goal?.status === 'blocked') {
          if (!old || old.goal) {
            return this.set(
              id,
              p.turnId ?? '',
              'Codex marked this goal as blocked. Check the latest reply for details.',
              true,
            );
          }
        } else if (old?.goal) {
          return this.set(id, '');
        }
        break;
      }
    }
  }
}
