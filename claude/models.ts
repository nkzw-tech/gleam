import type { Model, Usage } from '../agent/protocol.ts';
import { probe } from './probe.ts';

const families = ['fable', 'opus', 'sonnet', 'haiku'];
const efforts = ['low', 'medium', 'high', 'xhigh', 'max'];
export type Choice = {
  resolvedModel?: string;
  supportedEffortLevels?: Array<string>;
  supportsEffort?: boolean;
  value: string;
};

export function claudeModels(choices?: Array<Choice>): Array<Model> {
  const recommended = choices?.find((c) => c.value === 'default')?.resolvedModel;
  return families.flatMap((name) => {
    const choice = choices?.find((c) => c.value === name);
    if (choices ? !choice : name === 'fable') {
      return [];
    }
    const levels =
      choice?.supportsEffort === false
        ? []
        : Array.isArray(choice?.supportedEffortLevels)
          ? efforts.filter((e) => choice.supportedEffortLevels!.includes(e))
          : name === 'haiku'
            ? []
            : name === 'sonnet'
              ? efforts.slice(0, 3)
              : efforts;
    return [
      {
        defaultEffort: levels.includes('high') ? 'high' : (levels[0] ?? ''),
        efforts: levels,
        fast: false,
        id: 'claude:' + name,
        isDefault: recommended ? choice?.resolvedModel === recommended : name === 'opus',
        name: 'Claude ' + name[0].toUpperCase() + name.slice(1),
      },
    ];
  });
}

export async function discoverModels(
  binary: string,
  onUsage?: (usage: Usage) => void,
): Promise<Array<Model>> {
  const result = probe(binary, !!onUsage);
  if (onUsage) {
    void result.usage.then(onUsage);
  }
  const choices = await result.models;
  if (Array.isArray(choices)) {
    const models = claudeModels(choices);
    if (models.length) {
      return models;
    }
  }
  return claudeModels();
}
