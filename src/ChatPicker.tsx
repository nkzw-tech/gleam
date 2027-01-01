import { Button, Dialog, SearchField } from '@nkzw/design';
import { ArrowElbowDownLeftIcon } from '@phosphor-icons/react/ArrowElbowDownLeft';
import { useLayoutEffect, useRef, useState } from 'react';
import { owningMachine, thisMachine } from './destinations.ts';
import { DeviceIcon } from './MachineIcon.tsx';
import { Mark, type Navigation } from './Sidebar.tsx';
import {
  fromThread,
  includeThread,
  projectFor,
  useDirectory,
  useWorkspace,
  type ChatSummary,
} from './state.ts';
import { Excerpt, useThreadSearch } from './ThreadSearch.tsx';
import './chatPicker.css';

function age(updated: number) {
  const minutes = Math.floor((Date.now() - updated) / 60_000);
  if (minutes < 1) {
    return 'now';
  }
  if (minutes < 60) {
    return minutes + 'm';
  }
  if (minutes < 1440) {
    return Math.floor(minutes / 60) + 'h';
  }
  return Math.floor(minutes / 1440) + 'd';
}
export function ChatPicker({
  active,
  close,
  nav,
  recent,
}: {
  active?: string;
  close: () => void;
  nav: Navigation;
  recent: Array<string>;
}) {
  const data = useWorkspace();
  const directory = useDirectory();
  const local = thisMachine(data);
  const [query, change] = useState('');
  const [position, select] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const q = query.trim().toLowerCase();
  const search = useThreadSearch(q);
  const words = q.split(/\s+/);
  function row(chat: ChatSummary, hit?: { itemId?: string; snippet?: string }) {
    const project = projectFor(chat, data.projects);
    if (chat.id === active || !project || project.removed) {
      return;
    }
    const device = owningMachine(data.machines, chat.id) ?? local;
    const title = chat.title.toLowerCase();
    const text = title + ' ' + project.name.toLowerCase() + ' ' + device.name.toLowerCase();
    if (!hit && !words.every((word) => text.includes(word))) {
      return;
    }
    return {
      chat,
      device,
      hit,
      project,
      rank: title.startsWith(q) ? 0 : title.includes(q) ? 1 : 2,
    };
  }
  const order = new Map(recent.map((id, i) => [id, i]));
  const rows = Object.values(directory)
    .flatMap((chat) => row(chat) ?? [])
    .sort(
      (a, b) =>
        a.rank - b.rank ||
        (order.get(a.chat.id) ?? Infinity) - (order.get(b.chat.id) ?? Infinity) ||
        b.chat.updatedAt - a.chat.updatedAt,
    );
  const seen = new Set(rows.map((r) => r.chat.id));
  if (search.current) {
    for (const hit of search.hits) {
      if (!seen.has(hit.thread.id)) {
        const item = row(directory[hit.thread.id] ?? fromThread(hit.thread), hit);
        if (item) {
          rows.push(item);
          seen.add(item.chat.id);
        }
      }
    }
  }
  const index = Math.min(position, search.limit - 1, rows.length - 1);
  const current = rows[index];
  useLayoutEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  function choose(item: typeof current) {
    if (!item) {
      return;
    }
    includeThread(item.chat);
    close();
    nav.select(item.chat.id, undefined, item.hit?.itemId);
  }
  return (
    <Dialog
      className="chatPicker"
      onOpenChange={(open) => {
        if (!open) {
          close();
        }
      }}
      open
      title="Switch chats"
    >
      <div
        className="pickerField"
        onKeyDownCapture={(event) => {
          if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}
      >
        <SearchField
          aria-activedescendant={current ? 'match-' + index : undefined}
          aria-controls="chatMatches"
          autoFocus
          icon
          label="Find a chat"
          onChange={(value) => {
            change(value);
            select(0);
            if (list.current) {
              list.current.scrollTop = 0;
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) {
              return;
            }
            if (e.key === 'Enter') {
              e.preventDefault();
              choose(current);
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              select(
                Math.max(0, Math.min(rows.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))),
              );
            }
          }}
          placeholder="Search chats or projects"
          value={query}
        />
        <Button onClick={close} variant="quiet">
          Esc
        </Button>
      </div>
      <div
        aria-label="Chats"
        className="pickerResults"
        id="chatMatches"
        onScroll={(e) => {
          const el = e.currentTarget;
          if (
            (search.hasMore || rows.length > search.limit) &&
            !search.pending &&
            el.scrollHeight - el.scrollTop - el.clientHeight < 100
          ) {
            search.more();
          }
        }}
        ref={list}
        role="listbox"
      >
        {rows.slice(0, search.limit).map(({ chat, device, hit, project }, i) => (
          <button
            aria-selected={index === i}
            id={'match-' + i}
            key={chat.id}
            onClick={() => choose(rows[i])}
            onMouseMove={() => select(i)}
            role="option"
            tabIndex={-1}
            type="button"
          >
            <Mark auto={data.preferences.icons} project={project} />
            <span>
              <strong>{chat.title}</strong>
              {hit?.snippet ? <Excerpt text={hit.snippet} /> : <small>{project.name}</small>}
            </span>
            {!!data.machines?.length && (
              <small className="pickerDevice">
                <DeviceIcon device={device} />
                {device.name}
              </small>
            )}
            <time>{i === index ? <ArrowElbowDownLeftIcon size={16} /> : age(chat.updatedAt)}</time>
          </button>
        ))}
        {!rows.length && (
          <p role="status">
            {search.pending ? 'Searching…' : q ? 'No matching chats' : 'No other chats'}
          </p>
        )}
      </div>
    </Dialog>
  );
}
