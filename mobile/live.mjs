import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { answerText } from '../codex/blocker.ts';

// Tickets only live on the authenticated Mac. They name the exact row the
// phone rendered, so a reconnect or missed edit always falls back to a page.
/** @typedef {{id:string,turnId:string,text:string,images?:{id:string,label:string}[],previews?:{id:string,label:string,kind:string}[]}} Row */
/** @typedef {{thread:string,key:Buffer,row?:Row,expires:number,wake?:()=>void,dirty?:boolean,active?:boolean}} Ticket */
export class LiveUpdates {
  /** @type {Map<string,Ticket>} */
  tickets = new Map();
  directory = '';
  /** @type {Set<()=>void>} */
  directoryListeners = new Set();

  /** @param {string} thread @param {Buffer} key @param {Row} [row] */
  subscribe(thread, key, row) {
    const now = Date.now();
    for (const [id, ticket] of this.tickets) {
      if (ticket.expires <= now) {
        this.tickets.delete(id);
        ticket.wake?.();
      }
    }
    if (this.tickets.size >= 64) {
      return;
    }
    const id = randomUUID();
    this.tickets.set(id, { active: !!row, expires: now + 20_000, key, row, thread });
    return id;
  }

  /** @param {string} [thread] @param {boolean} [delta] */
  signal(thread, delta = false) {
    for (const [id, ticket] of this.tickets) {
      if (thread && ticket.thread !== thread) {
        continue;
      }
      if (!delta) {
        this.tickets.delete(id);
      }
      ticket.dirty = true;
      ticket.wake?.();
    }
  }

  /** @param {string} revision */
  published(revision) {
    this.directory = revision;
    for (const wake of this.directoryListeners) {
      wake();
    }
  }

  /** @param {string} revision */
  async directoryChange(revision) {
    if (!this.directory || this.directoryListeners.size >= 12) {
      return {};
    }
    if (revision === this.directory) {
      await new Promise((resolve) => {
        const wake = () => {
          clearTimeout(timer);
          this.directoryListeners.delete(wake);
          resolve(undefined);
        };
        const timer = setTimeout(wake, 7500);
        this.directoryListeners.add(wake);
      });
    }
    return { directory: this.directory };
  }

  /** @param {string} id @param {string} thread @param {Buffer} key @param {{get:(id:string)=>Row|undefined}} streams @param {((row:Row)=>void|Promise<void>)=} render */
  async next(id, thread, key, streams, render) {
    const ticket = this.tickets.get(id);
    if (
      !ticket ||
      ticket.thread !== thread ||
      !ticket.key.equals(key) ||
      ticket.wake ||
      ticket.expires <= Date.now()
    ) {
      return {};
    }
    // Claim the ticket even when a delta arrived between requests.
    if (ticket.dirty) {
      ticket.wake = () => {};
    } else {
      await new Promise((resolve) => {
        const timer = setTimeout(() => resolve(undefined), ticket.active ? 1500 : 6500);
        ticket.wake = () => {
          clearTimeout(timer);
          resolve(undefined);
        };
      });
    }
    if (
      !ticket.dirty &&
      !ticket.active &&
      ticket.expires - Date.now() > 6500 &&
      this.tickets.has(id)
    ) {
      ticket.wake = undefined;
      return { live: id, unchanged: true };
    }
    // Batch a burst of tokens, including those received between requests.
    if (ticket.dirty) {
      await delay(render ? 24 : 65);
    }
    if (!this.tickets.delete(id) || !ticket.dirty) {
      return {};
    }
    const current = streams.get(thread);
    const row = ticket.row;
    if (!current || !row || row.id !== current.id || row.turnId !== current.turnId) {
      return {};
    }
    const text = answerText(current.text, undefined, true);
    // Only reproject links on streaming clients. A raw prefix mismatch
    // without a link may indicate that the page is ahead of our local stream.
    const links = text.includes('](');
    if (links ? !render : !text.startsWith(row.text)) {
      return {};
    }
    const next = { ...current, text };
    // Subscribe before the first await. A delta during a preview read marks
    // the continuation dirty. A completion or question invalidates it.
    const live = this.subscribe(thread, key, next);
    if (!live) {
      return {};
    }
    if (links && render) {
      try {
        await render(next);
      } catch (error) {
        this.tickets.delete(live);
        throw error;
      }
      if (!this.tickets.has(live)) {
        return {};
      }
    }
    if (
      render &&
      (!next.text.startsWith(row.text) ||
        JSON.stringify(next.images) !== JSON.stringify(row.images) ||
        JSON.stringify(next.previews) !== JSON.stringify(row.previews))
    ) {
      return { item: row.id, live, replacement: next, turnId: row.turnId };
    }
    return { append: next.text.slice(row.text.length), item: row.id, live, turnId: row.turnId };
  }
}
