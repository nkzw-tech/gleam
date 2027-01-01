import { once } from 'node:events';
import { createServer } from 'node:http';
import type { RemoteArtifacts } from '../agent/remoteArtifacts.ts';
import type { Artifact } from './bridge.ts';
type Change = { base?: string; body?: string };
export type RemoteCall = (params: {
  action: 'describe' | 'read' | 'progress' | 'sync' | 'snapshot';
  offset?: number;
  path: string;
  sync?: Change;
  version?: string;
}) => ReturnType<RemoteArtifacts['call']>;
export type RemoteInfo = Pick<Artifact, 'height' | 'presentation'> & {
  mockup: boolean;
  version: string;
};

// Each remote revision gets its own loopback origin. No remote server, paths,
// cookies or keys are exposed to the frame. Match Apollo's conditional saves.
export async function serveRemote(
  path: string,
  info: RemoteInfo,
  call: RemoteCall,
  policy: string,
) {
  const server = createServer(async (req, res) => {
    const host = '127.0.0.1:' + req.socket.localPort;
    const origin = 'http://' + host;
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', policy);
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
      res.writeHead(403).end();
      return;
    }
    try {
      if (req.url === '/' && req.method === 'GET') {
        let offset = 0;
        res.setHeader('Content-Type', 'text/html;charset=utf-8');
        while (!res.destroyed) {
          const { chunk, total, version } = (await call({
            action: 'read',
            offset,
            path,
            version: offset ? info.version : undefined,
          })) as { chunk: string; total: number; version: string };
          const bytes = Buffer.from(chunk, 'base64');
          if (
            version !== info.version ||
            !bytes.length ||
            !Number.isSafeInteger(total) ||
            total > 80 * 1024 * 1024 ||
            offset + bytes.length > total
          ) {
            throw Error('Preview changed.');
          }
          if (!offset && info.mockup) {
            const html = bytes
              .toString('latin1')
              .replace(
                /^(?:\s*<!doctype[^>]*>)?(?:\s*<html\b[^>]*>)?(?:\s*<head\b[^>]*>)?/i,
                '$&<meta name="nkzw-mockup-server" content="local">',
              );
            res.write(Buffer.from(html, 'latin1'));
          } else {
            res.write(bytes);
          }
          offset += bytes.length;
          if (offset === total) {
            break;
          }
        }
        res.end();
        return;
      }
      if (
        !info.mockup ||
        req.url !== '/_nkzw/decisions' ||
        (req.method !== 'GET' && req.method !== 'PUT')
      ) {
        res.writeHead(404).end();
        return;
      }
      const sync: Change = {};
      if (req.method === 'PUT') {
        if (req.headers.origin !== origin || req.headers['content-type'] !== 'application/json') {
          res.writeHead(403).end();
          return;
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of req) {
          size += chunk.length;
          if (size > 256 * 1024) {
            res.writeHead(413).end();
            return;
          }
          chunks.push(chunk);
        }
        sync.body = Buffer.concat(chunks).toString();
        sync.base = req.headers['if-match']?.match(/^"([a-f0-9]{64})"$/)?.[1];
        if (!sync.base) {
          res.writeHead(412).end();
          return;
        }
      }
      const { choices, version } = (await call({
        action: 'sync',
        path,
        sync,
        version: info.version,
      })) as { choices?: string; version: string };
      res.setHeader('ETag', '"' + version + '"');
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(choices ?? 'null');
      } else {
        res.writeHead(204).end();
      }
    } catch (error) {
      if (res.headersSent) {
        res.destroy();
      } else {
        res
          .writeHead(error instanceof Error && /Choices changed/.test(error.message) ? 412 : 502)
          .end('Reopen the preview to try again.');
      }
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}
