import { join } from 'node:path';
import { voidReact } from '@void/react/plugin';
import sirv from 'sirv';
import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';

export default defineConfig({
  plugins: [
    // The local Workers preview ignores byte ranges, so Chromium cannot seek.
    {
      configurePreviewServer(server) {
        const films = sirv(join(import.meta.dirname, 'dist/client'), { extensions: [] });
        server.middlewares.use((req, res, next) => {
          if (/^\/(launch|details)\.mp4(?:\?|$)/.test(req.url ?? '')) {
            films(req, res, next);
          } else {
            next();
          }
        });
      },
      enforce: 'pre',
      name: 'gleam-film-preview',
    },
    voidPlugin(),
    voidReact({
      react: {
        compiler: { panicThreshold: 'all_errors' },
        exclude: [/\/node_modules\//, /\/dist\//],
      },
      viewTransitions: true,
    }),
  ],
});
