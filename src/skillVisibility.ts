import type { Skill } from '../agent/protocol.ts';

export type Visibility = 'show' | 'search' | 'hide';
export type SkillPreferences = Record<string, Visibility>;

// Keep specialized utilities discoverable without filling the empty picker.
const searchable = new Set([
  'desktop-review',
  'openai-docs',
  'pdf',
  'plugin-management',
  'presentations',
  'skill-creator',
  'spreadsheets',
  'video-understanding',
  'visualize',
]);

export function skillKey(skill: Skill) {
  return JSON.stringify([
    skill.source,
    skill.name,
    skill.source === 'repo' ? skill.path : skill.plugin,
  ]);
}
function defaultVisibility(skill: Skill): Visibility {
  if (skill.source !== 'system' && skill.source !== 'plugin') {
    return 'show';
  }
  const name = skill.name.split(':').at(-1)!;
  if (skill.source === 'system' && name === 'imagegen') {
    return 'show';
  }
  return searchable.has(name) ? 'search' : 'hide';
}
export function visibility(skill: Skill, preferences: SkillPreferences) {
  return preferences[skillKey(skill)] ?? defaultVisibility(skill);
}
export function pickerSkills(skills: Array<Skill>, preferences: SkillPreferences, query: string) {
  return skills
    .filter((skill) => {
      const mode = visibility(skill, preferences);
      return (
        mode !== 'hide' && (mode === 'show' || !!query) && skill.name.toLowerCase().includes(query)
      );
    })
    .sort(
      (a, b) =>
        Number(b.name.toLowerCase().startsWith(query)) -
        Number(a.name.toLowerCase().startsWith(query)),
    );
}
