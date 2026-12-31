import WebKit

// Only the transition between large and compact titles crosses into SwiftUI.
// The artwork stays in the page, including during interactive back gestures.
extension WebAppView {
    static func coverScroll(explicit: Bool) -> String {
    #"""
    (() => {
      const motion = matchMedia('(prefers-reduced-motion: reduce)');
      const inset = document.createElement('div');
      inset.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;height:env(safe-area-inset-top);width:0';
      document.documentElement.append(inset);
      const explicit = \#(explicit);
      let cover, art, title, height, threshold, compact, frame, original, inline, previous;
      let viewport, originalViewport;
      function update() {
        frame = 0;
        if (cover && !height) return;
        const y = window.scrollY;
        const small = !!cover && y >= threshold + (compact ? -3 : 0);
        if (compact !== small || previous !== cover) {
          compact = small;
          previous = cover;
          window.webkit.messageHandlers.gleamCover.postMessage({visible: !!cover, compact});
        }
        if (!cover || !height) return;
        const distance = Math.max(0, Math.min(y, height));
        const pull = motion.matches ? 0 : Math.max(0, -y);
        if (inline) {
          // An illustration above a heading needs to shrink into its own space.
          // Translating it like a background would slide it over the text.
          const progress = motion.matches ? 0 : Math.min(1, distance / threshold);
          art.style.scale = progress ? String(1 - progress * 0.32) : '';
          art.style.transformOrigin = progress ? 'center bottom' : '';
        } else if (art) {
          art.style.translate = motion.matches ? '' : '0 ' + distance * 0.32 + 'px';
          art.style.scale = pull ? String(1 + pull / height) : '';
          art.style.transformOrigin = pull ? 'center bottom' : '';
          cover.style.overflow = pull ? 'visible' : original.overflow;
          cover.style.clipPath = pull ? 'inset(-' + pull + 'px 0 0)' : original.clipPath;
        }
        if (title) {
          const fade = Math.max(0, Math.min(1, (y - threshold + 44) / 44));
          title.style.opacity = motion.matches ? (small ? '0' : '') : String(1 - fade);
          title.style.translate = motion.matches ? '' : '0 ' + (-6 * fade) + 'px';
        }
      }
      function measure() {
        if (cover) {
          const rect = cover.getBoundingClientRect();
          height = rect.height;
          threshold = Math.max(1, rect.bottom + scrollY - inset.offsetHeight - 48);
        }
        update();
      }
      const sizes = new ResizeObserver(measure);
      function connect() {
        if (cover?.isConnected && (!art || art.isConnected) && (!title || title.isConnected)) return;
        sizes.disconnect();
        if (viewport) {
          viewport.content = originalViewport;
          viewport = undefined;
        }
        if (inline && !explicit) cover.style.paddingTop = original.paddingTop;
        art = title = undefined;
        inline = false;
        const heading = document.querySelector('h1');
        cover = document.querySelector('[data-gleam-cover]');
        // Existing covers put the heading over a full-bleed sibling image or SVG.
        if (!cover && heading) {
          for (const parent of [heading.parentElement, heading.parentElement?.parentElement]) {
            const image = parent?.querySelector(':scope > :is(img,svg,picture)');
            if (!explicit && (!parent?.matches('header') || parent.getBoundingClientRect().top + scrollY > 80 ||
                parent.querySelector('button, a, input, select, textarea') || !image ||
                image.getBoundingClientRect().height < 96)) continue;
            if (image && image.getBoundingClientRect().width >= innerWidth * 0.65 &&
                parent.getBoundingClientRect().height >= 120) {
              cover = parent;
              break;
            }
          }
        }
        if (cover) {
          original = {overflow: cover.style.overflow, clipPath: cover.style.clipPath, paddingTop: cover.style.paddingTop};
          art = cover.querySelector('[data-gleam-art],:scope > :is(img,svg,picture)');
          title = cover.querySelector('[data-gleam-title]') || cover.querySelector('h1');
          if (art && title?.matches('h1') && title.parentElement?.parentElement === cover &&
              !title.parentElement.querySelector('a,button,input')) title = title.parentElement;
          inline = !!(art && title && art.getBoundingClientRect().bottom <= title.getBoundingClientRect().top);
          if (!explicit) {
            const meta = document.querySelector('meta[name="viewport"]');
            if (meta && !meta.content.includes('viewport-fit')) {
              viewport = meta;
              originalViewport = meta.content;
              meta.content += ', viewport-fit=cover';
            }
            if (inline) {
              cover.style.paddingTop = 'calc(' + getComputedStyle(cover).paddingTop + ' + env(safe-area-inset-top))';
            }
          }
          sizes.observe(cover);
          sizes.observe(inset);
        }
        measure();
      }
      new MutationObserver(records => {
        if (cover || records.some(r => Array.from(r.addedNodes).some(n => n.nodeType === 1))) connect();
      }).observe(document.body, {childList:true, subtree:true});
      addEventListener('scroll', () => { if (cover && !frame) frame = requestAnimationFrame(update); }, {passive:true});
      addEventListener('load', connect, {capture:true});
      addEventListener('pageshow', measure);
      motion.addEventListener('change', update);
      connect();
    })();
    """#
    }
}
