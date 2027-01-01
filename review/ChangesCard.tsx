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
import { Fragment, useState } from 'react';
import { machineId } from '../agent/machines.ts';
import { RemotePatch } from './RemotePatch.tsx';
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
const score = (p: string) =>
  /^(?:dist|node_modules)\/|(?:\.lock|lock\.yaml|\.min\.js|\.generated\.[a-z]+)$/.test(p) ? 0 : 1;

export function ChangesCard({
  onDismiss,
  onOpen,
  repos,
}: {
  onDismiss: () => void;
  onOpen: (target: ReviewTarget) => void;
  repos: Array<Repo>;
}) {
  const groups = repos.flatMap((repo) => {
    const groups = [];
    if (repo.dirty) {
      groups.push({ files: repo.files, repo, scope: 'working' as const });
    }
    if (repo.threadFiles.length) {
      groups.push({ files: repo.threadFiles, repo, scope: 'thread' as const });
    }
    return groups;
  });
  if (!groups.length) {
    return null;
  }
  return (
    <Card className="gleamChanges">
      {groups.map(({ files, repo, scope }, index) => (
        <ChangesGroup
          key={JSON.stringify([repo.root, scope])}
          label={repos.length > 1 || groups.length > 1}
          onDismiss={index === 0 ? onDismiss : undefined}
          onOpen={onOpen}
          repo={repo}
          rows={files}
          scope={scope}
        />
      ))}
    </Card>
  );
}
function ChangesGroup({
  label,
  onDismiss,
  onOpen,
  repo,
  rows,
  scope,
}: {
  label: boolean;
  onDismiss?: () => void;
  onOpen: (target: ReviewTarget) => void;
  repo: Repo;
  rows: Repo['files'];
  scope: 'working' | 'thread';
}) {
  const [more, setMore] = useState(false);
  const initial = { root: repo.root, scope };
  const files = rows.toSorted(
    (a, b) =>
      score(b.path) - score(a.path) || b.additions + b.deletions - a.additions - a.deletions,
  );
  const first = files[0];
  const preview =
    !!machineId(repo.threadId) && first && !first.binary && (first.additions || first.deletions)
      ? first
      : undefined;
  const additions = files.reduce((sum, f) => sum + f.additions, 0),
    deletions = files.reduce((sum, f) => sum + f.deletions, 0);
  const sep = repo.root.includes('\\') ? '\\' : '/';
  return (
    <div className="gleamChangesGroup">
      {label && (
        <div className="gleamRepoTitle">
          <strong title={repo.root}>{repo.label}</strong>
          <span>{scope === 'working' ? 'Working tree' : 'Thread commits'}</span>
        </div>
      )}
      <div className="gleamChangeBar">
        <GitDiffIcon size={17} />
        <strong>
          {files.length} {files.length === 1 ? 'file' : 'files'} changed
        </strong>
        <ChangeCount additions={additions} deletions={deletions} />
        <Button
          icon={<ArrowsOutSimpleIcon />}
          onClick={() => onOpen(preview ? { ...initial, path: preview.path } : initial)}
          variant="quiet"
        >
          Expand
        </Button>
        {onDismiss && (
          <Button
            aria-label="Dismiss changes summary"
            icon={<XIcon />}
            iconOnly
            onClick={onDismiss}
            title="Dismiss changes summary"
            variant="quiet"
          />
        )}
      </div>
      <div className="gleamFiles">
        {(more || files.length <= 5 ? files : files.slice(0, 4)).map((file) => {
          const Icon = icons.get(file.path.split('.').at(-1) ?? '') ?? FileCodeIcon;
          return (
            <Fragment key={file.path}>
              <button
                className="gleamFile"
                onClick={() => onOpen({ ...initial, path: file.path })}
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
              {preview === file && (
                <RemotePatch key={repo.revision} path={preview.path} repo={repo} scope={scope} />
              )}
            </Fragment>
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
    </div>
  );
}
