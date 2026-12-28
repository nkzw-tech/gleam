import { defineHandler } from 'void';
import { getSandbox } from 'void/sandbox';
import env from '../env';
import { gateway } from '../gateway';

export const GET = defineHandler((c) =>
  gateway(c.req.raw, env, () =>
    getSandbox('workspace', {
      enableInternet: true,
      inactivityTimeoutMs: 6 * 60 * 60 * 1000,
      snapshotOnIdle: true,
    }),
  ),
);
export const POST = GET;
export const PUT = GET;
