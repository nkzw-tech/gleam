import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { machineId } from '../agent/machines.ts';
import { save, savePromptDraft, stored } from './state.ts';

// Markdown protects a final space so it survives re-parsing. The native
// composer needs actual whitespace. Leave escaped entities and code alone.
export function promptText(markdown: string) {
  return markdown.endsWith('&#x20;')
    ? markdown.replace(/(?<!\\)(?:&#x20;)+$/, (spaces) => ' '.repeat(spaces.length / 6))
    : markdown;
}

type Cursor = { base: string; pending?: string };
export function usePromptDraft(id: string, conflict: (text: string) => void) {
  const key = 'draft:' + id;
  const cursor = 'promptRevision:' + id;
  const [draft, edit] = useState(() => (stored(cursor, null) ? '' : stored(key, '')));
  const current = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(false);
  const busy = useRef(false);
  const repeat = useRef(false);
  const enabled = useRef(!machineId(id));
  async function sync() {
    if (busy.current) {
      repeat.current = true;
      return;
    }
    busy.current = true;
    try {
      const local = stored<Cursor>(cursor, { base: '' });
      const text = stored(key, '');
      const revision = local.pending;
      const response = await window.gleam.promptDraft(
        id,
        revision ? { base: local.base, revision, text: promptText(text) } : undefined,
      );
      const live = stored<Cursor>(cursor, { base: '' });
      if (live.base !== local.base) {
        return;
      }
      enabled.current = !!response;
      if (!response) {
        if (mounted.current) {
          edit(stored(key, ''));
        }
        return;
      }
      // Keep the editor's Markdown stable on acknowledgement and restore
      // trailing spaces when returning to a phone draft on desktop.
      const next = {
        ...response,
        text: response.text.replace(/ +$/, (spaces) => '&#x20;'.repeat(spaces.length)),
      };
      if (live.pending !== revision) {
        // The editor changed during the round trip. Only advance our own successful write.
        if (revision && next.revision === revision) {
          save(cursor, { ...live, base: revision });
        }
        return;
      }
      if (!mounted.current && next.text !== text) {
        return;
      }
      if (!next.revision && !revision && text) {
        update(text);
        return;
      }
      if (
        !next.retired &&
        (revision || !local.base) &&
        next.revision !== revision &&
        text &&
        next.text !== text
      ) {
        conflict(text);
      }
      if (next.text !== text) {
        savePromptDraft(id, next.text);
      }
      if (next.revision !== local.base || revision) {
        save(cursor, { base: next.revision });
      }
      if (mounted.current) {
        edit(next.text);
      }
    } catch {
      if (mounted.current) {
        edit(stored(key, ''));
      }
    } finally {
      busy.current = false;
      if (repeat.current) {
        repeat.current = false;
        clearTimeout(current.current);
        current.current = undefined;
        void sync();
      }
    }
  }
  function update(text: string) {
    savePromptDraft(id, text);
    edit(text);
    const { base } = stored<Cursor>(cursor, { base: '' });
    if (!enabled.current && !base) {
      return;
    }
    save(cursor, { base, pending: crypto.randomUUID() });
    clearTimeout(current.current);
    if (!text) {
      current.current = undefined;
      void sync();
      return;
    }
    current.current = setTimeout(() => {
      current.current = undefined;
      void sync();
    }, 300);
  }
  const refresh = useEffectEvent(sync);
  useEffect(() => {
    if (machineId(id)) {
      return;
    }
    mounted.current = true;
    void refresh();
    const timer = setInterval(() => {
      if (enabled.current && !current.current) {
        void refresh();
      }
    }, 1200);
    window.addEventListener('focus', refresh);
    return () => {
      mounted.current = false;
      clearInterval(timer);
      window.removeEventListener('focus', refresh);
      if (current.current) {
        clearTimeout(current.current);
        void refresh();
      }
    };
  }, [id]);
  return [draft, update] as const;
}
