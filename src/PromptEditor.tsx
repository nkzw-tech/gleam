import { MarkdownEditor, type MarkdownEditorProps } from '@nkzw/design-editor';
import type { TiptapEditorHTMLElement } from '@tiptap/core';

// The composer sends on Enter and starts a new line with Shift+Enter.
// Let > start a quote immediately, including after a hard break.
export function handleQuoteKey(target: EventTarget, key: '>' | ' ' | 'Enter') {
  const { editor } = target as TiptapEditorHTMLElement;
  if (!editor?.isFocused || editor.isDestroyed || !editor.isEditable) {
    return false;
  }
  const { $from, empty, from } = editor.state.selection;
  if (
    !empty ||
    $from.parent.type.name !== 'paragraph' ||
    $from.marks().some(({ type }) => type.spec.code || type.name === 'link')
  ) {
    return false;
  }
  const afterBreak = $from.nodeBefore?.type.name === 'hardBreak';
  if ($from.parentOffset && !afterBreak) {
    return false;
  }
  const quoted = editor.isActive('blockquote');
  if (quoted && key === ' ') {
    return true;
  }
  if (quoted ? key !== 'Enter' : key !== '>' || $from.depth !== 1) {
    return false;
  }
  const chain = editor.chain();
  if (afterBreak) {
    chain.deleteRange({ from: from - 1, to: from }).splitBlock();
  }
  return (quoted ? chain.lift('blockquote') : chain.wrapIn('blockquote')).scrollIntoView().run();
}

export function PromptEditor(props: MarkdownEditorProps) {
  return (
    <MarkdownEditor
      aria-label="Prompt"
      placeholder="What’s your next idea?"
      toolbar={false}
      variant="plain"
      {...props}
    />
  );
}
