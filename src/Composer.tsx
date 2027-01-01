import { Button, TagInput, TypeaheadDataSource } from '@nkzw/design';
import type { MarkdownEditorHandle } from '@nkzw/design-editor';
import { ArrowUpIcon } from '@phosphor-icons/react/ArrowUp';
import { ClockIcon } from '@phosphor-icons/react/Clock';
import { PencilSimpleIcon } from '@phosphor-icons/react/PencilSimple';
import { StopIcon } from '@phosphor-icons/react/Stop';
import { XIcon } from '@phosphor-icons/react/X';
import { Markdown } from '@pierre/words/react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { machineId } from '../agent/machines.ts';
import { capabilitiesFor } from '../agent/protocol.ts';
import { visibleQueue } from '../agent/workspace.ts';
import type { Feedback } from '../electron/bridge.ts';
import { captureDraft, showCapture } from '../notes/capture.ts';
import { prepareGlide } from '../notes/glide.ts';
import { flushNotes } from '../notes/state.ts';
import { ProblemDetails } from './Activity.tsx';
import { feedbackKey } from './artifacts.ts';
import { owningMachine, unavailable } from './destinations.ts';
import { useFolderCompletion } from './FolderCompletion.tsx';
import { useMentions } from './Mentions.tsx';
import { chatSelection } from './models.ts';
import { ThreadModel } from './Preferences.tsx';
import { handleQuoteKey, PromptEditor } from './PromptEditor.tsx';
import type { Reference, References } from './references.ts';
import { matches } from './shortcuts.ts';
import {
  attempt,
  attachFiles,
  isUnread,
  markUnread,
  reportError,
  resumeQueue,
  create,
  projectFor,
  rpc,
  save,
  savePromptDraft,
  send,
  recoverFailed,
  removeQueued,
  stored,
  updateThread,
  useWindow,
  useWorkspace,
  type Chat,
  type Message,
} from './state.ts';
import { transition } from './transition.ts';
import { Icon } from './UI.tsx';
import { useImage } from './useImage.ts';
import { promptText, usePromptDraft } from './usePromptDraft.ts';
import './queue.css';
// Replies and notes are picked in place. The Markdown editor stays the only text field.
const referenceSource = new TypeaheadDataSource<Reference>(null, 0);
type PausedDraft = {
  mentions?: Message['mentions'];
  references?: References;
  text: string;
};
const noFolders = async () => [];
function Attachment({ label, path, remove }: { label: string; path: string; remove: () => void }) {
  const [src, fail] = useImage({ cwd: '', path, thumbnail: true });
  return (
    <div className="promptImage" title={path}>
      {src ? <img alt={label} onError={() => fail('')} src={src} /> : <span>{label}</span>}
      <Icon icon={<XIcon weight="bold" />} label={'Remove ' + label} onClick={remove} />
    </div>
  );
}

export function Composer({
  chat,
  children,
  clear,
  collapseImage,
  feedback,
  follow,
  imageExpanded,
  select,
}: {
  chat: Chat;
  children?: ReactNode;
  clear: () => void;
  collapseImage: () => void;
  feedback?: Feedback;
  follow: () => void;
  imageExpanded: boolean;
  select: (id: string, origin: Chat) => void;
}) {
  const data = useWorkspace();
  const { machines, preferences: p } = data;
  const { active, id, pending, queue, references, review } = chat;
  const { steer } = capabilitiesFor(id);
  const machine = owningMachine(machines, id);
  const models = machine?.models ?? data.models;
  const offline = unavailable(data, id);
  const remote = !!machineId(id);
  function setReferences(next?: References) {
    updateThread(id, { references: next?.length ? next : undefined });
  }
  const [dragging, setDragging] = useState(false);
  const tags = references?.filter((r) => !r.image);
  const recovered = chat.loaded && !chat.loading && !offline ? chat.recover : [];
  const sharedQueue = visibleQueue(chat.sharedQueue ?? [], chat.items);
  const queuedMessages: Array<Message & { editable?: boolean; queuedId?: string }> = [
    ...sharedQueue.map((m) => ({ ...m, key: m.queuedId })),
    ...chat.sending.filter((m) => m.queued).map((m) => ({ ...m, editable: false })),
    ...queue.filter((m) => !chat.sending.some((s) => s.key === m.key)),
  ];
  const draftKey = 'draft:' + id;
  const stashKey = 'pausedDraft:' + id;
  const [paused, setPaused] = useState(() => stored<Array<PausedDraft>>(stashKey, []));
  function stash(next: typeof paused) {
    save(stashKey, next);
    setPaused(next);
  }
  const [draft, update] = usePromptDraft(id, (text) =>
    stash([{ text }, ...stored<Array<PausedDraft>>(stashKey, [])]),
  );
  function restore() {
    mentions.replace(paused[0]?.mentions);
    update(paused[0]?.text ?? '');
    setReferences(paused[0]?.references);
    if (paused.length) {
      stash(paused.slice(1));
    }
  }
  const ref = useRef<MarkdownEditorHandle>(null);
  const {
    state: { editing, promptFocus },
  } = useWindow();
  const sending = useRef(false);
  const focus = () => ref.current?.focus({ defaultSelection: 'rootEnd', preventScroll: true });
  const emptyChat = !chat.items.length && chat.loaded;
  useEffect(() => {
    if (!editing && (references?.length || emptyChat)) {
      focus();
    }
  }, [references, emptyChat, editing]);
  const attach = useCallback(
    (handle: MarkdownEditorHandle | null) => {
      ref.current = handle;
      if (promptFocus) {
        handle?.focus({ defaultSelection: 'rootEnd', preventScroll: true });
      }
    },
    [promptFocus],
  );
  const folders = useFolderCompletion(ref, remote ? noFolders : undefined);
  const mentions = useMentions(chat, draft, folders.host, ref);
  function readPrompt() {
    if (!review && isUnread(chat)) {
      attempt(markUnread(id, false));
    }
  }

  const offer = !pending && !draft.trim() && !references?.length && !active && feedback;
  const stopping = active && !draft.trim();
  async function changeQueued(
    m: Message & { queuedId?: string },
    action: 'edit' | 'remove' | 'steer',
  ) {
    if (action === 'steer' && !m.queuedId) {
      await send(id, m, true);
      return;
    }
    await removeQueued(id, m);
    if (action === 'remove') {
      return;
    }
    const message: Message = m.queuedId ? { key: crypto.randomUUID(), text: m.text } : m;
    if (action === 'steer') {
      if (!(await send(id, message, true).catch(() => false))) {
        recoverFailed(id, message, false);
      }
    } else if (ref.current && stored(draftKey, '') === draft) {
      editMessage(message);
    } else {
      recoverFailed(id, message, false);
    }
  }
  function editMessage(m: Message) {
    // Never put an unsent draft in the delivery queue.
    if (draft.trim() || references?.length) {
      stash([{ mentions: mentions.current(), references, text: draft }, ...paused]);
    }
    mentions.replace(m.mentions);
    update(m.text);
    setReferences(m.references);
    focus();
  }
  async function moveDraft(prompt: HTMLElement) {
    if (!draft.trim() || sending.current) {
      return;
    }
    if (chat.attaching || references?.length) {
      throw Error('Remove attachments and references before moving this draft.');
    }
    sending.current = true;
    try {
      const note = await captureDraft(id, draft, p.capturePlacement);
      const unchanged = stored(draftKey, '') === draft;
      if (unchanged && prompt.isConnected) {
        prepareGlide(prompt, note, p.capturePlacement);
      }
      showCapture(id, note);
      if (unchanged) {
        if (ref.current) {
          restore();
        } else {
          update('');
        }
      }
    } finally {
      sending.current = false;
    }
  }
  async function submit(alternate = false, branch = false) {
    if (sending.current || pending || chat.attaching || offline) {
      return;
    }
    if (stopping) {
      return;
    }
    const selected = mentions.current();
    const text = offer
      ? offer.count
        ? 'Apply my mockup choices and address my comments.'
        : 'Address my mockup comments.'
      : promptText(draft).trim();
    if (!text) {
      return;
    }
    sending.current = true;
    try {
      if (branch && !(await flushNotes())) {
        throw Error('Resolve the note conflict before sending.');
      }
      const reviewContext =
        review?.kind === 'code' ? JSON.stringify(review.target) : review?.page.path;
      const msg: Message = {
        context: [
          feedback && 'My mockup feedback is saved at ' + feedback.path,
          reviewContext && 'Reviewing ' + reviewContext,
        ]
          .filter(Boolean)
          .join('\n'),
        key: crypto.randomUUID(),
        mentions: selected,
        model: chatSelection(models, chat, p),
        references: references ?? [],
        text,
      };
      if (branch) {
        const project = projectFor(chat);
        if (!project) {
          return;
        }
        const next = await create(project, chat);
        save('mentions:' + next, msg.mentions);
        savePromptDraft(next, text);
        updateThread(next, { override: chat.override, references });
        if (await send(next, msg)) {
          if (stored('draft:' + next, '') === text) {
            savePromptDraft(next, '');
          }
          if (feedback) {
            save(feedbackKey(id, feedback.path), feedback.version);
            clear();
          }
          updateThread(next, { references: undefined });
        }
        updateThread(id, { locked: false, sendError: undefined });
        if (stored(draftKey, '') === draft) {
          restore();
        }
        if (stored('active', '') === id) {
          select(next, chat);
        }
        return;
      }
      const queued = active && (!steer || (p.delivery === 'queue') !== alternate);
      const delivery = send(id, msg, active && !queued, queued);
      // Clear the editor in the same interaction as the optimistic bubble.
      // Never let a delayed acknowledgement clear the user's next draft.
      restore();
      follow();
      if (review || imageExpanded) {
        transition(() => {
          if (imageExpanded) {
            collapseImage();
          }
          if (review) {
            updateThread(id, { resume: review, review: undefined });
          }
        }, 'review');
      }
      requestAnimationFrame(focus);
      if (!(await delivery)) {
        if (recoverFailed(id, msg, !!ref.current && !stored(draftKey, ''))) {
          mentions.replace(msg.mentions);
          update(draft);
          setReferences(references);
        }
        return;
      }
      if (feedback) {
        save(feedbackKey(id, feedback.path), feedback.version);
        clear();
      }
    } finally {
      sending.current = false;
    }
  }
  function recover(m: Message, discard = false) {
    if (!discard) {
      editMessage(m);
    }
    updateThread(id, {
      recover: chat.recover.filter((v) => v.key !== m.key),
      sendError: undefined,
    });
  }
  const reviewLabel = feedback?.count === 0 ? 'Send feedback' : 'Apply choices';
  const label = stopping
    ? 'Stop'
    : offer
      ? reviewLabel
      : active
        ? !steer || p.delivery === 'queue'
          ? 'Queue message'
          : 'Steer now'
        : 'Send';
  return (
    <div className="dock">
      {children}
      {(chat.sendError || recovered.length > 0) && (
        <div className="sendIssue">
          {chat.sendError && (
            <div className="row" role="alert">
              <ProblemDetails
                problem={
                  chat.insight?.error && chat.insight.problem ? chat.insight.problem : undefined
                }
                text={chat.sendError}
                threadId={id}
              />
              {chat.insight?.problem === 'busy' && !draft && !pending && !active && (
                <Button
                  onClick={() => {
                    const last = chat.items.findLast((i) => i.type === 'user');
                    if (last) {
                      update(last.text);
                    }
                    focus();
                  }}
                  size="small"
                >
                  Restore prompt
                </Button>
              )}
              <i />
              {chat.locked && !!(draft.trim() || offer) && (
                <Button
                  action={() => submit(false, true).catch(reportError)}
                  disabled={pending || offline}
                >
                  Branch and send
                </Button>
              )}
              <Icon
                icon={<XIcon />}
                label="Dismiss send error"
                onClick={() => updateThread(id, { locked: false, sendError: undefined })}
              />
            </div>
          )}
          {recovered.map((m) => (
            <div className="row" key={m.key}>
              <span title={m.text}>{m.text}</span>
              <i />
              <Button onClick={() => recover(m)}>Restore message</Button>
              <Icon icon={<XIcon />} label="Discard recovery" onClick={() => recover(m, true)} />
            </div>
          ))}
        </div>
      )}
      {!!queuedMessages.length && (
        <>
          <div aria-label="Queued messages" className="queueItems" role="list">
            {queuedMessages.map((m) => (
              <div className="queuedCard" key={m.key} role="listitem">
                <div className="row">
                  <ClockIcon />
                  <Markdown
                    allowedElements={['strong', 'code', 'em', 'del']}
                    className="messagePreview"
                    controls={false}
                    math={false}
                    mode="static"
                    unwrapDisallowed
                  >
                    {m.text}
                  </Markdown>
                  {m.editable !== false && (
                    <>
                      <Icon
                        icon={<PencilSimpleIcon />}
                        label="Edit queued message"
                        onClick={() => attempt(changeQueued(m, 'edit'))}
                      />
                      {active && steer && (
                        <Icon
                          icon={<ArrowUpIcon />}
                          label="Steer now"
                          onClick={() => attempt(changeQueued(m, 'steer'))}
                        />
                      )}
                      <Icon
                        icon={<XIcon />}
                        label="Remove queued message"
                        onClick={() => attempt(changeQueued(m, 'remove'))}
                      />
                    </>
                  )}
                </div>
              </div>
            ))}
            {!active &&
              !pending &&
              !chat.loading &&
              !chat.recover.length &&
              (!!sharedQueue.length || (!!queue.length && chat.paused)) && (
                <Button action={() => resumeQueue(id)} variant="quiet">
                  Resume queue
                </Button>
              )}
          </div>
        </>
      )}
      {machine && offline && (
        <div className="sendIssue">
          <div className="row">
            <span>
              {machine.name} is {machine.paused ? 'paused' : 'offline'}. Your draft stays here.
            </span>
            {!machine.paused && (
              <Button
                action={async () => {
                  try {
                    await window.gleam.machines({ id: machine.id, type: 'wake' });
                  } catch (error) {
                    reportError(error);
                  }
                }}
              >
                Reconnect
              </Button>
            )}
          </div>
        </div>
      )}
      <div
        className="compose"
        data-dragging={dragging}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
            setDragging(false);
          }
        }}
        onDragOverCapture={(e) => {
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            e.stopPropagation();
            e.dataTransfer.dropEffect = 'copy';
            setDragging(true);
          }
        }}
        onDropCapture={(e) => {
          setDragging(false);
          if (e.dataTransfer.types.includes('Files')) {
            e.preventDefault();
            e.stopPropagation();
            attempt(attachFiles(id, Array.from(e.dataTransfer.files)));
          }
        }}
        onPasteCapture={(e) => {
          const files = Array.from(e.clipboardData.files);
          if (files.length) {
            e.preventDefault();
            e.stopPropagation();
            attempt(attachFiles(id, files));
          }
        }}
      >
        {!!references?.length && (
          <div className="promptAttachments">
            {references.map(
              (r) =>
                r.image && (
                  <Attachment
                    key={r.id}
                    label={r.label}
                    path={r.image}
                    remove={() => {
                      setReferences(references.filter((other) => other.id !== r.id));
                      focus();
                    }}
                  />
                ),
            )}
            {!!tags?.length && (
              <TagInput
                className="promptReferences"
                dataSource={referenceSource}
                label="References"
                onChange={(next) => {
                  setReferences(references.filter((r) => r.image || next.includes(r)));
                  focus();
                }}
                stringify={(reference) => reference.label}
                toValue={(reference) => reference.id}
                value={tags}
              />
            )}
          </div>
        )}
        <div
          className="promptText"
          onInputCapture={readPrompt}
          onKeyDownCapture={(e) => {
            if (matches(e, p.shortcuts, 'capture') && !e.nativeEvent.isComposing) {
              e.preventDefault();
              e.stopPropagation();
              const prompt = e.currentTarget.querySelector<HTMLElement>('[contenteditable=true]');
              if (!e.repeat && prompt) {
                attempt(moveDraft(prompt));
              }
            }
          }}
          onPointerDownCapture={(event) => {
            if (event.button === 0) {
              readPrompt();
            }
          }}
          ref={folders.host}
        >
          <PromptEditor
            emoji={p.emoji ? undefined : false}
            onChange={update}
            onFocus={(event) => {
              // Restoring window focus alone should preserve a manual unread mark.
              if (event.relatedTarget && event.target.isContentEditable) {
                readPrompt();
              }
            }}
            onKeyDown={(e) => {
              if (
                (e.key === '>' || e.key === ' ' || (e.key === 'Enter' && e.shiftKey)) &&
                !e.nativeEvent.isComposing &&
                !e.metaKey &&
                !e.ctrlKey &&
                handleQuoteKey(e.target, e.key)
              ) {
                e.preventDefault();
                return;
              }
              if (mentions.handleKey(e) || folders.handle(e)) {
                return;
              }
              if (
                e.key === 'ArrowUp' &&
                !draft &&
                !references?.length &&
                !chat.attaching &&
                !e.repeat &&
                !e.nativeEvent.isComposing &&
                !e.metaKey &&
                !e.ctrlKey &&
                !e.altKey &&
                !e.shiftKey &&
                !(e.target as Element).hasAttribute('aria-activedescendant')
              ) {
                const latest = queuedMessages.findLast((message) => message.editable !== false);
                if (latest) {
                  e.preventDefault();
                  e.stopPropagation();
                  attempt(changeQueued(latest, 'edit'));
                  return;
                }
              }
              if (
                e.key === 'Enter' &&
                !e.shiftKey &&
                !e.nativeEvent.isComposing &&
                !(e.target as Element).hasAttribute('aria-activedescendant')
              ) {
                e.preventDefault();
                e.stopPropagation();
                if (!e.repeat) {
                  attempt(submit(e.metaKey || e.ctrlKey));
                }
              }
            }}
            ref={attach}
            value={draft}
          />
          {folders.completion}
          {mentions.popup}
        </div>
        <div className="row composeTools">
          <ThreadModel chat={chat} />
          <i />
          {!!paused.length && (
            <Button
              onClick={restore}
              title="Discard this edit and return to your previous draft"
              variant="quiet"
            >
              Restore draft
            </Button>
          )}
          <div className="sendSlot">
            <Button
              aria-label={label}
              className="send"
              data-expanded={!!offer}
              disabled={pending || !!chat.attaching || (!offer && (offline || !textAvailable()))}
              onClick={() =>
                attempt(
                  stopping ? rpc('interrupt', { threadId: id, turnId: chat.turnId }) : submit(),
                )
              }
              title={
                active && !stopping && steer
                  ? label + ' · ⌘Enter to ' + (p.delivery === 'queue' ? 'steer' : 'queue')
                  : label
              }
            >
              {stopping ? (
                <StopIcon aria-hidden="true" weight="fill" />
              ) : (
                <svg aria-hidden="true" viewBox="0 0 20 20">
                  <path
                    d="M4 10 L10 4 L16 10 M10 4 L10 16"
                    fill="none"
                    stroke="currentColor"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth="2.35"
                  />
                </svg>
              )}
              <span aria-hidden="true">{reviewLabel}</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
  function textAvailable() {
    return !!draft.trim() || active;
  }
}
