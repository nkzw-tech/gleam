export const blockerInstruction =
  'Only if work cannot continue without user intervention, explain why and end the final answer with a separate line ::blocked{reason="short reason without secrets"}. Do not use it for optional follow-ups, retries or pending questions.';

const resolvedPrefix = '::resolved{review=';
export function resolvedReview(text: string, phase?: string) {
  if ((phase && phase !== 'final_answer') || !text.includes(resolvedPrefix)) {
    return;
  }
  return /\n::resolved\{review="([a-f0-9-]{36})"\}$/.exec(text.trimEnd())?.[1];
}

const prefix = '::blocked{reason=';

// Only reserve the last, unindented line of a final answer. Examples in
// Markdown, commentary, quotes and user messages must remain ordinary text.
export function blockerReason(text: string, phase?: string) {
  if ((phase && phase !== 'final_answer') || !text.includes(prefix)) {
    return;
  }
  const source = text.trimEnd();
  const line = source.slice(source.lastIndexOf('\n') + 1);
  if (!line.startsWith(prefix) || !line.endsWith('}')) {
    return;
  }
  try {
    const value: unknown = JSON.parse(line.slice(prefix.length, -1));
    if (typeof value === 'string' && value.trim()) {
      return value.trim().replaceAll(/\s+/g, ' ').slice(0, 240);
    }
  } catch {
    // Malformed directives should remain visible.
  }
}

export function answerText(text: string, phase?: string, streaming = false) {
  if (phase && phase !== 'final_answer') {
    return text;
  }
  const start = text.lastIndexOf('\n') + 1;
  const line = text.slice(start);
  if (
    streaming &&
    line &&
    [prefix, resolvedPrefix].some((p) => p.startsWith(line) || line.startsWith(p))
  ) {
    return text.slice(0, start).trimEnd();
  }
  const reason = blockerReason(text, phase);
  if (!reason && !resolvedReview(text, phase)) {
    return text;
  }
  const source = text.trimEnd();
  return source.slice(0, source.lastIndexOf('\n') + 1).trimEnd() || reason || text;
}
