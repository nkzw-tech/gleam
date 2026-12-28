import { once } from 'node:events';
import { readFile, realpath, stat, lstat } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isAbsolute, relative, sep } from 'node:path';
import { startMockupServer } from '@nkzw/design/mockup-server';
import type { Artifact, Feedback } from './bridge.ts';

export const appOrigin = 'gleam://app';
export const artifactPolicy =
  "default-src 'none'; script-src 'self' 'unsafe-inline' blob: 'wasm-unsafe-eval'; style-src 'unsafe-inline' 'self'; img-src 'self' blob: data:; media-src blob: data:; font-src 'self' data:; worker-src 'self' blob:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-src 'self' blob: data:; frame-ancestors " +
  appOrigin;
export function inside(root: string, file: string) {
  const rel = relative(root, file);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}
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

export class Artifacts {
  private pages = new Map<string, Promise<Artifact>>();
  private servers = new Map<string, { file?: string; server: Server }>();
  roots: Array<string>;
  constructor(roots: Array<string>) {
    this.roots = roots;
  }
  has(url: string) {
    return this.servers.has(new URL(url).origin);
  }
  private async resolve(input: string) {
    const path = await realpath(input);
    if (!this.roots.some((root) => inside(root, path)) || !/\.html?$/i.test(path)) {
      throw Error('Open this file in your editor or move the review to the Gleam output folder.');
    }
    return path;
  }
  // Check background replies without starting a server for each linked file.
  async progress(input: string) {
    const path = await this.resolve(input);
    const [info, feedback] = await Promise.all([
      stat(path),
      this.readFeedback(path.replace(/\.html?$/i, '.decisions.json')),
    ]);
    const page = this.pages.get(path);
    const remaining = feedback
      ? feedback.total - feedback.count
      : (page ? (await page).type === 'mockup' : await this.isMockup(path))
        ? null
        : 0;
    return { feedback, remaining, revision: [info.ino, info.mtimeMs, info.size].join('-') };
  }
  async load(input: string) {
    const path = await this.resolve(input);
    const existing = this.pages.get(path);
    if (existing) {
      return existing;
    }
    const page = this.start(path);
    this.pages.set(path, page);
    try {
      return await page;
    } catch (error) {
      this.pages.delete(path);
      throw error;
    }
  }
  private async isMockup(path: string): Promise<boolean> {
    const info = await stat(path);
    if (!info.isFile() || info.size > 80 * 1024 * 1024) {
      throw Error('Choose a standalone HTML file under 80 MB.');
    }
    return (await readFile(path, 'utf8')).includes('nkzw-mockup-server');
  }
  private async start(path: string): Promise<Artifact> {
    const mock = await this.isMockup(path);
    const server = mock
      ? await startMockupServer(path, { frameAncestor: appOrigin })
      : await serveReport(path);
    const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
    this.servers.set(origin, {
      file: mock ? path.replace(/\.html?$/i, '.decisions.json') : undefined,
      server,
    });
    return { path, type: mock ? 'mockup' : 'report', url: origin + '/' };
  }
  async feedback(url: string): Promise<Feedback | null> {
    const path = this.servers.get(new URL(url).origin)?.file;
    return path ? this.readFeedback(path) : null;
  }
  private async readFeedback(path: string): Promise<Feedback | null> {
    try {
      const info = await lstat(path);
      if (!info.isFile() || info.size > 8 * 1024 * 1024) {
        return null;
      }
      const { decisions } = JSON.parse(await readFile(path, 'utf8'));
      const items = decisions as Array<{
        comments?: Array<unknown>;
        note?: string;
        status: string;
      }>;
      return {
        comments: items.reduce(
          (n, d) => n + (d.note || d.status === 'revise' ? 1 : 0) + (d.comments?.length || 0),
          0,
        ),
        count: items.filter((d) => d.status === 'chosen').length,
        path,
        total: items.length,
        version: info.mtimeMs,
      };
    } catch {
      return null;
    }
  }
  close() {
    for (const { server } of this.servers.values()) {
      server.close();
      server.closeAllConnections();
    }
    this.servers.clear();
    this.pages.clear();
  }
}
