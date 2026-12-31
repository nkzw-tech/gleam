// Deterministic Messages API test double. Only the model is scripted. Claude
// Code itself reads the fixture, runs the child agent and asks the questions.
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';

const tool = (name, input) => ({ id: 'toolu_' + randomUUID(), input, name, type: 'tool_use' });
const text = (value) => ({ text: value, type: 'text' });
function choose(messages, stats, root) {
  const blocks = messages.flatMap((m) =>
    Array.isArray(m.content) ? m.content : [text(m.content)],
  );
  const all = JSON.stringify(blocks);
  const used = blocks.filter((b) => b.type === 'tool_use');
  if (blocks.some((b) => b.type === 'text' && b.text.startsWith('Return the child value'))) {
    stats.child++;
    return text('Child confirmed ' + all.match(/child value ([a-f0-9]{8})/)?.[1]);
  }
  if (all.includes('Which color?') || all.includes('Use Read to read fixture.txt')) {
    if (!used.length) {
      return tool('AskUserQuestion', {
        questions: [
          {
            header: 'Color',
            multiSelect: false,
            options: [
              { description: 'Ocean', label: 'Blue' },
              { description: 'Forest', label: 'Green' },
            ],
            question: 'Which color?',
          },
        ],
      });
    }
    if (!all.includes('Use Read to read fixture.txt')) {
      return text(all.match(/Blue [a-f0-9]{8}/)?.[0] ?? 'No answer');
    }
  }
  if (all.includes('Use Read to read fixture.txt')) {
    stats.answer = all.match(/Blue [a-f0-9]{8}/)?.[0];
    if (!stats.answer) {
      return text('Question failed');
    }
    if (used.length === 1) {
      return tool('Read', { file_path: 'fixture.txt' });
    }
    const token = String(
      blocks.find((b) => b.type === 'tool_result' && b.tool_use_id === used[1].id)?.content ?? '',
    ).match(/\b[a-f0-9]{8}\b/)?.[0];
    if (!token) {
      return text('Read failed');
    }
    const resumed = all.includes('Confirm the code again after restart.');
    const file = resumed ? 'resumed.txt' : 'first.txt';
    const command = 'printf test > ' + file;
    if (!used.some((b) => b.name === 'Bash' && b.input.command === command)) {
      return tool('Bash', { command });
    }
    if (!used.some((b) => b.name === 'Agent')) {
      return tool('Agent', {
        description: 'Confirm the code',
        prompt: 'Return the child value ' + token,
        subagent_type: 'general-purpose',
      });
    }
    if (resumed) {
      return text('Resumed ' + token);
    }
    if (all.includes('Show the native review.')) {
      if (!used.some((b) => b.name === 'mcp__gleam__present')) {
        return tool('mcp__gleam__present', {
          kind: 'report',
          path: root + '/example.html',
          title: 'Review',
        });
      }
      if (!used.some((b) => b.name === 'mcp__gleam__blocked')) {
        return tool('mcp__gleam__blocked', { reason: 'Choose a signing key' });
      }
      return text('Repeated ' + token);
    }
    if (all.includes('Repeat the earlier code only')) {
      return text('Repeated ' + token + '\n\n[Review](<' + root + '/example.html>)');
    }
    return text('Confirmed ' + token);
  }
  return text('Fixture');
}

export async function fixture(root) {
  const stats = { child: 0 };
  const server = createServer(async (req, res) => {
    try {
      if (!req.url.startsWith('/v1/messages')) {
        res.writeHead(404).end();
        return;
      }
      let body = '';
      for await (const chunk of req) {
        body += chunk;
      }
      const { messages, model, stream } = JSON.parse(body);
      const block = choose(messages, stats, root);
      const isText = block.type === 'text';
      const message = {
        content: [],
        id: 'msg_' + randomUUID(),
        model,
        role: 'assistant',
        stop_reason: null,
        stop_sequence: null,
        type: 'message',
        usage: { input_tokens: 20, output_tokens: 1 },
      };
      const stop_reason = isText ? 'end_turn' : 'tool_use';
      if (!stream) {
        res
          .writeHead(200, { 'Content-Type': 'application/json' })
          .end(JSON.stringify({ ...message, content: [block], stop_reason }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      const send = (type, data) =>
        res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
      send('message_start', { message });
      send('content_block_start', {
        content_block: isText ? text('') : { ...block, input: {} },
        index: 0,
      });
      const value = isText ? block.text : JSON.stringify(block.input);
      for (const part of [value.slice(0, 4), value.slice(4)]) {
        await delay(35);
        send('content_block_delta', {
          delta: isText
            ? { text: part, type: 'text_delta' }
            : { partial_json: part, type: 'input_json_delta' },
          index: 0,
        });
      }
      send('content_block_stop', { index: 0 });
      send('message_delta', {
        delta: { stop_reason, stop_sequence: null },
        usage: { output_tokens: 10 },
      });
      send('message_stop', {});
      res.end();
    } catch {
      res.destroy();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    async close() {
      const done = once(server, 'close');
      server.close();
      server.closeAllConnections();
      await done;
    },
    origin: 'http://127.0.0.1:' + server.address().port,
    stats,
  };
}
