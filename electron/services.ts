import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

export type Recipe = { command: string; folder: string; script: string; source: string };
export type ServiceRequest = {
  action: 'status' | 'setup' | 'start' | 'stop' | 'restart' | 'icon';
  cwd: string;
  folder?: string;
  recipe?: Recipe;
  url: string;
};
export type ServiceInfo = {
  icon?: string;
  live: boolean;
  options?: Array<Recipe>;
  owned: boolean;
  recipe?: Recipe;
};
function probe(host: string, port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host, port });
    function finish(ok: boolean) {
      socket.destroy();
      resolve(ok);
    }
    socket.setTimeout(400, () => finish(false));
    socket.once('error', () => finish(false));
    socket.once('connect', () => finish(true));
  });
}
async function recipes(folder: string, port: number): Promise<Array<Recipe>> {
  if (!isAbsolute(folder)) {
    return [];
  }
  const pkg = await readFile(join(folder, 'package.json'), 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => null);
  return Object.entries(pkg?.scripts ?? {}).flatMap(([script, source]) => {
    if (
      typeof source !== 'string' ||
      !/^(dev|start|preview|serve)(?:[:_-][\w:-]+)?$/.test(script)
    ) {
      return [];
    }
    const args =
      /^(?:vite|vp dev|vp preview)(?: |$)/.test(source) && !source.includes('--port')
        ? ' --port ' + port + ' --strictPort'
        : '';
    return [{ command: 'pnpm run ' + script + args, folder, script, source }];
  });
}
async function favicon(origin: string) {
  for (const name of ['favicon.ico', 'favicon.svg', 'favicon.png']) {
    const res = await fetch(origin + '/' + name, {
      redirect: 'error',
      signal: AbortSignal.timeout(900),
    }).catch(() => null);
    const type = res?.headers.get('content-type')?.split(';')[0];
    if (!res?.ok || !type || !/^image\/(svg\+xml|png|x-icon|vnd.microsoft.icon|webp)$/.test(type)) {
      await res?.body?.cancel();
      continue;
    }
    const chunks: Array<Buffer> = [];
    let size = 0;
    for await (const part of res.body!) {
      size += part.length;
      if (size > 256_000) {
        return;
      }
      chunks.push(Buffer.from(part));
    }
    if (size) {
      return 'data:' + type + ';base64,' + Buffer.concat(chunks).toString('base64');
    }
  }
}
function terminate(child: ChildProcess) {
  if (!child.pid || child.exitCode !== null || child.signalCode) {
    return;
  }
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
    } else {
      process.kill(-child.pid, 'SIGTERM');
    }
  } catch {
    /* Already exited. */
  }
}
export class Services {
  private readonly saved = new Map<string, Recipe>();
  private readonly running = new Map<string, { child: ChildProcess; recipe: Recipe }>();
  private readonly pending = new Set<number>();
  private readonly file: string;
  constructor(data: string) {
    this.file = join(data, 'services.json');
    try {
      for (const [key, value] of JSON.parse(readFileSync(this.file, 'utf8'))) {
        this.saved.set(key, value);
      }
    } catch {
      /* No saved services yet. */
    }
  }
  close() {
    for (const { child } of this.running.values()) {
      terminate(child);
    }
  }
  async request({ action, cwd, folder, recipe, url }: ServiceRequest): Promise<ServiceInfo> {
    const target = new URL(url),
      port = Number(target.port);
    if (
      !isAbsolute(cwd) ||
      !['http:', 'https:'].includes(target.protocol) ||
      !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname) ||
      target.username ||
      target.password ||
      !port
    ) {
      throw Error('Expected a local preview.');
    }
    const key = JSON.stringify([cwd, target.origin]);
    const check = () => probe(target.hostname === '[::1]' ? '::1' : target.hostname, port);
    const current = this.running.get(key);
    const remembered = current?.recipe ?? this.saved.get(key);
    const live = await check();
    const info = { live, owned: !!current, recipe: remembered };
    if (action === 'status') {
      return info;
    }
    if (action === 'icon') {
      return { ...info, icon: live ? await favicon(target.origin) : undefined };
    }
    if (action === 'setup') {
      return { ...info, options: await recipes(folder ?? remembered?.folder ?? cwd, port) };
    }
    if (!['start', 'stop', 'restart'].includes(action) || this.pending.has(port)) {
      throw Error('Server busy.');
    }
    this.pending.add(port);
    try {
      if (action === 'stop' || action === 'restart') {
        if (!current || this.running.get(key) !== current) {
          throw Error('Only servers started by Gleam can be stopped.');
        }
        terminate(current.child);
        for (let i = 0; i < 40 && (this.running.has(key) || (await check())); i++) {
          await pause(75);
        }
        if (this.running.has(key) || (await check())) {
          throw Error('The server is still running.');
        }
        if (action === 'stop') {
          return { live: false, owned: false, recipe: remembered };
        }
      } else if (live || current) {
        throw Error('Port ' + port + ' is already in use.');
      }
      const selected = recipe ?? remembered;
      const match =
        selected &&
        (await recipes(selected.folder, port)).find(
          (r) =>
            r.script === selected.script &&
            r.source === selected.source &&
            r.command === selected.command,
        );
      if (!match) {
        this.saved.delete(key);
        throw Error('Choose a project script before starting.');
      }
      const child = spawn('pnpm', match.command.split(' ').slice(1), {
        cwd: match.folder,
        detached: process.platform !== 'win32',
        env: { ...process.env, BROWSER: 'none', PORT: String(port) },
        stdio: 'ignore',
      });
      this.running.set(key, { child, recipe: match });
      const clear = () => {
        if (this.running.get(key)?.child === child) {
          this.running.delete(key);
        }
      };
      child.once('error', clear);
      child.once('exit', clear);
      for (let i = 0; i < 150; i++) {
        await pause(100);
        if (this.running.get(key)?.child !== child) {
          throw Error(
            'Could not start ' + match.command + '. Check the script and pnpm installation.',
          );
        }
        if (await check()) {
          this.saved.set(key, match);
          writeFileSync(this.file + '.tmp', JSON.stringify([...this.saved]), { mode: 0o600 });
          renameSync(this.file + '.tmp', this.file);
          return { live: true, owned: true, recipe: match };
        }
      }
      terminate(child);
      throw Error('The script did not listen on port ' + port + '.');
    } finally {
      this.pending.delete(port);
    }
  }
}
