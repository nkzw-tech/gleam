import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, vi } from 'vite-plus/test';
import { ClaudeHistory } from './history.ts';

const text = (text: string) => ({ text, type: 'text' });

test('Claude sessions preserve tool calls, turn boundaries and archive state across forks', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'gleam-history-')));
  try {
    vi.stubEnv('HOME', home);
    vi.stubEnv('CLAUDE_CONFIG_DIR', home);
    const history = new ClaudeHistory('unused');
    const sessionId = randomUUID();
    const id = 'claude:' + sessionId;
    const project = join(home, 'projects', home.replaceAll(/[^a-zA-Z0-9]/g, '-'));
    await mkdir(project, { recursive: true });
    const ids = Array.from({ length: 10 }, () => randomUUID());
    const messages = [
      [text('Check it')],
      [{ id: 'tool', input: { command: 'pwd' }, name: 'Bash', type: 'tool_use' }],
      [{ content: 'output', tool_use_id: 'tool', type: 'tool_result' }],
      [text('Checked')],
      '<task-notification>internal</task-notification>',
      [text('Checked')],
      '<command-name>/model</command-name>\n<command-message>model</command-message>',
      '<local-command-stdout>Set model to opus</local-command-stdout>',
      [text('Thanks')],
      [text('Welcome')],
    ].map((content, index) => {
      const type = index % 2 && index !== 7 ? 'assistant' : 'user';
      return JSON.stringify({
        cwd: home,
        entrypoint: 'sdk-cli',
        isSidechain: false,
        message: {
          content,
          ...(type === 'assistant' && { model: 'claude-sonnet-5-5' }),
          role: type,
        },
        ...(index === 4 && { origin: { kind: 'task-notification' } }),
        parentUuid: ids[index - 1] ?? null,
        sessionId,
        timestamp: new Date().toISOString(),
        type,
        uuid: ids[index],
      });
    });
    await writeFile(join(project, sessionId + '.jsonl'), messages.join('\n') + '\n');
    const original = await history.read(id);
    assert.equal((await history.read(id)).items, original.items);
    assert.equal(original.model, 'claude:sonnet');
    assert.deepEqual(
      original.items.map(({ type }) => type),
      ['user', 'activity', 'assistant', 'user', 'assistant'],
    );
    assert.equal(original.items[0].text, 'Check it');
    assert.equal(original.items[1].status, 'completed');
    const target = { itemId: 'tool', threadId: id, turnId: ids[0] };
    assert.deepEqual(await history.inspect(target), { output: 'output' });
    assert.equal(await history.inspect({ ...target, turnId: ids[8] }), undefined);
    assert.deepEqual(
      original.items.map(({ turnId }) => turnId),
      [ids[0], ids[0], ids[0], ids[8], ids[8]],
    );
    await assert.rejects(history.branch(id, ids[2]), /no longer/);
    const fork = await history.branch(id, ids[0]);
    assert.notEqual(fork.id, id);
    assert.equal(fork.items.length, 3);
    assert.equal(fork.items.at(-1)?.text, 'Checked');
    await history.rename(fork.id, 'My branch');
    await history.archive(fork.id);
    assert.deepEqual(
      (await history.list(false)).map(({ id }) => id),
      [id],
    );
    assert.deepEqual(
      (await history.list(true)).map(({ title }) => title),
      ['My branch'],
    );
    await history.restore(fork.id);
    assert.deepEqual(
      (await history.list(false, [fork.id])).map(({ id }) => id),
      [fork.id],
    );
    await history.delete(fork.id);
    assert.deepEqual(await history.list(false, [fork.id]), []);
    assert.deepEqual((await history.read(id)).items, original.items);
    await writeFile(join(project, sessionId + '.jsonl'), messages.slice(0, 4).join('\n') + '\n');
    assert.equal((await history.read(id)).items.length, 3);
  } finally {
    vi.unstubAllEnvs();
    await rm(home, { force: true, recursive: true });
  }
});

test('Claude writer detection includes idle interactive clients and fails closed', async () => {
  const home = await mkdtemp(join(tmpdir(), 'gleam-writers-'));
  try {
    const id = randomUUID();
    const binary = join(home, 'claude');
    const history = new ClaudeHistory(binary, { CLAUDE_CONFIG_DIR: home, HOME: home });
    await assert.rejects(history.list(false), /same profile/);
    await assert.rejects(history.read(id), /Invalid/);
    const threadId = 'claude:' + id;
    await assert.rejects(history.isRunning(threadId), /Could not check/);
    await writeFile(
      binary,
      `#!/bin/sh
[ "$*" = "agents --json --all" ] || exit 1
echo '[{"sessionId":"${id}","kind":"interactive","status":"idle"}]'
`,
      { mode: 0o755 },
    );
    assert.equal(await history.isRunning(threadId), true);
    assert.equal(await history.isRunning('claude:' + randomUUID()), false);
  } finally {
    await rm(home, { force: true, recursive: true });
  }
});
