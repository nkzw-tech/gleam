import { once } from 'node:events';
import { readFile, stat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { startMockupServer } from '@nkzw/design/mockup-server';
import { previewVersion, visualAt } from '../agent/visual.ts';
import { isMockup, readFeedback, resolveReview, reviewProgress } from '../codex/reviewFiles.ts';
import { previewID } from '../mobile/phone-links.mjs';
import type { Artifact, Feedback } from './bridge.ts';
import { serveRemote, type RemoteCall, type RemoteInfo } from './remotePreview.ts';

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
  remote?: { call: RemoteCall; path: string; threadId: string };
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
    const result = await this.mount(path, mounted, generation, () => this.start(path));
    return { ...result, height, presentation };
  }
  async loadRemote(path: string, mounted: boolean, threadId: string, call: RemoteCall) {
    const generation = this.generation;
    const info = (await call({ action: 'describe', path })) as RemoteInfo;
    const key = JSON.stringify([threadId, path, info.version]);
    const result = await this.mount(key, mounted, generation, async () => {
      const server = await serveRemote(path, info, call, artifactPolicy);
      const url = this.register(server, key, info.version, undefined, { call, path, threadId });
      return { path, type: info.mockup ? 'mockup' : 'report', url };
    });
    return { ...result, height: info.height, presentation: info.presentation };
  }
  private async mount(
    key: string,
    mounted: boolean,
    generation: number,
    start: () => Promise<Pick<Artifact, 'path' | 'type' | 'url'>>,
  ) {
    const page = this.pages.get(key) ?? start();
    this.pages.set(key, page);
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
      return result;
    } catch (error) {
      this.pages.delete(key);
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
  async remoteSnapshot(url: string, threadId: string) {
    const entry = this.servers.get(new URL(url).origin);
    if (!entry?.mounted || !entry.remote || entry.remote.threadId !== threadId) {
      throw Error('Reopen the preview in its original chat to add it to Apps.');
    }
    const { call, path } = entry.remote;
    const snapshot = await call({ action: 'snapshot', path, version: entry.version });
    if (
      !snapshot ||
      !('sourceID' in snapshot) ||
      !snapshot.sourceID ||
      !/^[a-f0-9]{64}$/.test(snapshot.sourceID) ||
      typeof snapshot.html !== 'string' ||
      !snapshot.html ||
      typeof snapshot.name !== 'string' ||
      snapshot.version !== entry.version
    ) {
      throw Error('Open the latest version before adding this preview.');
    }
    return {
      html: snapshot.html,
      name: snapshot.name,
      // Match the gateway’s preview and feedback handle, including the workspace scope.
      sourceID: previewID(threadId, path),
      version: entry.version,
    };
  }
  installedSource(url: string) {
    const entry = this.servers.get(new URL(url).origin);
    if (!entry?.mounted || entry.remote) {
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
    const url = this.register(
      server,
      path,
      version,
      mock ? path.replace(/\.html?$/i, '.decisions.json') : undefined,
    );
    return { path, type: mock ? 'mockup' : 'report', url };
  }
  private register(
    server: Server,
    path: string,
    version: string,
    file?: string,
    remote?: HostedPage['remote'],
  ) {
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    if (this.closed) {
      server.close();
      throw Error('Gleam is closing.');
    }
    const entry: HostedPage = {
      browser: false,
      file,
      mounted: 0,
      path,
      remote,
      server,
      version,
    };
    this.servers.set(origin, entry);
    server.on('request', () => {
      if (entry.browser && !entry.mounted && this.servers.get(origin) === entry) {
        this.idle(origin, entry);
      }
    });
    return origin + '/';
  }
  async feedback(url: string): Promise<Feedback | null> {
    const entry = this.servers.get(new URL(url).origin);
    if (entry?.remote) {
      const { call, path } = entry.remote;
      const progress = (await call({ action: 'progress', path })) as {
        feedback: Feedback | null;
      };
      return progress.feedback;
    }
    const path = entry?.file;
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
