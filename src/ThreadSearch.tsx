import { useEffect, useState } from 'react';
import type { SearchPage } from '../electron/searchIndex.ts';

export function useThreadSearch(query: string, archived = false) {
  const [page, setPage] = useState<
    SearchPage & { failed?: boolean; limit: number; query: string }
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
          setPage({ ...result, limit, query });
          if (result.indexing) {
            timer = window.setTimeout(() => void load(), 750);
          }
        }
      } catch {
        if (live) {
          setPage({ failed: true, hits: [], indexing: false, limit, more: false, query });
        }
      }
    }
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [query, archived, limit]);
  const current = !!query && page?.query === query;
  return {
    current,
    failed: current && page.failed,
    hasMore: current && page.more,
    hits:
      query && page && (current || query.toLowerCase().startsWith(page.query.toLowerCase()))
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
