import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { binding, bindings, matches, parseBinding, shortcutFor } from '../src/shortcuts.ts';

test('branching works with the Option character produced on a Mac and leaves bold alone', () => {
  const mac = navigator.platform.includes('Mac');
  const event = {
    altKey: true,
    code: 'KeyB',
    ctrlKey: !mac,
    key: mac ? '∫' : 'b',
    metaKey: mac,
    shiftKey: false,
  };
  assert.ok(matches(event, {}, 'branch'));
  assert.ok(!matches({ ...event, altKey: false, key: 'b' }, {}, 'branch'));
  assert.ok(parseBinding('Mod+B', 'branch', {}).error);
  assert.ok(!matches(event, { branch: '' }, 'branch'));
});

test('existing shortcuts win when an upgrade adds a conflicting default', () => {
  const map = { search: bindings.branch[1] };
  assert.equal(binding(map, 'branch'), '');
  assert.equal(binding(map, 'search'), bindings.branch[1]);
  assert.ok(parseBinding('Mod+Alt+B', 'branch', map).error);
  const defaults = Object.values(bindings).map(([, combo]) => combo);
  assert.equal(new Set(defaults).size, defaults.length);
});

test('navigation bindings can be changed, cleared and typed in settings', () => {
  const mac = navigator.platform.includes('Mac');
  const event = {
    altKey: true,
    code: 'ArrowUp',
    ctrlKey: !mac,
    key: 'ArrowUp',
    metaKey: mac,
    shiftKey: true,
  };
  assert.equal(shortcutFor(event, {}), 'previousUnread');
  assert.equal(shortcutFor(event, { previousUnread: '' }), undefined);
  assert.equal(shortcutFor(event, { sidebar: 'Mod+Alt+Shift+ArrowUp' }), 'sidebar');
  for (const key of [
    'previousChat',
    'nextChat',
    'previousUnread',
    'nextUnread',
    'sidebar',
  ] as const) {
    const combo = bindings[key][1];
    assert.deepEqual(parseBinding(combo, key, {}), { value: combo });
  }
});
