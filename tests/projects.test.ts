import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import { adjacentChat, groupProjects, membership, ungrouped } from '../src/projects.ts';

const home = '/home/user';
const a = { folders: ['/first', home], id: 'a', name: 'First' };
const b = { folders: [home], id: 'b', name: 'Second' };
const thread = { active: false, cwd: home, id: 'one', items: [], title: 'Example', updatedAt: 0 };
test('shared roots and exact checkouts do not assign native project membership', () => {
  const others = [thread, { ...thread, cwd: '/first', id: 'two' }];
  for (const order of [
    [a, b],
    [b, a],
  ]) {
    const list = groupProjects(order, [], others, {}, home);
    for (const t of others) {
      assert.equal(membership(t, list, {})?.id, ungrouped);
    }
    assert.equal(membership({ ...thread, projectId: 'b' }, list, { one: 'a' })?.id, 'b');
    assert.equal(membership(thread, list, { one: 'a' })?.id, 'a');
    assert.equal(membership({ ...thread, projectId: 'gone' }, list, {})?.id, ungrouped);
  }
});
test('explicit local moves work until Codex assigns the chat to a project', () => {
  const custom = { ...a, id: 'local' };
  const local = { one: 'local' };
  const list = groupProjects([a, b], [custom], [thread], local, home);
  assert.equal(membership(thread, list, local)?.id, 'local');
  assert.equal(membership({ ...thread, projectId: 'a' }, list, local)?.id, 'a');
  assert.equal(
    list.some((p) => p.id === ungrouped),
    false,
  );
});

test('Desktop groups survive shared folders while explicit moves take priority', () => {
  const saved = { ...thread, desktopProjectId: 'b' };
  const custom = { ...a, id: 'local' };
  const list = groupProjects([a, b], [custom], [saved], {}, home);
  assert.equal(membership(saved, list, {})?.id, 'b');
  assert.equal(
    list.some((p) => p.id === ungrouped),
    false,
  );
  assert.equal(membership(saved, list, { one: 'local' })?.id, 'local');
  assert.equal(membership({ ...saved, projectId: 'a' }, list, {})?.id, 'a');
  const moves = { one: ungrouped };
  assert.equal(
    membership(saved, groupProjects([a, b], [], [saved], moves, home), moves)?.id,
    ungrouped,
  );
});

test('a fork without server metadata reopens in its saved project', () => {
  const moves = { one: 'a' };
  const list = groupProjects([a, b], [], [thread], moves, home);
  assert.equal(membership(thread, list, moves)?.id, 'a');
  assert.equal(membership({ ...thread, desktopProjectId: 'b' }, list, moves)?.id, 'b');
  assert.equal(membership({ ...thread, projectId: 'b' }, list, moves)?.id, 'b');
  assert.equal(
    membership(thread, groupProjects([b], [], [thread], moves, home), moves)?.id,
    ungrouped,
  );
});

test('keyboard navigation follows project order, skips removed projects and wraps unread jumps', () => {
  const removed = { ...a, id: 'removed', removed: true };
  const chats = [
    { id: 'first', project: a, unread: false },
    { id: 'hidden', project: removed, unread: true },
    { id: 'second', project: b, unread: true },
    { id: 'third', project: a, unread: true },
  ];
  const find = (id: string, direction: 1 | -1, unread = false) =>
    adjacentChat(
      chats,
      [b, removed, a],
      (t) => t.project,
      id,
      direction,
      (t) => !unread || t.unread,
    )?.id;
  assert.equal(find('second', 1), 'first');
  assert.equal(find('first', -1), 'second');
  assert.equal(find('third', 1, true), 'second');
  assert.equal(find('second', -1, true), 'third');
  assert.equal(find('second', 1, true), 'third');
  chats[3].unread = false;
  assert.equal(find('second', 1, true), undefined);
});
