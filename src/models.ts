import type { Model } from '../agent/protocol.ts';
import type { Selection, Settings } from './state.ts';

export const isClaude = (id: string) => id.startsWith('claude:');

export const providerFor = (id: string): 'codex' | 'claude' => (isClaude(id) ? 'claude' : 'codex');

export function selection(models: Array<Model>, value?: Selection) {
  const model =
    models.find((m) => m.id === value?.id) ?? models.find((m) => m.isDefault) ?? models[0];
  if (!model) {
    return;
  }
  return {
    effort: value && model.efforts.includes(value.effort) ? value.effort : model.defaultEffort,
    fast: model.fast && !!value?.fast,
    id: model.id,
  };
}

type Defaults = Pick<Settings, 'newChatAgent' | 'claudeModel' | 'codexModel'>;

export function showModelPicker(models: Array<Model>, preferences: Pick<Settings, 'modelPicker'>) {
  return (
    preferences.modelPicker ??
    (models.some((m) => isClaude(m.id)) && models.some((m) => !isClaude(m.id)))
  );
}

export function migrateModels({
  model,
  modelOverrides,
  ...settings
}: Partial<Settings> & { model?: Selection; modelOverrides?: boolean }) {
  // Older preferences always serialized false, even when the switch was never touched.
  if (modelOverrides && settings.modelPicker === undefined) {
    settings.modelPicker = true;
  }
  if (!model) {
    return settings;
  }
  return {
    newChatAgent: providerFor(model.id),
    ...(isClaude(model.id) ? { claudeModel: model } : { codexModel: model }),
    ...settings,
  };
}

export function newChatChoices(models: Array<Model>, preferences: Defaults) {
  const codex = selection(
    models.filter((m) => !isClaude(m.id)),
    preferences.codexModel,
  );
  const claude = selection(
    models.filter((m) => isClaude(m.id)),
    preferences.claudeModel,
  );
  if (codex && claude) {
    return [
      { label: 'Codex', value: codex.id },
      { label: 'Claude Code', value: claude.id },
    ];
  }
}

export function newChatModel(models: Array<Model>, preferences: Defaults) {
  const claude =
    models.some((m) => isClaude(m.id)) &&
    (preferences.newChatAgent === 'claude' || models.every((m) => isClaude(m.id)));
  if (claude) {
    return selection(
      models.filter((m) => isClaude(m.id)),
      preferences.claudeModel,
    )?.id;
  }
  // Let Codex resolve its own default until the user picks a specific model.
  return models.find((m) => !isClaude(m.id) && m.id === preferences.codexModel?.id)?.id;
}

// Provider identity belongs to the thread, even when the global default changes.
export function chatSelection(
  models: Array<Model>,
  chat: { effort?: string; id: string; model?: string; override?: Selection },
  preferences: Defaults & Pick<Settings, 'modelPicker'>,
) {
  const claude = isClaude(chat.id);
  const available = models.filter((m) => isClaude(m.id) === claude);
  const preferred =
    showModelPicker(models, preferences) && chat.override && isClaude(chat.override.id) === claude
      ? chat.override
      : claude
        ? preferences.claudeModel
        : preferences.codexModel;
  if (preferred && isClaude(preferred.id) === claude) {
    return selection(available, preferred);
  }
  if (claude && chat.model) {
    return selection(available, { effort: chat.effort ?? '', fast: false, id: chat.model });
  }
  return selection(available);
}
