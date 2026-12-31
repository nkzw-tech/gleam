import { randomUUID } from 'node:crypto';
import type { AgentAPI, Question, Request } from '../agent/protocol.ts';

type Input = {
  command?: string;
  file_path?: string;
  notebook_path?: string;
  path?: string;
  pattern?: string;
  questions?: Array<{
    multiSelect?: boolean;
    options: Array<{ description?: string; label: string }>;
    question: string;
  }>;
  skill?: string;
  url?: string;
};

export type Control = {
  input?: Input;
  subtype?: string;
  tool_name?: string;
  tool_use_id?: string;
};

// Only show the requested operation. Keep full input, permission updates,
// private tool arguments and contents of edited files on the CLI side.
function operation(tool: string, input: Input) {
  switch (tool) {
    case 'Bash':
      return input.command;
    case 'Edit':
    case 'Read':
    case 'Write':
      return input.file_path;
    case 'NotebookEdit':
      return input.notebook_path;
    case 'WebFetch':
      return input.url;
    case 'Skill':
      return input.skill;
    case 'Grep':
    case 'Glob':
      return input.pattern && [input.pattern, input.path].filter(Boolean).join(' · ');
  }
}

export function prompt(control: Control, threadId: string, wireId: string) {
  const { input, tool_name: tool } = control;
  if (control.subtype !== 'can_use_tool' || !tool || !input) {
    return;
  }
  const asks = tool === 'AskUserQuestion';
  const requests = asks ? input.questions : undefined;
  const detail = operation(tool, input);
  const questions: Array<Question> = [];
  if (asks) {
    if (!Array.isArray(requests) || !requests.length) {
      return;
    }
    const seen = new Set<string>();
    for (const row of requests) {
      if (
        typeof row?.question !== 'string' ||
        !row.question.trim() ||
        seen.has(row.question) ||
        !Array.isArray(row.options) ||
        !row.options.every(
          (entry) =>
            typeof entry?.label === 'string' &&
            (entry.description == null || typeof entry.description === 'string'),
        )
      ) {
        return;
      }
      seen.add(row.question);
      questions.push({
        descriptions: row.options.map((o) => o.description),
        id: String(questions.length),
        ...(row.multiSelect === true && { multiSelect: true }),
        options: row.options.map((o) => o.label),
        text: row.question,
      });
    }
  } else if (typeof detail !== 'string' || !detail.trim()) {
    return;
  }
  const request: Request = {
    id: 'claude:' + randomUUID(),
    itemId: control.tool_use_id,
    kind: asks ? 'questions' : 'approval',
    questions,
    text: asks ? '' : tool + '\n' + detail,
    threadId,
  };
  return {
    answer(response: AgentAPI['respond']['params']) {
      if (response.id !== request.id) {
        throw Error('This request has changed.');
      }
      if (response.dismiss || response.approve === false) {
        return { behavior: 'deny', message: 'Declined by user.' };
      }
      if (asks) {
        const answers = Object.fromEntries(
          questions.map((q) => {
            const value = response.answers?.[q.id];
            if (typeof value !== 'string' || !value.trim()) {
              throw Error('Answer each question before sending.');
            }
            return [q.text, value];
          }),
        );
        return { behavior: 'allow', updatedInput: { ...input, answers } };
      }
      if (response.approve !== true) {
        throw Error('Allow this request once or decline it.');
      }
      return { behavior: 'allow', updatedInput: input };
    },
    request,
    wireId,
  };
}
