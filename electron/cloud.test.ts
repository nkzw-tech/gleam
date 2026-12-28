import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, vi } from 'vitest';
import { cloudAgents } from './cloud.ts';

test('Cloud agents remember a profile reference and check the destination before opening', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'gleam-agents-'));
  try {
    const path = join(dir, 'profile.json');
    const token = 'a'.repeat(48);
    const profile = (host: string) =>
      writeFile(path, JSON.stringify({ origin: 'https://' + host, token }), { mode: 0o600 });
    const host = 'runner.example';
    const launch = vi.fn(async (_path: string) => {});
    const manage = cloudAgents(dir, async () => path, launch);
    await profile(host);
    expect(await manage({ type: 'add' })).toEqual({ hosts: [host] });
    expect(await manage({ type: 'add' })).toEqual({ hosts: [host] });
    expect(await readFile(join(dir, 'cloud-agents.json'), 'utf8')).not.toContain(token);
    const restored = cloudAgents(dir, async () => undefined, launch);
    expect(await restored({ type: 'add' })).toEqual({ hosts: [host] });
    await restored({ host, type: 'open' });
    expect(launch).toHaveBeenCalledWith(path);
    await profile('changed.example');
    await expect(restored({ host, type: 'open' })).rejects.toThrow('address changed');
    await writeFile(path, token);
    await expect(manage({ type: 'add' })).rejects.toThrow('Select a valid Gleam profile');
    expect(await restored({ host, type: 'forget' })).toEqual({ hosts: [] });
    await expect(restored({ host, type: 'open' })).rejects.toThrow();
    expect(launch).toHaveBeenCalledTimes(1);
    expect(await readFile(path, 'utf8')).toBe(token);
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
