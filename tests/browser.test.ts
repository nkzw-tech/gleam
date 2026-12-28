import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { pendingBrowserTitle } from '../codex/browser.ts';
import { toItem } from '../codex/protocol.ts';

const directive = '::browser-complete{title="Saved and verified release target"}';
const message = { id: 'test', phase: 'commentary', text: directive, type: 'agentMessage' };
const parse = (text: string, phase = 'commentary') =>
  toItem({ ...message, phase, text }, 'turn', new Map());

test('browser completions become activities after streaming', () => {
  for (let i = 1; i <= directive.length; i++) {
    assert.ok(
      pendingBrowserTitle({
        id: 'test',
        phase: 'commentary',
        text: directive.slice(0, i),
        turnId: 'turn',
        type: 'assistant',
      }),
    );
  }
  const item = parse(directive)!;
  assert.equal(item.type, 'activity');
  assert.equal(item.text, 'Saved and verified release target');
  assert.equal(item.browser, true);
  assert.equal(
    parse(String.raw`::browser-complete{title="Opened \"Search\""}`)?.text,
    'Opened "Search"',
  );
});

test('preserves literal examples, user messages and malformed browser markers', () => {
  for (const text of [
    'Example: ' + directive,
    '```\n' + directive + '\n```',
    directive + ' more',
    '::browser-complete{title=""}',
  ]) {
    assert.equal(parse(text)?.text, text);
  }
  assert.equal(parse(directive, 'final_answer')?.text, directive);
  const user = toItem(
    { content: [{ text: directive, type: 'text' }], id: 'user', type: 'userMessage' },
    'turn',
    new Map(),
  )!;
  assert.equal(user.text, directive);
  assert.equal(pendingBrowserTitle(user), false);
});
