export const bindings = {
  branch: ['Branch chat', 'Mod+Alt+B'],
  capture: ['Move draft to pinned note', 'Mod+Alt+ArrowRight'],
  newChat: ['New chat', 'Mod+N'],
  nextChat: ['Next chat', 'Mod+Alt+ArrowDown'],
  nextUnread: ['Next unread chat', 'Mod+Alt+Shift+ArrowDown'],
  notes: ['Toggle notes', 'Mod+Alt+N'],
  previousChat: ['Previous chat', 'Mod+Alt+ArrowUp'],
  previousUnread: ['Previous unread chat', 'Mod+Alt+Shift+ArrowUp'],
  prompt: ['Focus prompt', 'Mod+L'],
  rename: ['Rename chat', 'Mod+Alt+R'],
  search: ['Search threads', 'Mod+P'],
  settings: ['Open settings', 'Mod+Comma'],
  sidebar: ['Toggle project sidebar', 'Mod+\\'],
} as const;
export type Shortcut = keyof typeof bindings;
export type Keymap = Partial<Record<Shortcut, string>>;
const mac = navigator.platform.includes('Mac');
type Keys = Pick<KeyboardEvent, 'key' | 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>;
export function formatActiveModifiers(e: Keys) {
  return [
    (mac ? e.metaKey : e.ctrlKey) && 'Mod',
    mac && e.ctrlKey && 'Ctrl',
    !mac && e.metaKey && 'Meta',
    e.altKey && 'Alt',
    e.shiftKey && 'Shift',
  ]
    .filter(Boolean)
    .join('+');
}
const labels = new Map(
  Object.entries({
    Alt: mac ? '⌥' : 'Alt',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    ArrowUp: '↑',
    Comma: ',',
    Ctrl: '⌃',
    Enter: mac ? '↩' : 'Enter',
    Meta: 'Win',
    Mod: mac ? '⌘' : 'Ctrl',
    Plus: '+',
    Shift: mac ? '⇧' : 'Shift',
  }),
);
export const formatShortcut = (part: string) => labels.get(part) ?? part;

export function recordKeyCombo(e: Keys) {
  if (!e.key || ['Control', 'Shift', 'Alt', 'Meta', 'Process', 'Unidentified'].includes(e.key)) {
    return null;
  }
  const key = e.altKey && /^Key[A-Z]$/.test(e.code) ? e.code.slice(3) : e.key;
  const name =
    key === ' '
      ? 'Space'
      : key === ','
        ? 'Comma'
        : key === '+'
          ? 'Plus'
          : key.length === 1
            ? key.toUpperCase()
            : key;
  return [formatActiveModifiers(e), name].filter(Boolean).join('+');
}
export function binding(map: Keymap, key: Shortcut) {
  // A saved customization wins over a default added in a later release.
  const fallback = bindings[key][1];
  return map[key] ?? (Object.values(map).includes(fallback) ? '' : fallback);
}
const actions = Object.keys(bindings) as Array<Shortcut>;
export function shortcutFor(e: Keys, map: Keymap) {
  const combo = recordKeyCombo(e);
  return combo ? actions.find((key) => binding(map, key) === combo) : undefined;
}

export function matches(e: Keys, map: Keymap, key: Shortcut) {
  const combo = binding(map, key);
  return !!combo && combo === recordKeyCombo(e);
}
export function parseBinding(raw: string, key: Shortcut, map: Keymap) {
  if (!raw.trim()) {
    return { value: '' };
  }
  const parts = raw.split('+').map((part) => part.trim().toLowerCase());
  const last = parts.pop()!;
  const mods: Array<string> = parts.map((part) => {
    if (['cmd', 'command', '⌘', 'mod'].includes(part)) {
      return 'Mod';
    }
    if (['ctrl', 'control', '⌃'].includes(part)) {
      return mac ? 'Ctrl' : 'Mod';
    }
    if (['option', 'alt', '⌥'].includes(part)) {
      return 'Alt';
    }
    if (['shift', '⇧'].includes(part)) {
      return 'Shift';
    }
    if (!mac && ['meta', 'win'].includes(part)) {
      return 'Meta';
    }
    return '';
  });
  const ordered = ['Mod', 'Ctrl', 'Meta', 'Alt', 'Shift'].filter((mod) => mods.includes(mod));
  const names = [
    'ArrowDown',
    'ArrowUp',
    'ArrowRight',
    'ArrowLeft',
    'Plus',
    'Comma',
    'Enter',
    'Space',
    'Backspace',
    'Delete',
    'Home',
    'End',
    'PageUp',
    'PageDown',
  ];
  const name =
    names.find((n) => n.toLowerCase() === last || labels.get(n) === last) ||
    (/^(?:[a-z0-9]|f(?:[1-9]|1[0-9]|2[0-4])|[./;='[\]\\\u0060-])$/i.test(last)
      ? last.toUpperCase()
      : '');
  if (
    !name ||
    ordered.length !== parts.length ||
    !mods.some((mod) => mod === 'Mod' || mod === 'Ctrl' || mod === 'Meta')
  ) {
    return { error: mac ? 'Use Command or Control with a key.' : 'Use Ctrl or Win with a key.' };
  }
  const value = [...ordered, name].join('+');
  if (
    [
      'Mod+Enter',
      'Mod+S',
      'Mod+Q',
      'Mod+W',
      'Mod+C',
      'Mod+V',
      'Mod+X',
      'Mod+A',
      'Mod+Z',
      'Mod+Shift+Z',
      'Mod+B',
      'Mod+I',
      'Mod+K',
    ].includes(value)
  ) {
    return { error: 'This shortcut is reserved.' };
  }
  for (const other of actions) {
    if (other !== key && binding(map, other) === value) {
      return { error: 'Already assigned to “' + bindings[other][0] + '”.' };
    }
  }
  return { value };
}

export function shortcutLabel(map: Keymap, key: Shortcut) {
  return binding(map, key)
    .split('+')
    .map(formatShortcut)
    .join(mac ? '' : '+');
}
