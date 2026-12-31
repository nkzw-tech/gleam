import { randomUUID } from 'node:crypto';
import type { Request, AgentAPI, Item } from '../agent/protocol.ts';
import type { ID } from './transport.ts';

type Prompt = {
  additionalPermissions?: unknown;
  availableDecisions?: Array<unknown>;
  command?: string;
  cwd?: string;
  grantRoot?: string;
  isBlocking?: boolean;
  kind?: string;
  networkApprovalContext?: unknown;
  permissions?: unknown;
  questions?: Array<{
    id: string;
    isSecret?: boolean;
    options?: Array<{ description?: string; label: string }>;
    question: string;
  }>;
  reason?: string;
  threadId: string;
};
type Response = AgentAPI['respond']['params'];
type Answer =
  | { answers: Record<string, { answers: Array<string> }> }
  | { permissions: unknown; scope: 'turn' | 'session' }
  | { decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel' };
export type PendingQuestion = {
  answer: (response: Response) => Answer;
  request: Request;
  wireId: ID;
};

export function question(method: string, wireId: ID, p: Prompt): PendingQuestion | undefined {
  const request: Request = {
    id: randomUUID(),
    kind: 'approval',
    questions: [],
    text: '',
    threadId: p.threadId,
  };
  switch (method) {
    case 'item/tool/requestUserInput':
      if (!p.questions?.length) {
        return;
      }
      request.kind = 'questions';
      request.nonBlocking = p.isBlocking === false;
      request.questions = p.questions.map((q) => ({
        descriptions: q.options?.map((o) => o.description),
        id: q.id,
        options: q.options?.map((o) => o.label) ?? [],
        secret: q.isSecret,
        text: q.question,
      }));
      return {
        answer: ({ answers }) => ({
          answers: Object.fromEntries(
            request.questions.map((q) => [
              q.id,
              { answers: answers?.[q.id] ? [answers[q.id]] : [] },
            ]),
          ),
        }),
        request,
        wireId,
      };
    case 'item/permissions/requestApproval':
      request.allowSession = true;
      request.text = [p.reason ?? 'Allow these permissions?', JSON.stringify(p.permissions)].join(
        '\n',
      );
      return {
        answer: ({ approve }) => ({
          permissions: approve === true || approve === 'session' ? p.permissions : {},
          scope: approve === 'session' ? 'session' : 'turn',
        }),
        request,
        wireId,
      };
    case 'item/fileChange/requestApproval':
      request.text = [p.reason || 'Allow file changes?', p.grantRoot].filter(Boolean).join('\n');
      break;
    case 'item/commandExecution/requestApproval':
      request.text = [
        p.reason || 'Allow this command?',
        p.cwd,
        p.command,
        JSON.stringify(p.additionalPermissions ?? p.networkApprovalContext),
      ]
        .filter(Boolean)
        .join('\n');
      break;
    default:
      return;
  }
  request.allowSession = p.availableDecisions?.length
    ? p.availableDecisions.includes('acceptForSession')
    : !p.kind || p.kind === 'command';
  return {
    answer: ({ approve }) => {
      const decision =
        approve === 'session' && request.allowSession
          ? 'acceptForSession'
          : approve === true
            ? 'accept'
            : 'decline';
      if (p.availableDecisions?.length && !p.availableDecisions.includes(decision)) {
        return { decision: 'cancel' };
      }
      return { decision };
    },
    request,
    wireId,
  };
}

// Side questions are ordinary assistant items, not blocking JSON-RPC calls.
// Codex correlates each answer by the original item ID and question index.
export function sideQuestion(threadId: string, item: Item): Request | undefined {
  if (!item.questions?.length) {
    return;
  }
  return {
    id: JSON.stringify([threadId, item.id]),
    itemId: item.id,
    kind: 'questions',
    nonBlocking: true,
    questions: item.questions.map(({ options, title }, index) => ({
      id: JSON.stringify(['request_user_input_async', item.id, index]),
      options,
      text: title,
    })),
    text: '',
    threadId,
    turnId: item.turnId,
  };
}

export function sideReply(request: Request, answers: Record<string, string>) {
  const rows = request.questions.map(({ id }) => ({ answer: answers[id], questionItemId: id }));
  return (
    '<send_user_message_question_reply>\n' +
    JSON.stringify(rows) +
    '\n</send_user_message_question_reply>'
  );
}

export function replyText(text: string) {
  const match = text.match(
    /^<send_user_message_question_reply>\s*([\s\S]+?)\s*<\/send_user_message_question_reply>$/,
  );
  if (!match) {
    return text;
  }
  try {
    const rows = JSON.parse(match[1]);
    if (
      Array.isArray(rows) &&
      rows.length &&
      rows.every((row) => typeof row?.answer === 'string' && typeof row.questionItemId === 'string')
    ) {
      return rows.map((row) => row.answer).join('\n\n');
    }
  } catch {
    /* Keep regular messages verbatim. */
  }
  return text;
}
