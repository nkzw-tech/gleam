import type { Model } from '../codex/types.ts';
import type { Selection } from './state.ts';

export const isClaude = (id: string) => id.startsWith('claude:');

export const providerFor = (id: string) => (isClaude(id) ? 'claude' : 'codex');

export function selection(models: Array<Model>, value?: Selection) {
  const model =
    models.find((m) => m.id === value?.id) ??
    models.find((m) => m.isDefault && !isClaude(m.id)) ??
    models[0];
  if (!model) {
    return;
  }
  return {
    effort: value && model.efforts.includes(value.effort) ? value.effort : model.defaultEffort,
    fast: model.fast && !!value?.fast,
    id: model.id,
  };
}

// Leave Codex's default untouched unless a specific model was requested.
export function newChatModel(models: Array<Model>, preference?: Selection) {
  if (preference && models.some((m) => m.id === preference.id)) {
    return preference.id;
  }
  return models.length && models.every((m) => isClaude(m.id)) ? selection(models)?.id : undefined;
}

// Keep the one-click flow when there is no provider choice.
export function newChatChoices(models: Array<Model>, preference?: Selection) {
  const codex = selection(
    models.filter((m) => !isClaude(m.id)),
    preference,
  );
  const claude = selection(
    models.filter((m) => isClaude(m.id)),
    preference,
  );
  if (codex && claude) {
    return [
      { label: 'Codex', value: codex.id },
      { label: 'Claude Code', value: claude.id },
    ];
  }
}

// Provider identity belongs to the thread, even when the global default changes.
export function chatSelection(
  models: Array<Model>,
  chat: { effort?: string; id: string; model?: string; override?: Selection },
  preferences: { model?: Selection; modelOverrides: boolean },
) {
  const claude = isClaude(chat.id);
  const available = models.filter((m) => isClaude(m.id) === claude);
  const preferred = preferences.modelOverrides && chat.override ? chat.override : preferences.model;
  if (preferred && isClaude(preferred.id) === claude) {
    return selection(available, preferred);
  }
  if (claude && chat.model) {
    return selection(available, { effort: chat.effort ?? '', fast: false, id: chat.model });
  }
  return selection(available);
}
