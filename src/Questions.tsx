import { Button, Checkbox, RadioGroup, TextField } from '@nkzw/design';
import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft';
import { ArrowRightIcon } from '@phosphor-icons/react/ArrowRight';
import { XIcon } from '@phosphor-icons/react/X';
import { useRef, useState, type FormEvent } from 'react';
import type { Request } from '../agent/protocol.ts';
import { isClaude } from './models.ts';
import { rpc } from './state.ts';
import { Icon } from './UI.tsx';
import './questions.css';

type Answer = { checked?: Array<string>; choice?: string; typed: string };

function answerText({ checked, choice, typed }: Answer, secret = false) {
  const text = secret ? typed : typed.trim();
  return choice ?? (checked?.length ? [...checked, text].filter(Boolean).join(', ') : text);
}
type Draft = { answers: Record<string, Answer>; step: number };
// Retain incomplete answers when switching chats without persisting private input.
const drafts = new WeakMap<Request, Draft>();

export function Questions({ agent, request }: { agent?: string; request: Request }) {
  const [draft, setDraft] = useState<Draft>(
    () =>
      drafts.get(request) ?? {
        step: 0,
        // Codex puts its recommendation first for asynchronous side questions.
        answers: Object.fromEntries(
          request.questions.map(({ id, options }) => [
            id,
            {
              choice: request.itemId && !isClaude(request.threadId) ? options[0] : undefined,
              typed: '',
            },
          ]),
        ),
      },
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const form = useRef<HTMLFormElement>(null);
  const { answers, step } = draft;
  const { questions } = request;
  const q = questions[step];
  const answer = answers[q?.id] ?? { typed: '' };
  const last = step === questions.length - 1;
  const many = questions.length > 1;
  function update(next: Draft) {
    drafts.set(request, next);
    setDraft(next);
    setError('');
  }
  function change(value: Answer) {
    update({ answers: { ...answers, [q.id]: value }, step });
  }
  function go(next: number) {
    update({ answers, step: next });
    requestAnimationFrame(() => {
      const el = form.current;
      if (!el) {
        return;
      }
      const field =
        el.querySelector<HTMLInputElement>('input:checked') ??
        el.querySelector<HTMLInputElement>('input');
      field?.focus({ preventScroll: true });
    });
  }
  async function send(approve?: boolean | 'session', dismiss = false) {
    if (busy) {
      return;
    }
    setBusy(true);
    setError('');
    try {
      await rpc('respond', {
        answers: dismiss
          ? undefined
          : Object.fromEntries(
              questions.map(({ id, secret }) => [id, answerText(answers[id], secret)]),
            ),
        approve,
        dismiss,
        id: request.id,
      });
      drafts.delete(request);
    } catch (error_) {
      setError(error_ instanceof Error ? error_.message : String(error_));
      setBusy(false);
    }
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !answerText(answer)) {
      return;
    }
    if (!last) {
      go(step + 1);
    } else {
      void send();
    }
  }
  return (
    <div aria-busy={busy} className="questionPanel">
      {agent && <div className="questionSource">{agent}</div>}
      {request.kind === 'approval' ? (
        <>
          <div className="approvalDetail">{request.text}</div>
          <div className="agentControls">
            <Button action={() => send(false)} disabled={busy}>
              Decline
            </Button>
            {request.allowSession && (
              <Button action={() => send('session')} disabled={busy}>
                Allow for session
              </Button>
            )}
            <Button action={() => send(true)} disabled={busy}>
              Allow once
            </Button>
          </div>
        </>
      ) : (
        q && (
          <form aria-label="Answer questions" onSubmit={submit} ref={form}>
            <div className="questionBody" key={q.id}>
              <div className="questionTitle">
                <strong aria-live="polite">{q.text}</strong>
                {many && (
                  <span className="questionStep">
                    {step + 1} of {questions.length}
                  </span>
                )}
                <Icon
                  disabled={busy}
                  icon={<XIcon />}
                  label={many ? 'Dismiss questions' : 'Dismiss question'}
                  onClick={() => void send(undefined, true)}
                />
              </div>
              {q.multiSelect ? (
                <div aria-label={q.text} className="questionChecks" role="group">
                  {q.options.map((label, i) => (
                    <Checkbox
                      checked={!!answer.checked?.includes(label)}
                      disabled={busy}
                      key={label}
                      label={
                        <>
                          {label}
                          {q.descriptions?.[i] && (
                            <span className="questionSource">{q.descriptions[i]}</span>
                          )}
                        </>
                      }
                      onChange={(checked) =>
                        change({
                          ...answer,
                          checked: q.options.filter((option) =>
                            option === label ? checked : answer.checked?.includes(option),
                          ),
                        })
                      }
                    />
                  ))}
                </div>
              ) : (
                q.options.length > 0 && (
                  <RadioGroup
                    disabled={busy}
                    label={q.text}
                    onChange={(choice) => change({ choice, typed: '' })}
                    options={q.options.map((label, i) => ({
                      description: q.descriptions?.[i],
                      label,
                      value: label,
                    }))}
                    value={answer.choice ?? ''}
                  />
                )
              )}
            </div>
            <div className="answerBar">
              {step > 0 && (
                <Icon
                  disabled={busy}
                  icon={<ArrowLeftIcon />}
                  label="Previous question"
                  onClick={() => go(step - 1)}
                />
              )}
              <TextField
                aria-label={q.options.length ? 'Other answer for ' + q.text : q.text}
                autoComplete="off"
                disabled={busy}
                key={q.id}
                onChange={(e) => change({ checked: answer.checked, typed: e.target.value })}
                placeholder={
                  q.multiSelect
                    ? 'Add another answer'
                    : q.options.length
                      ? 'Or type your own answer'
                      : 'Your answer'
                }
                type={q.secret ? 'password' : 'text'}
                value={answer.typed}
              />
              <Button
                disabled={busy || !answerText(answer)}
                icon={last ? undefined : <ArrowRightIcon />}
                iconPosition="end"
                type="submit"
              >
                {last ? (many ? 'Send answers' : 'Send answer') : 'Next'}
              </Button>
            </div>
          </form>
        )
      )}
      {error && <div role="alert">{error}</div>}
    </div>
  );
}
