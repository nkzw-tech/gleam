import { Button } from '@nkzw/design';
import { useEffect, useRef, useState } from 'react';
import { ChangesCard } from '../../review/ChangesCard.js';
import type { Repo, ReviewContent } from '../../review/types.js';
import { ReviewHeader } from '../../src/ReviewHeader.js';

const changes = [
  {
    additions: 13,
    after: `import { summit } from './stations';

export async function forecast() {
  const cache = await caches.open('ski');
  const url = summit.forecast;
  try {
    const data = await fetch(url);
    if (data.ok) {
      await cache.put(url, data.clone());
    }
    return data;
  } catch (error) {
    const saved = await cache.match(url);
    if (saved) return saved;
    throw error;
  }
}
`,
    before: `import { summit } from './stations';

export async function forecast() {
  return fetch(summit.forecast);
}
`,
    deletions: 1,
    path: 'src/forecast.ts',
  },
  {
    additions: 6,
    after: `export function ForecastView({ forecast }: Props) {
  return (
    <section>
      <Conditions data={forecast} />
      <small>Updated {formatTime(forecast.updatedAt)}</small>
    </section>
  );
}
`,
    before: `export function ForecastView({ forecast }: Props) {
  return <Conditions data={forecast} />;
}
`,
    deletions: 1,
    path: 'src/ForecastView.tsx',
  },
];
const repo: Repo = {
  branch: 'main',
  dirty: true,
  files: changes,
  label: 'Snowboard Trip',
  latest: null,
  revision: 'offline',
  root: 'Snowboard Trip',
  scope: 'working',
  threadCommits: 0,
  threadFiles: [],
  threadId: 'forecast',
  upstream: null,
};
const content: ReviewContent = {
  branch: repo.branch,
  files: changes.map(({ after, before, path }) => ({
    fingerprint: path,
    path,
    sections: [
      {
        binary: false,
        id: path,
        kind: 'unstaged',
        newFile: { contents: after, name: path },
        oldFile: { contents: before, name: path },
        patch: '',
      },
    ],
    status: 'modified',
  })),
  root: repo.root,
  source: { type: 'working-tree' },
};

export function ForecastReview({ back, path }: { back: () => void; path: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const close = (event: MessageEvent) => {
      if (
        event.origin === location.origin &&
        event.source === frame.current?.contentWindow &&
        event.data?.type === 'gleam:close-diff'
      ) {
        back();
      }
    };
    window.addEventListener('message', close);
    return () => window.removeEventListener('message', close);
  }, [back]);
  return (
    <div className="gsReview">
      <ReviewHeader back={back}>
        <div />
      </ReviewHeader>
      <iframe
        className="gsReviewFrame"
        onLoad={(e) => {
          // Start at Codiff’s minimum width, preserving any manual resize.
          try {
            if (!localStorage.getItem('codiff:sidebar-width')) {
              localStorage.setItem('codiff:sidebar-width', '220');
            }
          } catch {
            // Storage can be disabled in private browsing.
          }
          e.currentTarget.contentWindow?.postMessage(
            { content, path, token: path, type: 'gleam:diff' },
            location.origin,
          );
        }}
        ref={frame}
        src="/codiff/frame.html"
        title="Codiff"
      />
    </div>
  );
}

export function ForecastChanges({ select }: { select: (path: string) => void }) {
  const [hidden, hide] = useState(false);
  return (
    <div className="gsChanges">
      <p>Done. You can now check the last saved forecast offline and see when it was updated.</p>
      {hidden ? (
        <Button onClick={() => hide(false)}>Show changes</Button>
      ) : (
        <>
          {' '}
          <ChangesCard
            onDismiss={() => hide(true)}
            onOpen={(target) => {
              select(target.path ?? changes[0].path);
            }}
            repos={[repo]}
          />
          <p>
            Choose <strong>Expand</strong> to review the changes in Codiff, or select a file to open
            it directly.
          </p>
        </>
      )}
    </div>
  );
}
