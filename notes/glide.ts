import { prependParts } from '@nkzw/idee-editor/capture';
import type { Placement } from './capture.ts';
import type { NoteDocument } from './types.ts';

const duration = 480;
const ease = 'cubic-bezier(.22,.8,.18,1)';

const frame = (x: number, y: number, size: number, blur: number, opacity: number, angle = 0) => ({
  filter: 'blur(' + blur + 'px)',
  opacity,
  transform: 'translate3d(' + x + 'px,' + y + 'px,0) rotate(' + angle + 'deg) scale(' + size + ')',
});

function fly(start: DOMRect, text: string, target: HTMLElement, compact: boolean) {
  const end = target.getBoundingClientRect();
  const dx = end.left - start.left + (compact ? end.width / 2 : 0);
  const dy = end.top - start.top + (compact ? end.height / 2 : 0);
  const scale = compact ? 0.045 : Math.min(1, end.width / start.width + 0.12);
  const layer = document.createElement('div');
  layer.className = 'draftGlide';
  layer.ariaHidden = 'true';
  layer.textContent = text.slice(0, 600);
  Object.assign(layer.style, {
    left: start.left + 'px',
    top: start.top + 'px',
    width: start.width + 'px',
  });
  document.body.append(layer);
  const animation = layer.animate(
    [
      frame(0, 0, 1, 0, 1),
      frame(dx * 0.43, dy * 0.45 - 28, 0.87, 2.6, 0.86, -3),
      frame(dx, dy, scale, 1.2, compact ? 0 : 0.32),
      frame(dx, dy, scale, 1, 0),
    ],
    { duration, easing: 'cubic-bezier(.33,.03,.19,1)' },
  );
  animation.onfinish = animation.oncancel = () => layer.remove();
  if (compact) {
    target.animate([{ scale: 1 }, { color: 'var(--nkzw-accent)', scale: 1.18 }, { scale: 1 }], {
      delay: duration * 0.55,
      duration: 310,
    });
  }
}

// Measure the old blocks before Idee replaces the document. Animate the new
// blocks in their final layout so no temporary space has to be removed at rest.
export function prepareGlide(prompt: HTMLElement, note: NoteDocument, placement: Placement) {
  const root = prompt.closest('.threadRoot');
  const start = prompt.getBoundingClientRect();
  const text = prompt.innerText;
  const paper = root?.querySelector<HTMLElement>('.notePaper');
  const editor =
    paper?.dataset.path === note.id
      ? paper.querySelector<HTMLElement>('.ProseMirror, .cm-content')
      : null;
  const compact =
    root?.querySelector<HTMLElement>(
      '.fileTabs button[aria-label="' + CSS.escape(note.id) + '"]',
    ) ?? root?.querySelector<HTMLElement>('.notesToggle');
  const motion = !matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!editor || !paper) {
    if (motion && compact) {
      fly(start, text, compact, true);
    }
    return;
  }
  const top = placement === 'prepend';
  const source = editor.classList.contains('cm-content');
  const offset = top && editor.firstElementChild?.matches('h1') ? 1 : 0;
  const before = editor.childElementCount;
  const first = editor.children[offset]?.getBoundingClientRect().top;
  const scroller = editor.closest<HTMLElement>('.cm-scroller') ?? paper;
  const observer = new MutationObserver(() => {
    observer.disconnect();
    clearTimeout(timeout);
    if (!editor.isConnected) {
      return;
    }
    scroller.scrollTop = top ? 0 : scroller.scrollHeight;
    if (!motion) {
      return;
    }
    const blocks = editor.children;
    const count = Math.max(1, blocks.length - before);
    let index = top ? offset : Math.max(0, blocks.length - count);
    if (source && top) {
      const { prefix } = prependParts(note.content);
      index = prefix.split(/\r\n|\r|\n/).length - 1;
    }
    while (index < blocks.length - 1 && !blocks[index].textContent.trim()) {
      index++;
    }
    const target = blocks[index] as HTMLElement | undefined;
    if (!target) {
      return;
    }
    const bottom = paper.getBoundingClientRect().bottom;
    const moving: Array<Element> = [];
    const inserted: Array<Element> = [];
    for (let i = index; i < blocks.length; i++) {
      const block = blocks[i];
      if (block.getBoundingClientRect().top >= bottom) {
        break;
      }
      if (i < index + count) {
        inserted.push(block);
      } else if (top) {
        moving.push(block);
      } else {
        break;
      }
    }
    const delta =
      first == null || !moving.length
        ? 0
        : Math.max(-220, Math.min(220, first - moving[0].getBoundingClientRect().top));
    fly(start, text, target, false);
    if (delta) {
      for (const block of moving) {
        block.animate([{ transform: 'translateY(' + delta + 'px)' }, { transform: 'none' }], {
          duration: duration * 0.72,
          easing: ease,
        });
      }
    }
    for (const block of inserted) {
      block.animate(
        [
          { filter: 'blur(5px)', opacity: 0, translate: '-6px 0' },
          { filter: 'none', opacity: 1, translate: 'none' },
        ],
        { delay: duration * 0.63, duration: duration * 0.32, easing: ease, fill: 'backwards' },
      );
      block.animate(
        [
          { backgroundColor: 'transparent' },
          {
            backgroundColor: 'color-mix(in srgb,var(--nkzw-accent) 17%,transparent)',
            offset: 0.16,
          },
          { backgroundColor: 'transparent' },
        ],
        { delay: duration * 0.65, duration: 950 },
      );
    }
  });
  const timeout = setTimeout(() => observer.disconnect(), 500);
  observer.observe(editor, { characterData: true, childList: true, subtree: true });
}
