import { SearchField } from '@nkzw/design';
import { useState } from 'react';
import icons from 'virtual:project-icons';

const favorites = [
  'Folder',
  'Code',
  'Terminal',
  'GitBranch',
  'Stack',
  'Database',
  'Cloud',
  'Globe',
  'Lightning',
  'Planet',
  'RocketLaunch',
  'Star',
  'Sun',
  'Moon',
  'Mountains',
  'Tree',
  'Notebook',
  'BookOpen',
  'PencilSimple',
  'Palette',
  'Camera',
  'MusicNotes',
  'GameController',
  'Heart',
  'Cube',
  'Atom',
  'Robot',
  'Brain',
  'Circuitry',
  'Compass',
  'Coffee',
  'Cat',
];
const aliases = new Map(
  Object.entries({
    Code: 'development programming',
    GameController: 'gamepad gaming',
    GithubLogo: 'git',
    Lightning: 'bolt',
    MagnifyingGlass: 'search',
    NotePencil: 'edit',
    PencilSimple: 'write',
    RocketLaunch: 'ship',
    Terminal: 'shell command cli',
  }),
);
const names = new Set([...favorites, ...Object.keys(icons).sort()])
  .values()
  .filter((name) => icons[name])
  .map((name) => {
    const words = name.replaceAll(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
    return {
      label: name[0] + words.slice(1),
      name,
      terms: (name + ' ' + words + ' ' + (aliases.get(name) ?? '')).toLowerCase(),
    };
  })
  .toArray();

function Glyph({ name }: { name: string }) {
  return (
    <span className="projectGlyph" style={{ maskImage: `url("${icons[name] ?? icons.Folder}")` }} />
  );
}

type Picker = {
  onChange: (name: string) => void;
  selected?: string;
  tint?: string;
};

export default function ProjectIcons(props: Picker | { name: string }) {
  return 'name' in props ? <Glyph name={props.name} /> : <IconGrid {...props} />;
}

function IconGrid({ onChange, selected, tint }: Picker) {
  const [query, search] = useState('');
  const [focus, setFocus] = useState(0);
  const [limit, show] = useState(96);
  const terms = query.trim().toLowerCase().split(/\s+/);
  const matches = names.filter((icon) => terms.every((term) => icon.terms.includes(term)));
  return (
    <>
      <SearchField
        autoFocus
        label="Search icons"
        onChange={(value) => {
          setFocus(0);
          show(96);
          search(value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            if (matches.length) {
              onChange(matches[0].name);
            }
          }
        }}
        value={query}
      />
      <div
        aria-label="Project icons"
        className="iconGrid"
        data-nkzw-accent={tint}
        key={query}
        onKeyDown={(event) => {
          const grid = event.currentTarget;
          const columns = getComputedStyle(grid).gridTemplateColumns.split(' ').length;
          const offset = { ArrowDown: columns, ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns };
          if (Object.hasOwn(offset, event.key)) {
            event.preventDefault();
            const index = focus + offset[event.key as keyof typeof offset];
            grid.querySelector<HTMLButtonElement>(`button:nth-child(${index + 1})`)?.focus();
          }
        }}
        onScroll={({ currentTarget: el }) => {
          if (el.scrollTop + el.clientHeight >= el.scrollHeight - 180 && limit < matches.length) {
            show(limit + 96);
          }
        }}
        role="group"
      >
        {matches.slice(0, limit).map(({ label, name }, index) => (
          <button
            aria-label={label}
            aria-pressed={selected === name}
            key={name}
            onClick={() => onChange(name)}
            onFocus={() => setFocus(index)}
            tabIndex={index === focus ? 0 : -1}
            title={label}
            type="button"
          >
            <Glyph name={name} />
          </button>
        ))}
        {!matches.length && <span role="status">No matching icons</span>}
      </div>
    </>
  );
}
