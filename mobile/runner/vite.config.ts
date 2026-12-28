import { defineConfig } from 'vite-plus';
import { voidPlugin } from 'void';
export default defineConfig({
  fmt: { ignorePatterns: ['pnpm-lock.yaml', 'void.lock.json', '.void/**', '.cloudflare/**'] },
  lint: {
    ignorePatterns: ['.void/**', '.cloudflare/**'],
    options: { typeAware: true, typeCheck: true },
  },
  plugins: [voidPlugin()],
});
