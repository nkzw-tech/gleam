export function answerText(text: string, phase?: string, streaming = false) {
  if (phase && phase !== 'final_answer') {
    return text;
  }
  // Scheduled Codex replies wrap Markdown in a delivery envelope. Never
  // interpret markup inside prose, code examples, or a quoted user message.
  const heartbeat = '<heartbeat>';
  const candidate = text.trimStart();
  if (candidate.startsWith(heartbeat)) {
    const envelope =
      /^<heartbeat>\s*<automation_id>[^<>]+<\/automation_id>\s*<decision>\s*(NOTIFY|DONT_NOTIFY)\s*<\/decision>\s*(?:<message>([\s\S]*?)<\/message>\s*)?<\/heartbeat>\s*$/.exec(
        candidate,
      );
    if (envelope && !envelope[2]?.includes('</heartbeat>')) {
      if (envelope[1] === 'DONT_NOTIFY') {
        return '';
      }
      return envelope[2]?.trim() || text;
    }
    if (streaming && !candidate.includes('</heartbeat>')) {
      return '';
    }
  } else if (streaming && heartbeat.startsWith(candidate)) {
    return '';
  }
  return text;
}
