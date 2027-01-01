import type { MarkdownEditorHandle } from '@nkzw/design-editor';
import { ArrowElbowDownLeftIcon } from '@phosphor-icons/react/ArrowElbowDownLeft';
import { ChartLineUpIcon } from '@phosphor-icons/react/ChartLineUp';
import { ChatCircleIcon } from '@phosphor-icons/react/ChatCircle';
import { FileIcon } from '@phosphor-icons/react/File';
import { LightningIcon } from '@phosphor-icons/react/Lightning';
import { NoteIcon } from '@phosphor-icons/react/Note';
import { PaletteIcon } from '@phosphor-icons/react/Palette';
import { SquaresFourIcon } from '@phosphor-icons/react/SquaresFour';
import type { Editor, TiptapEditorHTMLElement } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react';
import { machineId } from '../agent/machines.ts';
import type { Mention, Skill } from '../agent/protocol.ts';
import { readNotes } from '../notes/state.ts';
import { isClaude } from './models.ts';
import { pickerSkills } from './skillVisibility.ts';
import {
  foldersFor,
  projectFor,
  rpc,
  save,
  stored,
  readChat,
  useDirectory,
  useWorkspace,
  type Chat,
} from './state.ts';
import './mentions.css';

type Option = Mention & { detail: string };
type Menu = { bottom: number; from: number; left: number; prefix: string; rows: Array<Option> };
const icon = (m: Mention) =>
  m.kind === 'chat'
    ? ChatCircleIcon
    : m.kind === 'note'
      ? NoteIcon
      : m.kind === 'file'
        ? FileIcon
        : m.label === '$mockup'
          ? SquaresFourIcon
          : m.label === '$report'
            ? ChartLineUpIcon
            : m.label === '$design'
              ? PaletteIcon
              : LightningIcon;
const basename = (path: string) => path.split(/[\\/]/).at(-1) || path;
const file = (path: string): Option => ({
  detail: path,
  kind: 'file',
  label: '@' + basename(path),
  path,
});
let cache: { cwd: string; result: Promise<Array<Skill>>; until: number } | undefined;
function skills(cwd: string) {
  if (!cache || cache.cwd !== cwd || Date.now() > cache.until) {
    cache = { cwd, result: rpc('skills', { cwd }), until: Date.now() + 60_000 };
  }
  return cache.result;
}

// Apollo serializes markdownInline atoms verbatim. Keep the target out of the
// Markdown so drafts, queued messages and clipboard text stay readable.
const tagKey = new PluginKey('gleamMentions');
function tagPlugin() {
  return new Plugin({
    key: tagKey,
    props: {
      nodeViews: {
        markdownInline(node, view, getPos) {
          const label = String(node.attrs.source);
          const dom = document.createElement('span');
          dom.textContent = label;
          if (!/^[$@]/.test(label)) {
            dom.className = 'nkzw-markdown-source';
            return { dom };
          }
          dom.className = 'nkzw-tags promptToken';
          const pill = document.createElement('span');
          pill.dataset.tag = '';
          const text = document.createElement('span');
          text.textContent = label;
          pill.title = label;
          pill.append(text);
          const button = document.createElement('button');
          button.type = 'button';
          button.textContent = '×';
          button.setAttribute('aria-label', 'Remove ' + label);
          button.onmousedown = (e) => e.preventDefault();
          button.onclick = () => {
            const from = getPos();
            if (from === undefined) {
              return;
            }
            const to = from + node.nodeSize;
            const space = view.state.doc.resolve(to).nodeAfter?.text?.startsWith(' ');
            view.dispatch(view.state.tr.delete(from, space ? to + 1 : to));
            view.focus();
          };
          pill.append(button);
          dom.replaceChildren(pill);
          return { dom, stopEvent: (e) => e.target === button };
        },
      },
    },
  });
}

function rehydrate(editor: Editor, mentions: Array<Mention>) {
  if (!mentions.length) {
    return;
  }
  const tr = editor.state.tr;
  // Match the exact saved positions, never identical words typed as plain text.
  const ranges = mentions
    .flatMap(({ label, positions }) => (positions ?? []).map((from) => ({ from, label })))
    .sort((a, b) => a.from - b.from);
  for (const { from, label } of ranges.reverse()) {
    if (
      from + label.length > tr.doc.content.size ||
      tr.doc.textBetween(from, from + label.length) !== label
    ) {
      continue;
    }
    tr.replaceWith(
      from,
      from + label.length,
      editor.schema.nodes.markdownInline.create({ source: label }),
    );
  }
  if (tr.docChanged) {
    editor.view.dispatch(tr.setMeta('addToHistory', false).setMeta('preventUpdate', true));
  }
}

export function useMentions(
  chat: Chat,
  draft: string,
  host: RefObject<HTMLDivElement | null>,
  handle: RefObject<MarkdownEditorHandle | null>,
) {
  const {
    preferences: { skillVisibility },
  } = useWorkspace();
  const threads = useDirectory();
  const key = 'mentions:' + chat.id;
  const [menu, setMenu] = useState<Menu>();
  const [index, pick] = useState(0);
  const [targets, setTargets] = useState(() => stored<Array<Mention>>(key, []));
  const pending = useRef(true);
  const options = useRef({ chat, skillVisibility, threads });
  useEffect(() => {
    options.current = { chat, skillVisibility, threads };
  }, [chat, skillVisibility, threads]);
  const editor = () =>
    host.current?.querySelector<TiptapEditorHTMLElement>('[contenteditable=true]')?.editor;
  function replace(next: Array<Mention> = []) {
    pending.current = true;
    save(key, next);
    setTargets(next);
  }
  const current = useCallback(() => {
    const positions = new Map<string, Array<number>>();
    let offset = 0;
    host.current
      ?.querySelector<TiptapEditorHTMLElement>('[contenteditable=true]')
      ?.editor?.state.doc.descendants((node, pos) => {
        if (node.type.name === 'markdownInline') {
          const label = String(node.attrs.source);
          const list = positions.get(label) ?? [];
          list.push(pos + offset);
          positions.set(label, list);
          offset += label.length - 1;
        }
      });
    return targets
      .filter((m) => positions.has(m.label))
      .map((m) => ({ ...m, positions: positions.get(m.label) }));
  }, [host, targets]);
  const generation = useRef(0);
  function close() {
    generation.current++;
    setMenu(undefined);
  }
  useEffect(() => {
    const el = host.current!;
    const plugin = tagPlugin();
    let instance: Editor | undefined;
    function bind() {
      const e = el.querySelector<TiptapEditorHTMLElement>('[contenteditable=true]')?.editor;
      if (!e || e === instance) {
        return;
      }
      instance?.off('selectionUpdate', refresh);
      instance = e;
      e.registerPlugin(plugin);
      rehydrate(e, stored(key, []));
      e.on('selectionUpdate', refresh);
      pending.current = false;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const observer = new MutationObserver(bind);
    observer.observe(el, { childList: true, subtree: true });
    bind();
    function sync() {
      const request = ++generation.current;
      const cursor = handle.current?.getCaret();
      const prefix = cursor?.before.match(/(?:^|\s)([$@][^\s$@]*)$/)?.[1];
      if (!cursor || !prefix || !instance || /^\$\d/.test(prefix)) {
        setMenu(undefined);
        return;
      }
      const { chat: t, threads: list } = options.current;
      const q = prefix.slice(1).toLowerCase();
      const from = instance.state.selection.from;
      const rect = cursor.bounds(),
        box = el.getBoundingClientRect();
      const publish = (rows: Array<Option>) => {
        if (request !== generation.current) {
          return;
        }
        const left = Math.min(Math.max(0, rect.left - box.left - 12), Math.max(0, box.width - 296));
        pick(0);
        setMenu(
          rows.length
            ? { bottom: box.bottom - rect.top + 6, from, left, prefix, rows: rows.slice(0, 12) }
            : undefined,
        );
      };
      if (prefix[0] === '$') {
        if (machineId(t.id) || isClaude(t.id)) {
          publish([]);
          return;
        }
        void skills(t.cwd).then(
          (data) =>
            publish(
              pickerSkills(data, options.current.skillVisibility, q).map((s) => ({
                detail: s.description,
                kind: 'skill',
                label: '$' + s.name,
                path: s.path,
              })),
            ),
          () => publish([]),
        );
        return;
      }
      const notes = readNotes(t.id);
      const project = projectFor(t)?.id;
      const matches = (s: string) => s.toLowerCase().includes(q);
      const rows: Array<Option> = notes.tabs.filter(matches).map((path) => ({
        ...file(path),
        detail: (notes.pinned.includes(path) ? 'Pinned note · ' : 'Note · ') + path,
        kind: 'note',
      }));
      for (const thread of Object.values(list)) {
        if (
          thread.id !== t.id &&
          machineId(thread.id) === machineId(t.id) &&
          matches(thread.title) &&
          (project ? projectFor(thread)?.id === project : thread.cwd === t.cwd) &&
          readChat(thread.id)?.items.some((i) => i.type === 'assistant' && i.phase !== 'commentary')
        ) {
          rows.push({
            detail: 'Chat · Latest reply excerpt',
            kind: 'chat',
            label: '@' + thread.title,
            path: thread.id,
          });
          if (rows.length >= 5) {
            break;
          }
        }
      }
      const paths = new Set(rows.map((m) => m.path));
      for (const item of t.items.slice(-50).reverse()) {
        for (const path of item.paths ?? []) {
          if (matches(path) && !paths.has(path) && rows.length < 8) {
            paths.add(path);
            rows.push(file(path));
          }
        }
      }
      publish(rows);
      if (!machineId(t.id) && (q || !rows.length)) {
        timer = setTimeout(() => {
          if (request !== generation.current) {
            return;
          }
          void rpc('findFiles', { query: q, roots: foldersFor(t) ?? [t.cwd] }).then(
            (files) => publish([...rows, ...files.filter((path) => !paths.has(path)).map(file)]),
            () => {},
          );
        }, 100);
      }
    }
    function refresh() {
      clearTimeout(timer);
      sync();
    }
    function onScroll(event: Event) {
      if (!(event.target as Element).closest('.mentionOptions')) {
        close();
      }
    }
    el.addEventListener('focusin', refresh);
    el.addEventListener('focusout', close);
    el.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', close);
    return () => {
      clearTimeout(timer);
      close();
      observer.disconnect();
      if (instance && !instance.isDestroyed) {
        instance.off('selectionUpdate', refresh);
        instance.unregisterPlugin(tagKey);
      }
      el.removeEventListener('focusin', refresh);
      el.removeEventListener('focusout', close);
      el.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', close);
    };
  }, [host, handle, key]);
  useEffect(() => {
    if (!pending.current) {
      return;
    }
    const e =
      host.current?.querySelector<TiptapEditorHTMLElement>('[contenteditable=true]')?.editor;
    if (e) {
      pending.current = false;
      rehydrate(e, targets);
    }
  }, [targets, host]);
  useEffect(() => {
    if (!pending.current && targets.length) {
      save(key, current());
    }
  }, [draft, targets, key, current]);
  function accept(option: Option) {
    const e = editor();
    if (
      !e ||
      !menu ||
      e.state.selection.from !== menu.from ||
      !handle.current?.getCaret()?.before.endsWith(menu.prefix)
    ) {
      return;
    }
    close();
    const { kind, path } = option;
    let { label } = option;
    if (current().some((t) => t.label === label && t.path !== path)) {
      label += ' (' + path + ')';
    }
    const excerpt =
      kind === 'chat'
        ? readChat(path)
            ?.items.findLast((i) => i.type === 'assistant' && i.phase !== 'commentary')
            ?.text.slice(0, 2000)
        : undefined;
    const next = [...targets.filter((t) => t.label !== label), { excerpt, kind, label, path }];
    save(key, next);
    setTargets(next);
    const rest = e.state.selection.$from.nodeAfter?.text ?? '';
    e.chain()
      .focus()
      .insertContentAt({ from: menu.from - menu.prefix.length, to: menu.from }, [
        { attrs: { source: label }, type: 'markdownInline' },
        ...(/^\s|^[.,!?]/.test(rest) ? [] : [{ text: ' ', type: 'text' }]),
      ])
      .run();
  }
  function handleKey(event: KeyboardEvent) {
    if (
      !menu ||
      event.nativeEvent.isComposing ||
      event.shiftKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    ) {
      return false;
    }
    if (event.key === 'Escape') {
      close();
    } else if (event.key === 'Tab' || event.key === 'Enter') {
      accept(menu.rows[index]);
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const n = menu.rows.length;
      pick((index + n + (event.key === 'ArrowDown' ? 1 : -1)) % n);
    } else {
      return false;
    }
    event.preventDefault();
    event.stopPropagation();
    return true;
  }
  return {
    current,
    handleKey,
    popup: menu && (
      <div
        aria-label={menu.prefix.startsWith('$') ? 'Skills' : 'Context'}
        className="mentionOptions folderOptions"
        onMouseDown={(e) => e.preventDefault()}
        role="listbox"
        style={{ bottom: menu.bottom, left: menu.left }}
      >
        {menu.rows.map((row, i) => {
          const Icon = icon(row);
          return (
            <button
              aria-selected={i === index}
              className="flat"
              key={row.kind + row.path}
              onClick={() => accept(row)}
              onMouseMove={() => pick(i)}
              ref={(el) => {
                if (el && i === index) {
                  const box = el.parentElement!;
                  if (el.offsetTop < box.scrollTop) {
                    box.scrollTop = el.offsetTop;
                  } else if (el.offsetTop + el.offsetHeight > box.scrollTop + box.clientHeight) {
                    box.scrollTop = el.offsetTop + el.offsetHeight - box.clientHeight;
                  }
                }
              }}
              role="option"
              tabIndex={-1}
              title={row.detail}
              type="button"
            >
              <i>
                <Icon size={18} />
              </i>
              <span>
                <strong>{row.label}</strong>
                <small>{row.detail}</small>
              </span>
              {i === index && <ArrowElbowDownLeftIcon size={15} />}
            </button>
          );
        })}
      </div>
    ),
    replace,
  };
}
