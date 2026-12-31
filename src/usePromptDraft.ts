import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { save, savePromptDraft, stored } from './state.ts';

type Cursor = { base: string; pending?: string };
export function usePromptDraft(id: string, conflict: (text: string) => void) {
  const key = 'draft:' + id;
  const cursor = 'promptRevision:' + id;
  const [draft, edit] = useState(() => (stored(cursor, null) ? '' : stored(key, '')));
  const current = useRef<ReturnType<typeof setTimeout>>(undefined);
  const mounted = useRef(false);
  const busy = useRef(false);
  const repeat = useRef(false);
  const enabled = useRef(true);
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
      const next = await window.gleam.promptDraft(
        id,
        revision ? { base: local.base, revision, text } : undefined,
      );
      const live = stored<Cursor>(cursor, { base: '' });
      if (live.base !== local.base) {
        return;
      }
      enabled.current = !!next;
      if (!next) {
        if (mounted.current) {
          edit(stored(key, ''));
        }
        return;
      }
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
