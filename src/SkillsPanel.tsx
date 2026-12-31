import { SearchField, Switch } from '@nkzw/design';
import { useEffect, useState } from 'react';
import type { Skill } from '../agent/protocol.ts';
import { skillKey, visibility } from './skillVisibility.ts';
import { rpc, settings, useDirectory, useWindow, useWorkspace } from './state.ts';

const groups = {
  admin: 'Organization',
  gleam: 'Gleam',
  plugin: 'Plugins',
  repo: 'This project',
  system: 'Codex',
  user: 'Your skills',
} as const;

export function SkillsPanel() {
  const {
    state: { active },
  } = useWindow();
  const {
    home,
    preferences: { skillVisibility },
  } = useWorkspace();
  const threads = useDirectory();
  const cwd = threads[active]?.cwd || home;
  const [query, search] = useState('');
  const [list, setList] = useState<Array<Skill>>();
  useEffect(() => {
    let live = true;
    void rpc('skills', { cwd }).then(
      (result) => {
        if (live) {
          setList(result);
        }
      },
      () => {
        if (live) {
          setList([]);
        }
      },
    );
    return () => {
      live = false;
    };
  }, [cwd]);
  const q = query.trim().toLowerCase();
  const matches = list?.filter((s) =>
    [s.name, s.plugin, groups[s.source]].some((value) =>
      value?.toLowerCase().includes(q.replace(/^\$/, '')),
    ),
  );
  return (
    <>
      <SearchField
        aria-controls="skill-list"
        label="Search skills"
        onChange={search}
        value={query}
      />
      <div className="settingsScroll restoreList" id="skill-list" key={query}>
        <p className="skillHint">
          Choose which skills can appear when you type $. Codex can still use hidden skills
          automatically.
        </p>
        {matches?.length === 0 && (
          <p>{list?.length ? 'No matching skills' : 'Skills unavailable'}</p>
        )}
        {Array.from(new Set(matches?.map((skill) => skill.source)), (source) => {
          const title = groups[source];
          const rows = matches?.filter((skill) => skill.source === source);
          return rows?.length ? (
            <div className="restoreGroup" key={source}>
              <h3>{title}</h3>
              {rows.map((skill) => {
                const key = skillKey(skill);
                return (
                  <div className="skillLine" key={key}>
                    <div title={skill.description}>
                      <strong>${skill.name}</strong>
                      <small>{skill.description}</small>
                    </div>
                    <Switch
                      aria-label={'Show $' + skill.name + ' in the picker'}
                      checked={visibility(skill, skillVisibility) !== 'hide'}
                      label={null}
                      onChange={(show) =>
                        settings({
                          skillVisibility: { ...skillVisibility, [key]: show ? 'show' : 'hide' },
                        })
                      }
                    />
                  </div>
                );
              })}
            </div>
          ) : null;
        })}
      </div>
    </>
  );
}
