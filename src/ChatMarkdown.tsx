import { CopyButton } from '@nkzw/design';
import { Markdown } from '@nkzw/design/markdown';
import { BracketsCurlyIcon } from '@phosphor-icons/react/BracketsCurly';
import { BrowserIcon } from '@phosphor-icons/react/Browser';
import { CodeIcon } from '@phosphor-icons/react/Code';
import { FigmaLogoIcon } from '@phosphor-icons/react/FigmaLogo';
import { FileArchiveIcon } from '@phosphor-icons/react/FileArchive';
import { FilePdfIcon } from '@phosphor-icons/react/FilePdf';
import { FileTextIcon } from '@phosphor-icons/react/FileText';
import { FolderIcon } from '@phosphor-icons/react/Folder';
import { GitlabLogoIcon } from '@phosphor-icons/react/GitlabLogo';
import { GitPullRequestIcon } from '@phosphor-icons/react/GitPullRequest';
import { ImageIcon } from '@phosphor-icons/react/Image';
import { MarkdownLogoIcon } from '@phosphor-icons/react/MarkdownLogo';
import { MusicNotesIcon } from '@phosphor-icons/react/MusicNotes';
import { PlayCircleIcon } from '@phosphor-icons/react/PlayCircle';
import { PresentationIcon } from '@phosphor-icons/react/Presentation';
import { SlackLogoIcon } from '@phosphor-icons/react/SlackLogo';
import { TableIcon } from '@phosphor-icons/react/Table';
import { TerminalIcon } from '@phosphor-icons/react/Terminal';
import { XLogoIcon } from '@phosphor-icons/react/XLogo';
import { YoutubeLogoIcon } from '@phosphor-icons/react/YoutubeLogo';
import { Fragment, useCallback, useState } from 'react';
import { createPortal } from 'react-dom';
import type { PreviewHint } from '../agent/protocol.ts';
import { pullRequest } from '../review/github.ts';
import { fileTarget, imagePath, localLinks, videoPath } from './localLinks.ts';
import { LocalService } from './LocalService.tsx';
import { MetricChart } from './MetricChart.tsx';
import { metrics } from './metrics.ts';
import { quoteBodies } from './quotes.ts';

// Same GitHub mark as Apollo's site header.
function GithubLogoIcon({ className }: { className: string; weight?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      fill="currentColor"
      height="1em"
      viewBox="0 0 16 16"
      width="1em"
    >
      <path d="M8 0a8 8 0 0 0-2.53 15.59c.4.07.55-.17.55-.38v-1.49c-2.23.48-2.7-.95-2.7-.95-.36-.92-.89-1.17-.89-1.17-.72-.5.06-.49.06-.49.8.06 1.22.82 1.22.82.72 1.22 1.88.87 2.34.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.96 0-.88.31-1.59.82-2.15-.08-.2-.35-1.02.08-2.12 0 0 .67-.22 2.2.82A7.7 7.7 0 0 1 8 3.84c.68 0 1.36.09 2 .27 1.52-1.04 2.2-.82 2.2-.82.43 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.08-1.87 3.75-3.65 3.95.29.25.54.74.54 1.49v2.21c0 .21.14.46.55.38A8 8 0 0 0 8 0Z" />
    </svg>
  );
}

const fileIcons = new Map(
  (
    [
      [MarkdownLogoIcon, 'md markdown mdx mdown'],
      [FilePdfIcon, 'pdf'],
      [FileTextIcon, 'txt log rtf doc docx'],
      [FileArchiveIcon, 'zip tar gz tgz bz2 xz 7z rar'],
      [MusicNotesIcon, 'aac m4a mp3 wav flac ogg opus'],
      [TableIcon, 'csv tsv xls xlsx numbers'],
      [PresentationIcon, 'ppt pptx key'],
      [BracketsCurlyIcon, 'json jsonc jsonl yaml yml toml xml plist'],
      [TerminalIcon, 'sh zsh bash fish ps1'],
      [
        CodeIcon,
        'js jsx mjs cjs ts tsx mts cts css scss html htm vue svelte swift rs py go java kt rb php sql c cpp h hpp cs m mm dart',
      ],
    ] as const
  ).flatMap(([icon, extensions]) => extensions.split(' ').map((ext) => [ext, icon] as const)),
);

function linkIcon(link: HTMLAnchorElement) {
  if (link.querySelector('img')) {
    return;
  }
  const href = link.getAttribute('href') ?? '';
  const path = fileTarget(href);
  if (path) {
    if (videoPath(href)) {
      return PlayCircleIcon;
    }
    if (imagePath(href)) {
      return ImageIcon;
    }
    if (/[\\/]$/.test(path)) {
      return FolderIcon;
    }
    const extension = path.match(/\.([a-z0-9]+)(?::\d+){0,2}$/i)?.[1];
    return extension ? fileIcons.get(extension.toLowerCase()) : undefined;
  }
  if (!['http:', 'https:'].includes(link.protocol)) {
    return;
  }
  const host = link.hostname.replace(/\.$/, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    /^127(?:\.\d{1,3}){3}$/.test(host)
  ) {
    return BrowserIcon;
  }
  switch (host.replace(/^www\./, '')) {
    case 'github.com':
      return pullRequest(link.href) ? GitPullRequestIcon : GithubLogoIcon;
    case 'gitlab.com':
      return GitlabLogoIcon;
    case 'youtu.be':
    case 'youtube.com':
      return YoutubeLogoIcon;
    case 'x.com':
    case 'twitter.com':
      return XLogoIcon;
    case 'figma.com':
      return FigmaLogoIcon;
    case 'slack.com':
      return SlackLogoIcon;
  }
}

export function ChatMarkdown({
  charts = false,
  children,
  cwd,
  headingOffset,
  previews,
}: {
  charts?: boolean;
  children: string;
  cwd?: string;
  headingOffset: 2 | 3;
  previews?: ReadonlyMap<string, PreviewHint>;
}) {
  const [tables, setTables] = useState<Array<HTMLTableElement>>([]);
  const compare = charts && children.includes('|');
  const [links, setLinks] = useState<Array<HTMLAnchorElement>>([]);
  const [quotes, setQuotes] = useState<Array<{ target: Element; text: string }>>([]);
  const collect = useCallback(
    (root: HTMLDivElement | null) => {
      if (!root) {
        return;
      }
      if (compare) {
        setTables(Array.from(root.querySelectorAll<HTMLTableElement>('.nkzw-data-table table')));
      }
      setLinks(Array.from(root.querySelectorAll<HTMLAnchorElement>('a[href]')));
      // Apollo renders callouts as notes. They still occupy a quote in the source.
      const targets = root.querySelectorAll('blockquote, .nkzw-note');
      if (!targets.length) {
        setQuotes([]);
        return;
      }
      const bodies = quoteBodies(children);
      setQuotes(
        targets.length === bodies.length
          ? Array.from(targets, (target, index) => ({
              target,
              text: bodies[index],
            })).filter(({ target, text }) => target.matches('blockquote') && text.trim())
          : [],
      );
    },
    [children, compare],
  );
  const markdown = <Markdown headingOffset={headingOffset}>{localLinks(children)}</Markdown>;
  if (
    !compare &&
    !children.includes('>') &&
    !children.includes('[') &&
    !/https?:/i.test(children)
  ) {
    return markdown;
  }
  return (
    <div ref={collect}>
      {markdown}
      {tables.map((table, i) => {
        const target = table.closest('.nkzw-data-table');
        if (!target || table.querySelector('a,button,code,img,input,br')) {
          return null;
        }
        const data = metrics(
          Array.from(table.rows, (row) => Array.from(row.cells, (cell) => cell.textContent.trim())),
        );
        return data
          ? createPortal(<MetricChart data={data} key={children} />, target, 'chart' + i)
          : null;
      })}
      {links.map((link, i) => {
        const Logo = linkIcon(link);
        return Logo ? (
          <Fragment key={i}>
            {createPortal(
              <Logo aria-hidden="true" className="domainIcon" weight="fill" />,
              link,
              'link' + i,
            )}
            {Logo === BrowserIcon &&
              cwd &&
              link.port &&
              !link.username &&
              !link.password &&
              ['localhost', '127.0.0.1', '[::1]'].includes(link.hostname) && (
                <LocalService
                  anchor={link}
                  cwd={previews?.get(link.port)?.folder ?? cwd}
                  script={previews?.get(link.port)?.script}
                />
              )}
          </Fragment>
        ) : null;
      })}
      {quotes.map(({ target, text }, index) =>
        createPortal(
          <div className="quoteCopy">
            <CopyButton iconOnly size="small" text={text} variant="quiet">
              Copy quote as Markdown
            </CopyButton>
          </div>,
          target,
          String(index),
        ),
      )}
    </div>
  );
}
