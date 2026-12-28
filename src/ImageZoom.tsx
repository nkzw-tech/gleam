import { Scrubber } from '@nkzw/design/scrubber';
import { type ReactNode, useLayoutEffect, useRef } from 'react';

const center = (pos: number, total: number, view: number) =>
  (Math.min(total - view, Math.max(0, pos)) + view / 2) / total;

export const fit = { scale: 1, x: 0.5, y: 0.5 };
export type Zoom = typeof fit;
export type ZoomProps = { change: (value: Zoom) => void; zoom: Zoom };

export function ZoomControl({ change, zoom }: ZoomProps) {
  return (
    <span className="imageScale">
      <Scrubber
        label="Image zoom"
        max={1000}
        min={100}
        onChange={(value) => change(value === 100 ? fit : { ...zoom, scale: value / 100 })}
        pixelsPerStep={1}
        step={2}
        unit="%"
        value={Math.round(zoom.scale * 100)}
      />
    </span>
  );
}

// Chromium delivers macOS trackpad magnification as a cancelable Ctrl+wheel.
export function usePinch(
  ref: React.RefObject<HTMLElement | null>,
  zoom: Zoom,
  change: ZoomProps['change'],
  linked = false,
) {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) {
      return;
    }
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) {
        if (zoom.scale > 1 && !linked) {
          e.preventDefault();
          change({
            ...zoom,
            x: center(el.scrollLeft + e.deltaX, el.scrollWidth, el.clientWidth),
            y: center(el.scrollTop + e.deltaY, el.scrollHeight, el.clientHeight),
          });
        }
        return;
      }
      e.preventDefault();
      const scale = Math.min(10, Math.max(1, zoom.scale * Math.exp(-e.deltaY * 0.012)));
      if (scale === 1) {
        change(fit);
        return;
      }
      if (linked) {
        change({ ...zoom, scale });
        return;
      }
      const frame = el.getBoundingClientRect();
      const image = el.firstElementChild!.getBoundingClientRect();
      if (!image.width || !image.height) {
        return;
      }
      const x =
        (e.clientX - image.left) / image.width -
        ((e.clientX - frame.left - frame.width / 2) * zoom.scale) / (image.width * scale);
      const y =
        (e.clientY - image.top) / image.height -
        ((e.clientY - frame.top - frame.height / 2) * zoom.scale) / (image.height * scale);
      change({ scale, x, y });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  });
}

export function ZoomFrame({
  change,
  children,
  open,
  ratio = 1,
  split = false,
  zoom,
}: ZoomProps & { children: ReactNode; open?: () => void; ratio?: number; split?: boolean }) {
  const frame = useRef<HTMLDivElement>(null);
  const pan = useRef<{ left: number; top: number; x: number; y: number } | null>(null);
  const moved = useRef(false);
  const active = zoom.scale > 1;
  usePinch(frame, zoom, change);
  useLayoutEffect(() => {
    const el = frame.current!;
    function position() {
      el.scrollLeft = el.scrollWidth * zoom.x - el.clientWidth / 2;
      el.scrollTop = el.scrollHeight * zoom.y - el.clientHeight / 2;
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, [zoom]);
  function move(left: number, top: number) {
    const el = frame.current!;
    change({
      ...zoom,
      x: center(left, el.scrollWidth, el.clientWidth),
      y: center(top, el.scrollHeight, el.clientHeight),
    });
  }
  return (
    <div
      className="filmFrame"
      data-zoom={active}
      onClick={(e) => {
        if ((e.detail && moved.current) || split) {
          return;
        }
        if ((e.metaKey || e.ctrlKey) && open) {
          open();
          return;
        }
        if (active) {
          change(fit);
          return;
        }
        const r = e.currentTarget.firstElementChild!.getBoundingClientRect();
        change(
          e.detail
            ? { scale: 3, x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height }
            : { ...fit, scale: 3 },
        );
      }}
      onLostPointerCapture={() => (pan.current = null)}
      onPointerDown={(e) => {
        moved.current = false;
        const el = e.currentTarget;
        if (active && e.button === 0) {
          el.setPointerCapture(e.pointerId);
          pan.current = { left: el.scrollLeft, top: el.scrollTop, x: e.clientX, y: e.clientY };
        }
      }}
      onPointerMove={(e) => {
        const start = pan.current;
        if (!start) {
          return;
        }
        const dx = e.clientX - start.x,
          dy = e.clientY - start.y;
        if (!moved.current && Math.hypot(dx, dy) < 3) {
          return;
        }
        moved.current = true;
        move(start.left - dx, start.top - dy);
      }}
      ref={frame}
    >
      {split ? (
        <div
          className="zoomSplit"
          style={{ height: zoom.scale * 100 + '%', width: zoom.scale * 100 + '%' }}
        >
          {children}
        </div>
      ) : (
        <button
          aria-label={active ? 'Fit photo' : 'Inspect image'}
          className="flat filmPhoto"
          style={{
            aspectRatio: ratio,
            width: `min(${zoom.scale * 100}cqw, ${zoom.scale * 100 * ratio}cqh)`,
          }}
          type="button"
        >
          {children}
        </button>
      )}
    </div>
  );
}
