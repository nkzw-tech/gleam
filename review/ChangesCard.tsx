import { Button, Card, ChangeCount } from '@nkzw/design';
import { Path } from '@nkzw/design/path';
import { ArrowsOutSimpleIcon } from '@phosphor-icons/react/ArrowsOutSimple';
import './styles.css';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { CaretUpIcon } from '@phosphor-icons/react/CaretUp';
import { FileCodeIcon } from '@phosphor-icons/react/FileCode';
import { FileCssIcon } from '@phosphor-icons/react/FileCss';
import { FileHtmlIcon } from '@phosphor-icons/react/FileHtml';
import { FileJsIcon } from '@phosphor-icons/react/FileJs';
import { FileMdIcon } from '@phosphor-icons/react/FileMd';
import { FileTsIcon } from '@phosphor-icons/react/FileTs';
import { FileTsxIcon } from '@phosphor-icons/react/FileTsx';
import { GitDiffIcon } from '@phosphor-icons/react/GitDiff';
import { XIcon } from '@phosphor-icons/react/X';
import { useState } from 'react';
import type { Repo, ReviewTarget } from './types.ts';
const icons = new Map(
  Object.entries({
    css: FileCssIcon,
    html: FileHtmlIcon,
    js: FileJsIcon,
    md: FileMdIcon,
    ts: FileTsIcon,
    tsx: FileTsxIcon,
  }),
);
const initial = (repo: Repo): ReviewTarget => ({ scope: repo.scope, sha: repo.latest?.sha });
const score = (p: string) =>
  /^(?:dist|node_modules)\/|(?:\.lock|lock\.yaml|\.min\.js|\.generated\.[a-z]+)$/.test(p) ? 0 : 1;

export function ChangesCard({
  onDismiss,
  onOpen,
  repo,
}: {
  onDismiss: () => void;
  onOpen: (target: ReviewTarget) => void;
  repo: Repo | null;
}) {
  const [more, setMore] = useState(false);
  if (!repo?.files.length) {
    return null;
  }
  const files = repo.files.toSorted(
    (a, b) =>
      score(b.path) - score(a.path) || b.additions + b.deletions - a.additions - a.deletions,
  );
  const additions = files.reduce((sum, f) => sum + f.additions, 0),
    deletions = files.reduce((sum, f) => sum + f.deletions, 0);
  const sep = repo.root.includes('\\') ? '\\' : '/';
  return (
    <Card className="gleamChanges">
      <div className="gleamChangeBar">
        <GitDiffIcon size={17} />
        <strong>
          {files.length} {files.length === 1 ? 'file' : 'files'} changed
        </strong>
        <ChangeCount additions={additions} deletions={deletions} />
        <Button
          icon={<ArrowsOutSimpleIcon />}
          onClick={() => onOpen(initial(repo))}
          variant="quiet"
        >
          Expand
        </Button>
        <Button
          aria-label="Dismiss changes summary"
          icon={<XIcon />}
          iconOnly
          onClick={onDismiss}
          title="Dismiss changes summary"
          variant="quiet"
        />
      </div>
      <div className="gleamFiles">
        {(more || files.length <= 5 ? files : files.slice(0, 4)).map((file) => {
          const Icon = icons.get(file.path.split('.').at(-1) ?? '') ?? FileCodeIcon;
          return (
            <button
              className="gleamFile"
              key={file.path}
              onClick={() => onOpen({ ...initial(repo), path: file.path })}
              title={file.path}
              type="button"
            >
              <Icon size={18} weight="duotone" />
              <Path
                copyValue={repo.root.replace(/[\\/]$/, '') + sep + file.path.replaceAll('/', sep)}
                focusable={false}
                inline
                path={file.path}
              />
              {file.binary ? (
                <small>Binary</small>
              ) : (
                <ChangeCount additions={file.additions} deletions={file.deletions} />
              )}
              <CaretRightIcon size={13} />
            </button>
          );
        })}
      </div>
      {files.length > 5 && (
        <Button
          aria-expanded={more}
          className="gleamMore"
          icon={more ? <CaretUpIcon /> : <CaretDownIcon />}
          onClick={() => setMore(!more)}
          variant="quiet"
        >
          {more ? 'Show fewer files' : 'Show ' + (files.length - 4) + ' more files'}
        </Button>
      )}
    </Card>
  );
}
