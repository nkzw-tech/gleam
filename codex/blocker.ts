export function answerText(text: string, phase?: string, streaming = false) {
  if (phase && phase !== 'final_answer') {
    return text;
  }
  // Scheduled Codex replies wrap Markdown in a delivery envelope. Never
  // interpret markup inside prose, code examples, or a quoted user message.
  const heartbeat = '<heartbeat>';
  if (text.startsWith(heartbeat)) {
    const message =
      /^<heartbeat>\s*<automation_id>[^<>]+<\/automation_id>\s*<decision>NOTIFY<\/decision>\s*<message>([\s\S]*?)<\/message>\s*<\/heartbeat>\s*$/
        .exec(text)?.[1]
        ?.trim();
    if (message && !message.includes('</heartbeat>')) {
      return message;
    }
    if (streaming && !text.includes('</heartbeat>')) {
      return '';
    }
  } else if (streaming && heartbeat.startsWith(text)) {
    return '';
  }
  return text;
}
