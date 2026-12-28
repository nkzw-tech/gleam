import { DropdownMenu, SegmentedControl } from '@nkzw/design';
import { ComparisonLens } from '@nkzw/design/comparison-lens';
import { ArrowsOutIcon } from '@phosphor-icons/react/ArrowsOut';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CaretLeftIcon } from '@phosphor-icons/react/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { XIcon } from '@phosphor-icons/react/X';
import { type CSSProperties, type PointerEvent, useEffect, useRef, useState } from 'react';
import { Filmstrip, Photo } from './Filmstrip.tsx';
import { fit, ZoomControl, ZoomFrame, usePinch, type Zoom, type ZoomProps } from './ImageZoom.tsx';
import { comparisonPaths, imagePath, videoPath } from './localLinks.ts';
import { ReviewHeader } from './ReviewHeader.tsx';
import './chatImages.css';
import { Icon } from './UI.tsx';
import { useImage, type ImageProps } from './useImage.ts';

export function galleryFor(link: HTMLAnchorElement) {
  const message = link.closest('.message');
  if (!message) {
    return;
  }
  const video = !!videoPath(link.getAttribute('href')!);
  const pathFor = video ? videoPath : imagePath;
  const labels = new Map<string, string>();
  for (const anchor of message.querySelectorAll<HTMLAnchorElement>('.nkzw-markdown a[href]')) {
    const path = pathFor(anchor.getAttribute('href')!);
    if (path) {
      labels.set(path, anchor.textContent?.trim() || path);
    }
  }
  const comparison = video ? undefined : comparisonPaths(labels);
  const paths = comparison ?? Array.from(labels.keys());
  const index = paths.indexOf(pathFor(link.getAttribute('href')!) ?? '');
  if (index >= 0) {
    return {
      compare: !!comparison,
      index,
      labels,
      link,
      message,
      paths,
      token: performance.now(),
      video,
    };
  }
}
export type Gallery = NonNullable<ReturnType<typeof galleryFor>>;

function Video({ cwd, label, path }: { cwd: string; label: string; path: string }) {
  const [src, set] = useState<string>();
  useEffect(() => {
    let live = true;
    const preview = window.gleam.previewVideo(path, cwd);
    void preview.then(
      (url) => {
        if (live) {
          set(url);
        }
      },
      () => {
        if (live) {
          set('');
        }
      },
    );
    return () => {
      live = false;
      void preview.then((url) => window.gleam.releaseVideo(url)).catch(() => {});
    };
  }, [cwd, path]);
  return src ? (
    <video
      aria-label={label}
      controls
      onError={() => set('')}
      playsInline
      preload="metadata"
      src={src}
    />
  ) : (
    <span role="status">{src === undefined ? 'Loading video…' : 'Preview unavailable'}</span>
  );
}

function Slide({ label, ...props }: ImageProps & { label: string }) {
  const [src, set] = useImage(props);
  if (!src) {
    return (
      <span role="status">{src === undefined ? 'Loading image…' : 'Preview unavailable'}</span>
    );
  }
  return <img alt={label} onError={() => set('')} src={src} />;
}
// The rectangle and both detail views use the same normalized image coordinates.

function clamp(value: number, size: number) {
  return Math.min(100 - size / 2, Math.max(size / 2, value));
}

function LinkedZoom({
  cache,
  change,
  cwd,
  paths,
  zoom,
}: ZoomProps & Pick<ImageProps, 'cache' | 'cwd'> & { paths: Array<string> }) {
  const [before, setBefore] = useImage({ cache, cwd, path: paths[0] });
  const [after, setAfter] = useImage({ cache, cwd, path: paths[1] });
  const [ratio, setRatio] = useState(1);
  const portrait = ratio < 1.2;
  const cropWidth = 44 / zoom.scale;
  const cropHeight = (portrait ? 30 : 56) / zoom.scale;
  const linked = useRef<HTMLDivElement>(null);
  usePinch(linked, zoom, change, true);
  const [point, setPoint] = useState({ x: 50, y: 50 });
  const x = clamp(point.x, cropWidth),
    y = clamp(point.y, cropHeight);
  if (!before || !after) {
    return (
      <span role="status">
        {before === '' || after === '' ? 'Preview unavailable' : 'Loading images…'}
      </span>
    );
  }
  function inspect(event: PointerEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setPoint({
      x: ((event.clientX - rect.left) * 100) / rect.width,
      y: ((event.clientY - rect.top) * 100) / rect.height,
    });
  }
  return (
    <div
      className="linkedZoom"
      data-portrait={portrait}
      ref={linked}
      style={
        { '--crop-ratio': (ratio * cropWidth) / cropHeight, '--ratio': ratio } as CSSProperties
      }
    >
      <button
        aria-label="Inspect image with pointer or arrow keys"
        className="flat zoomOverview"
        onKeyDown={(event) => {
          const step = event.shiftKey ? 1 : 5;
          const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
          const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
          if (dx || dy) {
            event.preventDefault();
            setPoint({ x: x + dx, y: y + dy });
          }
        }}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          inspect(event);
        }}
        onPointerMove={inspect}
        type="button"
      >
        <img
          alt=""
          draggable={false}
          onError={() => setAfter('')}
          onLoad={(event) =>
            setRatio(event.currentTarget.naturalWidth / event.currentTarget.naturalHeight)
          }
          src={after}
        />
        <span
          style={{ height: cropHeight + '%', left: x + '%', top: y + '%', width: cropWidth + '%' }}
        />
      </button>
      {[before, after].map((src, i) => {
        const label = i === 0 ? 'Before' : 'After';
        return (
          <figure key={label}>
            <div>
              <img
                alt={label}
                draggable={false}
                onError={() => (i === 0 ? setBefore('') : setAfter(''))}
                src={src}
                style={{
                  height: 10_000 / cropHeight + '%',
                  left: 50 - (x * 100) / cropWidth + '%',
                  top: 50 - (y * 100) / cropHeight + '%',
                  width: 10_000 / cropWidth + '%',
                }}
              />
            </div>
            <figcaption>{label}</figcaption>
          </figure>
        );
      })}
    </div>
  );
}

export function ChatImages({
  close,
  cwd,
  expanded,
  gallery,
  openFile,
  setExpanded,
  sources,
}: {
  close?: () => void;
  cwd: string;
  expanded: boolean;
  gallery: Pick<Gallery, 'index' | 'labels' | 'compare' | 'paths' | 'video'> & {
    link?: HTMLAnchorElement;
  };
  openFile: (path: string) => void;
  setExpanded?: (value: boolean) => void;
  sources?: Map<string, string>;
}) {
  const { index, labels, link, paths } = gallery;
  const ref = useRef<HTMLElement>(null);
  const [cache] = useState(
    () => sources ?? (gallery.compare ? new Map<string, string>() : undefined),
  );
  const [current, select] = useState(index);
  const [mode, setMode] = useState<'split' | 'pair' | 'linked' | undefined>(
    gallery.compare ? 'linked' : undefined,
  );
  const [views, setViews] = useState<Record<string, Zoom>>({});
  const key = gallery.compare ? (mode === 'linked' ? 'linked' : 'comparison') : String(current);
  const zoom = views[key] ?? fit;
  function change(value: Zoom) {
    setViews((prev) => ({ ...prev, [key]: value }));
  }
  const zoomProps = { change, zoom };
  function back() {
    setExpanded?.(false);
    ref.current?.focus({ preventScroll: true });
  }
  const path = paths[current];
  const view = mode ?? (current === 0 ? 'before' : 'after');
  function slide(i: number) {
    return (
      <Slide cache={cache} cwd={cwd} key={paths[i]} label={labels.get(paths[i])!} path={paths[i]} />
    );
  }
  function imageButton(i: number) {
    const file = paths[i];
    return (
      <div className="gallerySlide" key={file}>
        <Photo
          {...zoomProps}
          cache={cache}
          cwd={cwd}
          label={labels.get(file)!}
          open={() => openFile(file)}
          path={file}
        />
      </div>
    );
  }
  const move = (by: number) => select((i) => (i + by + paths.length) % paths.length);
  const videoNavigation = gallery.video && paths.length > 1 && (
    <>
      <Icon icon={<CaretLeftIcon />} label={'Previous video'} onClick={() => move(-1)} />
      <span>
        {current + 1} / {paths.length}
      </span>
      <Icon icon={<CaretRightIcon />} label={'Next video'} onClick={() => move(1)} />
    </>
  );
  const dismiss = () => {
    close?.();
    link?.focus({ preventScroll: true });
    link?.scrollIntoView({ block: 'nearest' });
  };
  const open = () => openFile(path);
  useEffect(() => {
    if (!link) {
      return;
    }
    ref.current?.focus({ preventScroll: true });
    ref.current?.scrollIntoView({ block: 'nearest' });
  }, [link]);
  useEffect(() => {
    if (expanded) {
      ref.current?.focus({ preventScroll: true });
    }
  }, [expanded]);
  return (
    <section
      aria-label={gallery.video ? 'Video preview' : 'Image preview'}
      className={expanded ? 'chatImages reviewShell' : 'chatImages'}
      data-expanded={expanded}
      onKeyDown={(event) => {
        if (
          (event.target as HTMLElement).tagName === 'VIDEO' &&
          (event.key !== 'Escape' || document.fullscreenElement)
        ) {
          return;
        }
        if (event.defaultPrevented || !event.currentTarget.contains(event.target as Node)) {
          return;
        }
        if ((event.target as HTMLElement).closest('.imageScale')) {
          return;
        }
        if (event.target !== event.currentTarget && event.key !== 'Escape' && gallery.compare) {
          return;
        }
        if (event.key === 'Escape') {
          if (zoom.scale > 1) {
            change(fit);
            event.preventDefault();
            return;
          }
          if (expanded) {
            back();
          } else {
            dismiss();
          }
        } else if (event.key === 'ArrowLeft') {
          setMode(undefined);
          move(-1);
        } else if (event.key === 'ArrowRight') {
          setMode(undefined);
          move(1);
        } else {
          return;
        }
        event.preventDefault();
      }}
      ref={ref}
      tabIndex={-1}
    >
      {expanded && (
        <ReviewHeader back={back}>
          <strong>{gallery.compare ? 'Compare images' : labels.get(path)}</strong>
          <i />
          {!gallery.compare && (
            <>
              {gallery.video
                ? videoNavigation
                : paths.length > 1 && (
                    <span>
                      {current + 1} / {paths.length}
                    </span>
                  )}
              {!gallery.video && <ZoomControl {...zoomProps} />}
              <Icon icon={<ArrowSquareOutIcon />} label="Open in default app" onClick={open} />
            </>
          )}
        </ReviewHeader>
      )}
      {!gallery.compare && !gallery.video ? (
        <Filmstrip
          {...zoomProps}
          close={dismiss}
          cwd={cwd}
          expand={() => setExpanded?.(!expanded)}
          expanded={expanded}
          index={current}
          labels={labels}
          open={open}
          paths={paths}
          select={select}
        />
      ) : (
        <>
          {(!expanded || gallery.compare) && (
            <div className="row">
              {gallery.compare ? (
                <>
                  <div className="nkzw-segments nkzw-adaptive-row comparisonModes">
                    <SegmentedControl
                      className="nkzw-adaptive-items"
                      label="Screenshot"
                      onChange={(v) => {
                        if (v === 'linked') {
                          setMode('linked');
                        } else {
                          setMode(undefined);
                          select(v === 'before' ? 0 : 1);
                        }
                      }}
                      options={[
                        { label: 'Before', value: 'before' },
                        { label: 'Linked zoom', value: 'linked' },
                        { label: 'After', value: 'after' },
                      ]}
                      value={view}
                    />
                    <DropdownMenu
                      align="end"
                      items={[
                        { label: 'Split', value: 'split' },
                        { label: 'Side by side', value: 'pair' },
                      ]}
                      label="Comparison"
                      onChange={(v) => {
                        if (v === 'split' || v === 'pair') {
                          setMode(v);
                        }
                      }}
                      trigger={
                        <button
                          aria-label="Compare screenshots"
                          aria-pressed={mode === 'split' || mode === 'pair'}
                          className="nkzw-button nkzw-adaptive-trigger"
                          type="button"
                        >
                          <CaretDownIcon size={14} weight="bold" />
                        </button>
                      }
                      value={view}
                    />
                  </div>
                  <i />
                  <ZoomControl {...zoomProps} />
                  {!mode && link && (
                    <Icon
                      icon={<ArrowSquareOutIcon />}
                      label="Open in default app"
                      onClick={open}
                    />
                  )}
                  {!expanded && setExpanded && (
                    <Icon
                      icon={<ArrowsOutIcon />}
                      label="Expand comparison"
                      onClick={() => setExpanded?.(true)}
                    />
                  )}
                </>
              ) : (
                videoNavigation
              )}
              {!gallery.compare && (
                <>
                  <strong aria-live="polite" title={path}>
                    {path.split(/[\\/]/).at(-1)}
                  </strong>
                  <Icon
                    icon={<ArrowsOutIcon />}
                    label="Expand video"
                    onClick={() => setExpanded?.(true)}
                  />
                  <Icon icon={<ArrowSquareOutIcon />} label="Open in default app" onClick={open} />
                </>
              )}
              {!expanded && close && (
                <Icon
                  icon={<XIcon />}
                  label={gallery.video ? 'Close video preview' : 'Close image preview'}
                  onClick={dismiss}
                />
              )}
            </div>
          )}
          <div className="imageStage" data-mode={mode}>
            {gallery.video ? (
              <Video cwd={cwd} key={path} label={labels.get(path)!} path={path} />
            ) : mode === 'linked' ? (
              <LinkedZoom {...zoomProps} cache={cache} cwd={cwd} paths={paths} />
            ) : mode === 'split' ? (
              <ZoomFrame {...zoomProps} split>
                <ComparisonLens
                  after={slide(1)}
                  before={slide(0)}
                  label="Compare before and after"
                  variant="split"
                />
              </ZoomFrame>
            ) : mode === 'pair' ? (
              <>
                {imageButton(0)}
                {imageButton(1)}
              </>
            ) : (
              imageButton(current)
            )}
          </div>
        </>
      )}
    </section>
  );
}
