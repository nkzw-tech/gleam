import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { save, stored } from './state.ts';

const minimum = { chat: 400, notes: 280, projects: 232 };

export function projectsLayout(width: number, notes: boolean) {
  const reserve = minimum.chat + (notes ? minimum.notes : 0);
  // Keep the desktop inset when docked and a clickable backdrop when overlaid.
  const small = width < 730 || width < minimum.projects + reserve + 8;
  return { reserve: small ? 64 : reserve, small };
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, Math.round(value)));

export function ResizableSidebar({
  children,
  panel,
  reserve = minimum.chat,
}: {
  children: ReactNode;
  panel: 'projects' | 'notes';
  reserve?: number;
}) {
  const projects = panel === 'projects';
  const direction = projects ? 1 : -1;
  const label = projects ? 'Projects' : 'Notes';
  const key = panel + 'Width';
  const container = useRef<HTMLElement>(null);
  const drag = useRef<{ width: number; x: number } | null>(null);
  const [preferred, setPreferred] = useState(() => stored<number | null>(key, null));
  const [preview, setPreview] = useState<number>();
  const [available, setAvailable] = useState(innerWidth);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) => setAvailable(entry.contentRect.width));
    observer.observe(container.current!.parentElement!);
    return () => observer.disconnect();
  }, []);
  const min = minimum[panel];
  const max = Math.max(min, Math.min(projects ? 640 : 960, Math.floor(available) - reserve));
  const automatic = projects
    ? clamp(available * 0.19, 248, 275)
    : clamp(innerWidth * 0.34, 320, 540);
  const width = clamp(preview ?? preferred ?? automatic, min, max);
  function commit(value: number | null) {
    const size = value === null ? null : clamp(value, min, max);
    setPreferred(size);
    save(key, size);
  }
  return (
    <aside
      aria-label={label}
      className={projects ? 'projects' : 'pad'}
      id={panel}
      ref={container}
      style={projects ? { width } : { flexBasis: width }}
    >
      {children}
      <div
        aria-controls={panel}
        aria-label={label}
        aria-orientation="vertical"
        aria-valuemax={max}
        aria-valuemin={min}
        aria-valuenow={width}
        aria-valuetext={width + ' pixels'}
        className="sidebarResizer"
        onDoubleClick={() => commit(null)}
        onKeyDown={(event) => {
          const step = (event.shiftKey ? 32 : 8) * direction;
          switch (event.key) {
            case 'ArrowLeft':
              commit(width - step);
              break;
            case 'ArrowRight':
              commit(width + step);
              break;
            case 'Home':
              commit(min);
              break;
            case 'End':
              commit(max);
              break;
            case 'Enter':
              commit(null);
              break;
            default:
              return;
          }
          event.preventDefault();
        }}
        onLostPointerCapture={() => {
          drag.current = null;
          setPreview(undefined);
        }}
        onPointerDown={(event) => {
          if (event.button !== 0 || !event.isPrimary) {
            return;
          }
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { width, x: event.clientX };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          if (start && event.currentTarget.hasPointerCapture(event.pointerId)) {
            setPreview(start.width + (event.clientX - start.x) * direction);
          }
        }}
        onPointerUp={(event) => {
          const start = drag.current;
          if (
            start &&
            event.currentTarget.hasPointerCapture(event.pointerId) &&
            start.x !== event.clientX
          ) {
            commit(start.width + (event.clientX - start.x) * direction);
          }
        }}
        role="separator"
        tabIndex={0}
        title="Drag to resize or double-click to reset"
      />
    </aside>
  );
}
