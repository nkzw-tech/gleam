import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';
export default defineConfig({
  // Standalone fixture hosts share node_modules but need independent optimizer caches.
  cacheDir: process.env.GLEAM_TEST_CACHE,
  fmt: { ignorePatterns: ['pnpm-lock.yaml', 'void.lock.json', '.void/**', '.cloudflare/**'] },
  lint: {
    ignorePatterns: ['.void/**', '.cloudflare/**'],
    options: { typeAware: true, typeCheck: true },
  },
  plugins: [voidPlugin()],
});
