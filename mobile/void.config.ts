import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'void/config';

const bindings = 'platform.local.json';
export default defineConfig({
  apps: process.env.GLEAM_BINDINGS
    ? JSON.parse(readFileSync(process.env.GLEAM_BINDINGS, 'utf8'))
    : existsSync(bindings)
      ? JSON.parse(readFileSync(bindings, 'utf8')).apps
      : {},
  worker: { compatibility_date: '2026-02-24', compatibility_flags: ['nodejs_compat'] },
});
