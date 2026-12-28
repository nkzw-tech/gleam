import type { Icon } from '@phosphor-icons/react';

// Keep the other five weights and the React wrappers out of the desktop bundle.
export const projectIcons = {
  async load(id: string) {
    if (id !== '\0virtual:project-icons') {
      return;
    }
    const [icons, { createElement }, { renderToStaticMarkup }] = await Promise.all([
      import('@phosphor-icons/react'),
      import('react'),
      import('react-dom/server'),
    ]);
    const glyphs: Record<string, string> = {};
    for (const [name, component] of Object.entries(icons)) {
      if (!name.endsWith('Icon') || (component as Icon).displayName !== name) {
        continue;
      }
      const svg = renderToStaticMarkup(
        createElement(component as Icon, { color: 'white', size: 32, weight: 'duotone' }),
      );
      glyphs[name.slice(0, -4)] = 'data:image/svg+xml,' + encodeURIComponent(svg);
    }
    return 'export default ' + JSON.stringify(glyphs);
  },
  name: 'gleam-project-icons',
  resolveId(id: string) {
    return id === 'virtual:project-icons' ? '\0' + id : undefined;
  },
};
