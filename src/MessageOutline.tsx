import { TableOfContents } from '@nkzw/design';
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';
import type { Item } from '../agent/protocol.ts';
import { reviews } from './artifacts.ts';
import { rpc, updateThread, type Chat } from './state.ts';

const labels = new WeakMap<Item, { id: string; label: string }>();
function entry(item: Item) {
  let result = labels.get(item);
  if (!result) {
    const label = item.text
      .trim()
      .replace(/^#{1,6}\s+/, '')
      .replaceAll(/\s+/g, ' ');
    result = { id: item.id, label: label.length > 160 ? label.slice(0, 159) + '…' : label };
    labels.set(item, result);
  }
  return result;
}
function entries(items: Array<Item>) {
  return items
    .values()
    .filter((item) => item.type === 'user' && item.text)
    .map(entry)
    .toArray();
}

export function MessageOutline({
  cursor,
  following,
  items,
  onChange,
  openMockups,
  outline,
  roots,
  scroll,
  threadId,
}: {
  cursor?: string;
  following: boolean;
  items: Array<Item>;
  onChange: (id: string) => void;
  openMockups: Set<string>;
  outline: Chat['outline'];
  roots: Array<string>;
  scroll: RefObject<HTMLDivElement | null>;
  threadId: string;
}) {
  const [active, setActive] = useState({ animate: false, id: '' });
  const cached = cursor && outline?.cursor === cursor ? outline.entries : undefined;
  const [earlier, setEarlier] = useState<ReturnType<typeof entries>>(cached ?? []);
  // Index the older turns once per conversation without rendering their replies or tool calls.
  const [start] = useState(cached ? undefined : cursor);
  useEffect(() => {
    let canceled = false;
    async function index() {
      const seen = new Set<string>();
      let next = start;
      const pages: Array<ReturnType<typeof entries>> = [];
      while (next && !seen.has(next) && !canceled) {
        seen.add(next);
        const page = await rpc('history', { cursor: next, promptsOnly: true, threadId });
        if (canceled) {
          return;
        }
        pages.push(entries(page.items));
        next = page.cursor;
      }
      if (start && !next && !canceled) {
        const indexed = pages.reverse().flat();
        setEarlier(indexed);
        updateThread(threadId, { outline: { cursor: start, entries: indexed } });
      }
    }
    // Leave manual pagination available if the background index fails.
    void index().catch(() => {});
    return () => {
      canceled = true;
    };
  }, [start, threadId]);
  const recent: Array<{ id: string; label: string; markerColor?: string }> = [];
  const seen = new Set<string>();
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    if (item.type === 'user') {
      recent.push(entry(item));
    } else if (openMockups.size && item.type === 'assistant' && item.text.includes('.htm')) {
      for (const link of reviews(item.text, roots).reverse()) {
        const id = `mockup:${item.id}:${link.path}`;
        if (openMockups.has(id) && !seen.has(link.path)) {
          recent.push({
            id,
            label: 'Open mockup · ' + link.label,
            markerColor: 'var(--choices)',
          });
          seen.add(link.path);
        }
      }
    }
  }
  recent.reverse();
  const known = new Set(recent.map(({ id }) => id));
  const prompts = [...earlier.filter(({ id }) => !known.has(id)), ...recent];
  useLayoutEffect(() => {
    const el = scroll.current;
    if (following || !el || prompts.length < 2) {
      return;
    }
    // The live collection also covers messages that mount when jumping into older history.
    const messages = el.getElementsByClassName('userMessage');
    const sync = () => {
      const top = el.getBoundingClientRect().top + 24;
      let low = 0;
      let high = messages.length;
      if (el.scrollHeight - el.clientHeight - el.scrollTop <= 10) {
        low = high;
      }
      while (low < high) {
        const mid = Math.floor((low + high) / 2);
        if (messages[mid].getBoundingClientRect().top <= top) {
          low = mid + 1;
        } else {
          high = mid;
        }
      }
      const id = messages[Math.max(0, low - 1)]?.getAttribute('data-prompt-id') ?? '';
      // Animate changes between messages only after restoring the initial position.
      setActive((prev) => (prev.id === id ? prev : { animate: !!prev.id, id }));
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    el.addEventListener('scroll', sync);
    return () => {
      observer.disconnect();
      el.removeEventListener('scroll', sync);
    };
  }, [following, scroll, prompts.length]);
  // While pinned, follow the user turn even when Codex replaces its optimistic ID.
  // Pending mockup markers can follow it, so the final entry isn't always a prompt.
  const latest = items.findLast((item) => item.type === 'user');
  return (
    <TableOfContents
      className={!following && active.animate ? undefined : 'measuringOutline'}
      items={prompts}
      label="Your messages"
      onChange={onChange}
      value={following ? (latest?.id ?? active.id) : active.id}
    />
  );
}
