import { ArrowsOutIcon } from '@phosphor-icons/react/ArrowsOut';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { CaretLeftIcon } from '@phosphor-icons/react/CaretLeft';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { XIcon } from '@phosphor-icons/react/X';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ZoomFrame, ZoomControl, type ZoomProps } from './ImageZoom.tsx';
import { Icon } from './UI.tsx';
import { useImage } from './useImage.ts';

function Thumbnail({
  active,
  cwd,
  label,
  path,
  select,
}: {
  active: boolean;
  cwd: string;
  label: string;
  path: string;
  select: () => void;
}) {
  const ref = useRef<HTMLButtonElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const button = ref.current!;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting), {
      root: button.parentElement,
    });
    observer.observe(button);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (active) {
      ref.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [active]);
  return (
    <button
      aria-label={label}
      aria-pressed={active}
      className="flat"
      onClick={select}
      ref={ref}
      title={label}
      type="button"
    >
      {visible && <ThumbnailImage cwd={cwd} path={path} />}
    </button>
  );
}

function ThumbnailImage({ cwd, path }: { cwd: string; path: string }) {
  const [src] = useImage({ cwd, path, thumbnail: true });
  return src ? <img alt="" src={src} /> : null;
}

export function Filmstrip({
  change,
  close,
  cwd,
  expand,
  expanded,
  index,
  labels,
  open,
  paths,
  select,
  zoom,
}: ZoomProps & {
  close: () => void;
  cwd: string;
  expand: () => void;
  expanded: boolean;
  index: number;
  labels: Map<string, string>;
  open: () => void;
  paths: Array<string>;
  select: (index: number) => void;
}) {
  const path = paths[index];
  const multiple = paths.length > 1;
  return (
    <>
      {!expanded && (
        <div className="row filmBar">
          <strong aria-live="polite" title={path}>
            {labels.get(path) === path ? path.split(/[\\/]/).at(-1) : labels.get(path)}
          </strong>
          {multiple && (
            <span>
              {index + 1} / {paths.length}
            </span>
          )}
          <i />
          <ZoomControl change={change} zoom={zoom} />
          <Icon icon={<ArrowsOutIcon />} label="Expand image" onClick={expand} />
          <Icon icon={<ArrowSquareOutIcon />} label="Open in default app" onClick={open} />
          <Icon icon={<XIcon />} label="Close image preview" onClick={close} />
        </div>
      )}
      <div className="imageStage filmStage">
        <Photo
          change={change}
          cwd={cwd}
          key={path}
          label={labels.get(path)!}
          open={open}
          path={path}
          wash
          zoom={zoom}
        />
        {multiple && (
          <>
            <Icon
              className="filmPrev"
              icon={<CaretLeftIcon />}
              label="Previous image"
              onClick={() => select((index + paths.length - 1) % paths.length)}
            />
            <Icon
              className="filmNext"
              icon={<CaretRightIcon />}
              label="Next image"
              onClick={() => select((index + 1) % paths.length)}
            />
            <div className="filmThumbs">
              {paths.map((p, i) => (
                <Thumbnail
                  active={i === index}
                  cwd={cwd}
                  key={p}
                  label={labels.get(p)!}
                  path={p}
                  select={() => select(i)}
                />
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

export function Photo({
  cache,
  change,
  cwd,
  label,
  open,
  path,
  wash,
  zoom,
}: ZoomProps & {
  cache?: Map<string, string>;
  cwd: string;
  label: string;
  open: () => void;
  path: string;
  wash?: boolean;
}) {
  const [src, setSrc] = useImage({ cache, cwd, path });
  const [ratio, setRatio] = useState(1);
  return src ? (
    <>
      {wash && <img alt="" className="filmWash" src={src} />}
      <ZoomFrame change={change} open={open} ratio={ratio} zoom={zoom}>
        <img
          alt={label}
          draggable={false}
          onError={() => setSrc('')}
          onLoad={({ currentTarget: img }) => setRatio(img.naturalWidth / img.naturalHeight)}
          src={src}
        />
      </ZoomFrame>
    </>
  ) : (
    <span role="status">{src === undefined ? 'Loading image…' : 'Preview unavailable'}</span>
  );
}
