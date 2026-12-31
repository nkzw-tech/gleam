import { defineHandler } from 'void';
import { getSandbox } from 'void/sandbox';
import env from '../env';
import { gateway } from '../gateway';

export const GET = defineHandler((c) =>
  gateway(c.req.raw, env, () =>
    getSandbox('workspace', {
      enableInternet: true,
      // Cloudflare caps the total at six hours. Void adds two 30-second heartbeats.
      inactivityTimeoutMs: (6 * 60 - 5) * 60 * 1000,
      snapshotOnIdle: true,
    }),
  ),
);
export const POST = GET;
export const PUT = GET;
