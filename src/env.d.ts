import type { Gleam } from '../electron/bridge.ts';
declare global {
  interface Window {
    gleam: Gleam;
  }
}
