import type { Item } from '../agent/protocol.ts';

const prefix = '::browser-complete{title="';

// Codex sends a standalone commentary message after computer use.
export function browserTitle(text: string) {
  const source = text.trim();
  if (source.startsWith(prefix) && source.endsWith('"}')) {
    try {
      const title = JSON.parse(source.slice(prefix.length - 1, -1));
      if (typeof title === 'string' && title.trim()) {
        return title.trim();
      }
    } catch {
      // Leave malformed directives readable as ordinary text.
    }
  }
}

// Wait for item/completed before rendering a possible directive.
export function pendingBrowserTitle(item: Item) {
  if (item.type !== 'assistant' || (item.phase && item.phase !== 'commentary')) {
    return false;
  }
  const text = item.text.trimStart();
  return prefix.startsWith(text) || text.startsWith(prefix);
}
