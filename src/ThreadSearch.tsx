import { useEffect, useState } from 'react';
import type { SearchPage } from '../electron/searchIndex.ts';
import { useWorkspace } from './state.ts';

export function useThreadSearch(query: string, archived = false) {
  const { agents, claudeHistory } = useWorkspace();
  const scope = agents?.mode + ':' + String(claudeHistory);
  const [page, setPage] = useState<
    SearchPage & { failed?: boolean; limit: number; query: string; scope: string }
  >();
  const [size, setSize] = useState({ limit: 100, query: '' });
  const limit = size.query === query ? size.limit : 100;
  useEffect(() => {
    if (!query) {
      return;
    }
    let live = true;
    let timer = window.setTimeout(() => void load(), 90);
    async function load() {
      try {
        const result = await window.gleam.search({ archived, limit, query });
        if (live) {
          setPage({ ...result, limit, query, scope });
          if (result.indexing) {
            timer = window.setTimeout(() => void load(), 750);
          }
        }
      } catch {
        if (live) {
          setPage({
            failed: true,
            hits: [],
            indexing: false,
            limit,
            more: false,
            query,
            scope,
          });
        }
      }
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, archived, limit, scope]);
  const visible = page?.scope === scope && !!query;
  const current = visible && page?.query === query;
  return {
    current,
    failed: current && page.failed,
    hasMore: current && page.more,
    hits:
      visible && page && (current || query.toLowerCase().startsWith(page.query.toLowerCase()))
        ? page.hits
        : [],
    indexing: current && page.indexing,
    limit,
    more: () => setSize({ limit: limit + 100, query }),
    pending: !!query && (!current || page.limit !== limit),
  };
}
export function Excerpt({ text }: { text: string }) {
  return (
    <small className="searchExcerpt">
      {text.split('\u0001').map((part, i) => {
        if (!i) {
          return part;
        }
        const [match, rest] = part.split('\u0002');
        return (
          <span key={i}>
            <mark>{match}</mark>
            {rest}
          </span>
        );
      })}
    </small>
  );
}
