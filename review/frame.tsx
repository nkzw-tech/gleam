import { defaultReviewPreferences, type SharedWalkthroughSnapshot } from '@nkzw/codiff-core';
import { ReviewSurface } from '@nkzw/codiff-core/react';
import '@nkzw/codiff-core/styles.css';
import { createRoot } from 'react-dom/client';
import type { ReviewContent } from './types.ts';

const shellOrigin = location.protocol === 'gleam:' ? 'gleam://app' : location.origin;
const app = createRoot(document.getElementById('root')!);
window.addEventListener('message', (event) => {
  if (
    event.origin !== shellOrigin ||
    event.source !== parent ||
    event.data?.type !== 'gleam:diff'
  ) {
    return;
  }
  const { branch, files, root, source: original } = event.data.content as ReviewContent;
  const source =
    original.type === 'range'
      ? { ...original, base: original.base.slice(0, 7), head: original.head.slice(0, 7) }
      : original.type === 'commit'
        ? { ...original, ref: original.ref.slice(0, 7) }
        : original;
  const now = new Date().toISOString();
  const snapshot: SharedWalkthroughSnapshot = {
    branch,
    codiffVersion: import.meta.env.CODIFF_VERSION,
    exportedAt: now,
    files,
    kind: 'codiff-walkthrough-share',
    preferences: { ...defaultReviewPreferences, diffStyle: 'unified', wordWrap: true },
    repository: { root, source },
    version: 1,
    walkthrough: {
      agent: 'codex',
      chapters: [],
      focus: '',
      generatedAt: now,
      kind: 'narrative',
      repo: { branch, root },
      source,
      support: [],
      title: 'Code review',
      version: 4,
    },
  };
  const sep = root.includes('\\') ? '\\' : '/';
  app.render(
    <ReviewSurface
      copyPath={(path) => root.replace(/[\\/]$/, '') + sep + path.replaceAll('/', sep)}
      initialPath={event.data.path}
      key={event.data.token}
      snapshot={snapshot}
      treeOnly
    />,
  );
});
// The host can mount the frame while switching panels. Accept diffs only
// once the listener is installed, independent of the iframe load event.
parent.postMessage({ type: 'gleam:review-ready' }, shellOrigin);
window.addEventListener('keydown', (event) => {
  if (
    event.key === 'Escape' &&
    !event.defaultPrevented &&
    !document.querySelector('[role="dialog"],[role="menu"]') &&
    !document.activeElement?.matches('input,textarea,[contenteditable]')
  ) {
    parent.postMessage({ type: 'gleam:close-diff' }, shellOrigin);
  }
});
