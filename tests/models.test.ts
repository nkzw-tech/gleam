import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type { Model } from '../codex/types.ts';
import { chatSelection, newChatChoices, newChatModel, selection } from '../src/models.ts';

const codex = {
  defaultEffort: 'medium',
  efforts: ['medium', 'high', 'max'],
  fast: true,
  id: 'sol',
  isDefault: true,
  name: 'Sol',
} satisfies Model;
const sonnet = {
  ...codex,
  defaultEffort: 'high',
  efforts: ['low', 'medium', 'high'],
  fast: false,
  id: 'claude:sonnet',
  isDefault: false,
  name: 'Claude Sonnet',
};
const haiku = {
  ...sonnet,
  defaultEffort: '',
  efforts: [],
  id: 'claude:haiku',
  name: 'Claude Haiku',
};
const models = [codex, sonnet, haiku];
const preferred = { effort: 'max', fast: true, id: codex.id };
const thread = { id: 'claude:session', model: haiku.id };

test('new chats preserve the Codex default and support Claude-only installations', () => {
  assert.equal(newChatModel(models), undefined);
  assert.equal(newChatModel(models, preferred), codex.id);
  assert.equal(newChatModel([sonnet, haiku], preferred), sonnet.id);
  assert.equal(newChatModel(models, { ...preferred, id: haiku.id }), haiku.id);
  assert.equal(newChatModel([codex], { ...preferred, id: haiku.id }), undefined);
  assert.equal(newChatModel([]), undefined);
});

test('only offer a provider choice when both are installed', () => {
  assert.equal(newChatChoices([codex]), undefined);
  assert.equal(newChatChoices([sonnet, haiku]), undefined);
  assert.deepEqual(
    newChatChoices(models, { ...preferred, id: haiku.id })?.map((choice) => choice.value),
    [codex.id, haiku.id],
  );
});

test('changing the default never crosses providers on existing chats', () => {
  const claude = { model: { ...preferred, id: sonnet.id }, modelOverrides: false };
  assert.equal(chatSelection(models, { id: 'codex-thread' }, claude)?.id, codex.id);
  assert.deepEqual(chatSelection(models, thread, { model: preferred, modelOverrides: false }), {
    effort: '',
    fast: false,
    id: haiku.id,
  });
  assert.equal(chatSelection([codex], thread, claude), undefined);
  assert.equal(chatSelection([sonnet], { id: 'codex-thread' }, claude), undefined);
});

test('overrides are scoped to the current chat and respect the selected model capabilities', () => {
  const chat = { ...thread, override: { ...preferred, id: sonnet.id } };
  assert.deepEqual(chatSelection(models, chat, { modelOverrides: true }), {
    effort: 'high',
    fast: false,
    id: sonnet.id,
  });
  assert.equal(chatSelection(models, chat, { modelOverrides: false })?.id, haiku.id);
  assert.equal(
    chatSelection(models, { ...thread, override: preferred }, { modelOverrides: true })?.id,
    haiku.id,
  );
  assert.deepEqual(selection(models, preferred), preferred);
});
