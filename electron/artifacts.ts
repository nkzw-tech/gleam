import { once } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startMockupServer } from '@nkzw/design/mockup-server';
import { previewVersion, visualAt } from '../agent/visual.ts';
import { isMockup, readFeedback, resolveReview, reviewProgress } from '../codex/reviewFiles.ts';
import type { Artifact, Feedback } from './bridge.ts';

export const appOrigin = 'gleam://app';
export const artifactPolicy =
  "default-src 'none'; script-src 'self' 'unsafe-inline' blob: 'wasm-unsafe-eval'; style-src 'unsafe-inline' 'self'; img-src 'self' blob: data:; media-src blob: data:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'self' blob: data:; frame-ancestors " +
  appOrigin;
export { inside } from '../codex/reviewFiles.ts';
async function serveReport(path: string) {
  const server = createServer(async (req, res) => {
    if (
      req.headers.host !== '127.0.0.1:' + req.socket.localPort ||
      req.url !== '/' ||
      req.method !== 'GET'
    ) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(path);
      res.writeHead(200, {
        'Cache-Control': 'no-store',
        'Content-Security-Policy': artifactPolicy,
        'Content-Type': 'text/html;charset=utf-8',
        'Referrer-Policy': 'no-referrer',
      });
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

type HostedPage = {
  browser: boolean;
  file?: string;
  mounted: number;
  path: string;
  server: Server;
  timer?: NodeJS.Timeout;
  version: string;
};

export class Artifacts {
  private revisions = new Map<string, string>();
  private pages = new Map<string, Promise<Pick<Artifact, 'path' | 'type' | 'url'>>>();
  private servers = new Map<string, HostedPage>();
  private generation = 0;
  private closed = false;
  roots: Array<string>;
  constructor(roots: Array<string>) {
    this.roots = roots;
  }
  has(url: string) {
    return this.servers.has(new URL(url).origin);
  }
  async progress(input: string) {
    const progress = await reviewProgress(this.roots, input, this.revisions.get(input));
    if (progress.mockup) {
      this.revisions.set(input, progress.revision);
    } else {
      this.revisions.delete(input);
    }
    return progress;
  }
  async load(input: string, mounted = false) {
    const generation = this.generation;
    const path = await resolveReview(this.roots, input);
    const { height, presentation } = await visualAt(path);
    const page = this.pages.get(path) ?? this.start(path);
    this.pages.set(path, page);
    try {
      const result = await page;
      const origin = new URL(result.url).origin;
      const entry = this.servers.get(origin)!;
      if (mounted && generation === this.generation) {
        entry.mounted++;
      } else if (!mounted) {
        entry.browser = true;
      }
      this.idle(origin, entry);
      return { ...result, height, presentation };
    } catch (error) {
      this.pages.delete(path);
      throw error;
    }
  }
  release(url: string) {
    const origin = new URL(url).origin;
    const entry = this.servers.get(origin);
    if (entry?.mounted) {
      entry.mounted--;
      this.idle(origin, entry);
    }
  }
  releaseAll() {
    // A renderer crash or reload can skip React's effect cleanup.
    this.generation++;
    for (const [origin, entry] of this.servers) {
      entry.mounted = 0;
      this.idle(origin, entry);
    }
  }
  private idle(origin: string, entry: HostedPage) {
    clearTimeout(entry.timer);
    if (entry.mounted) {
      return;
    }
    // A short grace period lets tab switches reuse the origin. Browser tabs
    // have no unmount signal, so renew their longer lease on every request.
    entry.timer = setTimeout(
      () => {
        this.servers.delete(origin);
        this.pages.delete(entry.path);
        this.revisions.delete(entry.path);
        entry.server.close();
      },
      entry.browser ? 30 * 60_000 : 5000,
    );
    entry.timer.unref();
  }
  installedSource(url: string) {
    const entry = this.servers.get(new URL(url).origin);
    if (!entry?.mounted) {
      throw Error('Reopen the preview to add it to Apps.');
    }
    return { path: entry.path, version: entry.version };
  }
  private async start(path: string): Promise<Pick<Artifact, 'path' | 'type' | 'url'>> {
    const version = previewVersion(await stat(path));
    const mock = await isMockup(path);
    const server = mock
      ? await startMockupServer(path, { frameAncestor: appOrigin })
      : await serveReport(path);
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    if (this.closed) {
      server.close();
      throw Error('Gleam is closing.');
    }
    const entry: HostedPage = {
      browser: false,
      file: mock ? path.replace(/\.html?$/i, '.decisions.json') : undefined,
      mounted: 0,
      path,
      server,
      version,
    };
    this.servers.set(origin, entry);
    server.on('request', () => {
      if (entry.browser && !entry.mounted && this.servers.get(origin) === entry) {
        this.idle(origin, entry);
      }
    });
    return { path, type: mock ? 'mockup' : 'report', url: origin + '/' };
  }
  async feedback(url: string): Promise<Feedback | null> {
    const path = this.servers.get(new URL(url).origin)?.file;
    return path ? readFeedback(path) : null;
  }
  close() {
    this.closed = true;
    for (const { server, timer } of this.servers.values()) {
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
    }
    this.servers.clear();
    this.revisions.clear();
    this.pages.clear();
  }
}
