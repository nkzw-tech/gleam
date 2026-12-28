import { defineConfig } from 'void/config';

export default defineConfig({
  sandbox: { image: './image/Dockerfile', instanceType: 'standard-2' },
  worker: { compatibility_date: '2026-02-24', compatibility_flags: ['nodejs_compat'] },
});
