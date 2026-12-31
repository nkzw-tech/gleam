import assert from 'node:assert/strict';
import { test } from 'vite-plus/test';
import type { Skill } from '../agent/protocol.ts';
import { pickerSkills, skillKey } from './skillVisibility.ts';
function skill(source: Skill['source'], name: string): Skill {
  return { description: '', name, path: '/test/' + name, source };
}
test('keeps user, project and Gleam skills visible without surfacing unused extras', () => {
  const repo = skill('repo', 'pets'),
    user = skill('user', 'custom'),
    builtIn = skill('gleam', 'report'),
    pets = skill('plugin', 'work-pets:pets'),
    utility = skill('system', 'pdf');
  const skills = [repo, user, builtIn, pets, utility];
  assert.deepEqual(pickerSkills(skills, {}, ''), [repo, user, builtIn]);
  assert.deepEqual(pickerSkills(skills, {}, 'pdf'), [utility]);
  assert.deepEqual(pickerSkills(skills, {}, 'pets'), [repo]);
  assert.deepEqual(
    pickerSkills(skills, { [skillKey(pets)]: 'show', [skillKey(repo)]: 'hide' }, 'pets'),
    [pets],
  );
  assert.notEqual(skillKey(repo), skillKey({ ...repo, path: '/other/pets' }));
});
