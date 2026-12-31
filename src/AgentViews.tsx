import { ActivityList, Button, Popover, TextField, TextShimmer } from '@nkzw/design';
import { AnimatedNumber } from '@nkzw/design/animated-number';
import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft';
import { AtIcon } from '@phosphor-icons/react/At';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { CaretRightIcon } from '@phosphor-icons/react/CaretRight';
import { CheckCircleIcon } from '@phosphor-icons/react/CheckCircle';
import { CircleNotchIcon } from '@phosphor-icons/react/CircleNotch';
import { StopIcon } from '@phosphor-icons/react/Stop';
import { UsersThreeIcon } from '@phosphor-icons/react/UsersThree';
import { WarningCircleIcon } from '@phosphor-icons/react/WarningCircle';
import { XIcon } from '@phosphor-icons/react/X';
import { useEffect, useState } from 'react';
import type { Agent, Item, Thread } from '../agent/protocol.ts';
import { pendingBrowserTitle } from '../codex/browser.ts';
import { Command } from './Activity.tsx';
import { ChatMarkdown } from './ChatMarkdown.tsx';
import { isClaude } from './models.ts';
import { running } from './state.ts';
import './agents.css';

const codex = window.gleam.codex;
const failure = (e: unknown) =>
  e instanceof Error
    ? e.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
    : String(e);
const failed = (a: Agent) => ['failed', 'errored', 'notFound'].includes(a.status);
const status = (a: Agent) =>
  running(a)
    ? 'Working'
    : failed(a)
      ? 'Failed'
      : a.status === 'interrupted' || a.status === 'shutdown'
        ? 'Stopped'
        : 'Completed';
const unique = (values: Array<Agent>) => Array.from(new Map(values.map((a) => [a.id, a])).values());
type Ask = (agent: Agent) => void;

function AgentRow({ agent, open }: { agent: Agent; open: () => void }) {
  const Icon = running(agent)
    ? CircleNotchIcon
    : failed(agent)
      ? WarningCircleIcon
      : status(agent) === 'Stopped'
        ? StopIcon
        : CheckCircleIcon;
  return (
    <Button className="agentRow" onClick={open} variant="quiet">
      <span className="agentSymbol" data-state={status(agent)}>
        <Icon size={18} weight="duotone" />
      </span>
      <span className="agentSummary">
        <strong>{agent.name}</strong>
        <TextShimmer loading={running(agent)}>{agent.message || status(agent)}</TextShimmer>
      </span>
      <CaretRightIcon size={14} />
    </Button>
  );
}

function AgentDetail({
  agent,
  back,
  close,
  onAsk,
  open,
  parent,
}: {
  agent: Agent;
  back: () => void;
  close: () => void;
  onAsk: Ask;
  open: Ask;
  parent?: Agent;
}) {
  const [thread, setThread] = useState<Thread>();
  const [error, setError] = useState('');
  const [steer, setSteer] = useState(false);
  const [prompt, setPrompt] = useState('');
  const [reload, setReload] = useState(0);
  const threadId = agent.id;
  useEffect(() => {
    let closed = false;
    const pending: Array<Item> = [];
    const receive = (update: Item) => {
      setThread((t) => {
        if (!t) {
          return t;
        }
        const index = t.items.findIndex((i) => i.id === update.id);
        return { ...t, items: index < 0 ? [...t.items, update] : t.items.with(index, update) };
      });
    };
    let loaded = false;
    const unsubscribe = window.gleam.listen((e) => {
      if (!('threadId' in e) || e.threadId !== threadId) {
        return;
      }
      if (e.type === 'item') {
        if (!loaded) {
          pending.push(e.item);
        } else {
          receive(e.item);
        }
      } else if (e.type === 'started' || e.type === 'completed') {
        setThread(
          (t) =>
            t && {
              ...t,
              active: e.type === 'started',
              turnId: e.type === 'started' ? e.turnId : undefined,
            },
        );
      } else if (e.type === 'delta') {
        setThread(
          (t) =>
            t && {
              ...t,
              items: t.items.map((i) => (i.id === e.id ? { ...i, text: i.text + e.text } : i)),
            },
        );
      }
    });
    void codex('read', { threadId }).then(
      (t) => {
        if (closed) {
          return;
        }
        setThread(t);
        setError('');
        loaded = true;
        for (const item of pending) {
          receive(item);
        }
      },
      (error_) => {
        if (!closed) {
          setError(failure(error_));
        }
      },
    );
    return () => {
      closed = true;
      unsubscribe();
    };
  }, [threadId, reload]);
  async function older() {
    if (!thread?.cursor) {
      return;
    }
    try {
      const result = await codex('history', { cursor: thread.cursor, threadId });
      setThread((t) => t && { ...t, cursor: result.cursor, items: [...result.items, ...t.items] });
    } catch (error_) {
      setError(failure(error_));
    }
  }
  async function submit() {
    if (!thread?.turnId || !prompt.trim()) {
      return;
    }
    try {
      await codex('steer', { text: prompt.trim(), threadId, turnId: thread.turnId });
      setPrompt('');
      setSteer(false);
    } catch (error_) {
      setError(failure(error_));
    }
  }
  const items = thread?.items ?? [];
  const children = unique(items.flatMap((i) => i.agents ?? [])).filter((a) => a.id !== threadId);
  const logs = items
    .filter((i) => i.type === 'activity')
    .map((i) => ({
      detail: i.command ? <Command text={i.command} /> : i.paths?.join(', '),
      id: i.id,
      loading: thread?.active && i.status === 'inProgress',
      title: i.text,
    }));
  const response =
    items.findLast((i) => i.type === 'assistant' && !(thread?.active && pendingBrowserTitle(i)))
      ?.text || agent.message;
  const task = items.find((i) => i.type === 'user')?.text;
  return (
    <section aria-label={agent.name} className="agentDetail">
      <div className="agentDetailTitle">
        <Button
          aria-label={'Back to ' + (parent?.name ?? 'subagents')}
          icon={<ArrowLeftIcon />}
          iconOnly
          onClick={back}
          variant="quiet"
        />
        <strong>{thread?.agentName || agent.name}</strong>
        <Button
          aria-label="Close agent details"
          icon={<XIcon />}
          iconOnly
          onClick={close}
          variant="quiet"
        />
      </div>
      <div className="agentLog">
        {thread?.cursor && (
          <Button action={older} size="small">
            Earlier activity
          </Button>
        )}
        {task && <p>{task}</p>}
        {logs.length > 0 && <ActivityList items={logs} label={agent.name + ' activity'} />}
        {children.map((a) => (
          <AgentRow agent={a} key={a.id} open={() => open(a)} />
        ))}
        {response && <ChatMarkdown headingOffset={3}>{response}</ChatMarkdown>}
        {!thread && !error && <TextShimmer>Loading activity</TextShimmer>}
        {thread && !task && !logs.length && !response && !children.length && (
          <TextShimmer loading={thread.active}>
            {thread.active ? 'Working' : 'No recorded activity'}
          </TextShimmer>
        )}
        {error && (
          <div role="alert">
            {error}{' '}
            <Button onClick={() => setReload((n) => n + 1)} size="small">
              Refresh
            </Button>
          </div>
        )}
      </div>
      <div className="agentControls">
        <Button
          aria-label="Ask about this"
          icon={<AtIcon />}
          onClick={() => onAsk({ ...agent, message: response })}
          title="Ask about this"
          variant="quiet"
        >
          <span className="agentAskLabel">Ask about this</span>
        </Button>
        {!isClaude(threadId) && thread?.active && thread.turnId && (
          <>
            <Button aria-expanded={steer} onClick={() => setSteer(!steer)}>
              Steer
            </Button>
            <Button
              action={async () => {
                try {
                  await codex('interrupt', { threadId, turnId: thread.turnId });
                } catch (error_) {
                  setError(failure(error_));
                }
              }}
              icon={<StopIcon />}
            >
              Stop
            </Button>
          </>
        )}
      </div>
      {steer && thread?.active && (
        <form action={submit} className="agentSteer">
          <TextField
            aria-label={'Steer ' + agent.name}
            onChange={(e) => setPrompt(e.target.value)}
            placeholder={'Steer ' + agent.name}
            value={prompt}
          />
          <Button disabled={!prompt.trim()} type="submit">
            Send
          </Button>
        </form>
      )}
    </section>
  );
}

export function Agents({ agents, onAsk }: { agents: Array<Agent>; onAsk: Ask }) {
  const [trail, setTrail] = useState<Array<Agent>>([]);
  const [open, setOpen] = useState(false);
  const active = agents.filter(running);
  const current = trail.at(-1);
  const description = active.length + ' of ' + agents.length + ' working';
  function toggle(next: boolean) {
    setOpen(next);
    if (!next) {
      setTrail([]);
    }
  }
  return (
    <Popover
      align="end"
      className="agentGroup"
      label="Subagents"
      onOpenChange={toggle}
      open={open}
      trigger={
        <button
          aria-description={description}
          aria-label="Subagents"
          className="flat agentTrigger"
          title={description}
          type="button"
        >
          <UsersThreeIcon size={16} />
          <AnimatedNumber reserve={1} value={active.length} variant="slide" />
          /
          <AnimatedNumber reserve={1} value={agents.length} variant="slide" />
          {active.length ? (
            <CircleNotchIcon className="threadSpinner" size={12} weight="bold" />
          ) : (
            <CaretDownIcon size={12} />
          )}
        </button>
      }
    >
      {current ? (
        <AgentDetail
          agent={agents.find((a) => a.id === current.id) ?? current}
          back={() => setTrail(trail.slice(0, -1))}
          close={() => toggle(false)}
          key={current.id}
          onAsk={(agent) => {
            toggle(false);
            onAsk(agent);
          }}
          open={(a) => setTrail([...trail, a])}
          parent={trail.at(-2)}
        />
      ) : (
        <div className="agentList">
          {[...active, ...agents.filter((a) => !running(a))].map((agent) => (
            <AgentRow agent={agent} key={agent.id} open={() => setTrail([agent])} />
          ))}
        </div>
      )}
    </Popover>
  );
}
