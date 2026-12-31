import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type { Model } from '../agent/protocol.ts';
import { claudeModels } from '../claude/models.ts';
import {
  migrateModels,
  chatSelection,
  newChatChoices,
  newChatModel,
  selection,
  showModelPicker,
} from '../src/models.ts';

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
  assert.equal(newChatModel(models, {}), undefined);
  assert.equal(newChatModel(models, { codexModel: preferred }), codex.id);
  assert.equal(newChatModel([sonnet, haiku], { codexModel: preferred }), sonnet.id);
  assert.equal(
    newChatModel(models, { claudeModel: { ...preferred, id: haiku.id }, newChatAgent: 'claude' }),
    haiku.id,
  );
  assert.equal(
    newChatModel([codex], { claudeModel: { ...preferred, id: haiku.id }, newChatAgent: 'claude' }),
    undefined,
  );
  assert.equal(newChatModel([], {}), undefined);
});

test('only offer a provider choice when both are installed', () => {
  assert.equal(newChatChoices([codex], {}), undefined);
  assert.equal(newChatChoices([sonnet, haiku], {}), undefined);
  assert.deepEqual(
    newChatChoices(models, { claudeModel: { ...preferred, id: haiku.id } })?.map(
      (choice) => choice.value,
    ),
    [codex.id, haiku.id],
  );
});

test('changing the default never crosses providers on existing chats', () => {
  const claude = { claudeModel: { ...preferred, id: sonnet.id }, modelPicker: false };
  assert.equal(chatSelection(models, { id: 'codex-thread' }, claude)?.id, codex.id);
  assert.deepEqual(chatSelection(models, thread, { codexModel: preferred, modelPicker: false }), {
    effort: '',
    fast: false,
    id: haiku.id,
  });
  assert.equal(chatSelection([codex], thread, claude), undefined);
  assert.equal(chatSelection([sonnet], { id: 'codex-thread' }, claude), undefined);
});

test('overrides are scoped to the current chat and respect the selected model capabilities', () => {
  const chat = { ...thread, override: { ...preferred, id: sonnet.id } };
  assert.deepEqual(chatSelection(models, chat, { modelPicker: true }), {
    effort: 'high',
    fast: false,
    id: sonnet.id,
  });
  assert.equal(chatSelection(models, chat, { modelPicker: false })?.id, haiku.id);
  assert.equal(
    chatSelection(models, { ...thread, override: preferred }, { modelPicker: true })?.id,
    haiku.id,
  );
  assert.deepEqual(selection(models, preferred), preferred);
});

test('agent defaults are independent of the new chat choice and migrate existing settings', () => {
  const claudeModel = { effort: 'medium', fast: false, id: sonnet.id };
  const prefs = { claudeModel, codexModel: preferred, modelPicker: false };
  assert.deepEqual(migrateModels({ model: claudeModel }), { claudeModel, newChatAgent: 'claude' });
  for (const newChatAgent of ['codex', 'claude'] as const) {
    const settings = { ...prefs, newChatAgent };
    assert.equal(newChatModel(models, settings), newChatAgent === 'codex' ? codex.id : sonnet.id);
    assert.deepEqual(chatSelection(models, thread, settings), claudeModel);
    assert.deepEqual(chatSelection(models, { id: 'codex-thread' }, settings), preferred);
  }
});
test('Claude ranks advertised families independently from its recommended model', () => {
  const choices = [
    { resolvedModel: 'opus-5', value: 'default' },
    { value: 'sonnet' },
    { resolvedModel: 'opus-5', value: 'opus' },
    { value: 'haiku' },
  ];
  const advertised = claudeModels([
    ...choices,
    { supportedEffortLevels: ['medium', 'high'], value: 'fable' },
  ]);
  assert.deepEqual(
    advertised.map((m) => m.id),
    ['claude:fable', 'claude:opus', 'claude:sonnet', 'claude:haiku'],
  );
  assert.deepEqual(advertised[0].efforts, ['medium', 'high']);
  assert.equal(selection(advertised)?.id, 'claude:opus');
  assert.equal(claudeModels(choices)[0].id, 'claude:opus');
  assert.equal(
    claudeModels().some((m) => m.id === 'claude:fable'),
    false,
  );
});

test('the picker follows agent availability until explicitly configured', () => {
  assert.equal(showModelPicker([codex], {}), false);
  assert.equal(showModelPicker([sonnet, haiku], {}), false);
  assert.equal(showModelPicker(models, {}), true);
  assert.equal(showModelPicker(models, migrateModels({ modelOverrides: false })), true);
  assert.equal(showModelPicker([codex], migrateModels({ modelOverrides: true })), true);
  assert.equal(showModelPicker(models, migrateModels({ modelPicker: false })), false);
  const override = { ...preferred, effort: 'low', fast: false, id: sonnet.id };
  assert.deepEqual(chatSelection(models, { ...thread, override }, {}), override);
  assert.equal(
    chatSelection(models, { ...thread, override }, { modelPicker: false })?.id,
    haiku.id,
  );
});
