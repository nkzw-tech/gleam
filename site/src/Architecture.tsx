import { Button, SegmentedControl } from '@nkzw/design';
import { ArrowRightIcon } from '@phosphor-icons/react/ArrowRight';
import { ArrowUpRightIcon } from '@phosphor-icons/react/ArrowUpRight';
import { BackpackIcon } from '@phosphor-icons/react/Backpack';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { CloudIcon } from '@phosphor-icons/react/Cloud';
import { LockKeyIcon } from '@phosphor-icons/react/LockKey';
import { type ReactNode, useState } from 'react';
import { clientSchema, createClient, dataView } from 'react-fate';
import { withGleam } from '../../mobile/fate.mjs';
import { useMotion } from './useMotion.js';
import './architecture.css';

type Item = { id: string; packed: boolean };
type BridgeTarget = {
  gleamFate?: { read: () => string; write: (expected: string, change: string) => Promise<void> };
};
const item = dataView<Item>('Item')({ id: true, packed: true });
function packingList() {
  // Give the demo its own bridge, separate from any surrounding Gleam web view.
  const target: BridgeTarget = {};
  withGleam(createClient(), target).registerClientSchema(
    clientSchema({
      roots: { gloves: { id: 'gloves', type: 'Item' } },
      types: { Item: { defaults: (id) => ({ id, packed: false }), view: item } },
    }),
    () => ({}),
  );
  if (!target.gleamFate) {
    throw Error('Missing fate bridge');
  }
  return target.gleamFate;
}

const topics = [
  { label: 'Install', value: 'install' },
  { label: 'Edit data', value: 'edit' },
  { label: 'Privacy', value: 'privacy' },
];
// Stack the alternatives in one grid cell so wrapping determines the height at every width.
function Layers({ active, items }: { active: string; items: Record<string, ReactNode> }) {
  return (
    <div className="gaLayers">
      {Object.entries(items).map(([key, content]) => (
        <div inert={key !== active} key={key}>
          {content}
        </div>
      ))}
    </div>
  );
}
function Connection({ active, reverse }: { active: boolean; reverse: boolean }) {
  return (
    <div
      aria-hidden
      className="gaLink"
      data-active={active}
      data-reverse={reverse}
      key={String(reverse)}
    >
      <ArrowRightIcon weight="bold" />
    </div>
  );
}
export function Architecture() {
  const [topic, choose] = useState('edit');
  const [bridge] = useState(packingList);
  const [packed, setPacked] = useState(false);
  const [stage, setStage] = useState('idle');
  const motion = useMotion();
  const editing = topic === 'edit';
  const privacy = topic === 'privacy';
  const busy = stage === 'read' || stage === 'write';
  const wait = () =>
    motion ? new Promise((resolve) => setTimeout(resolve, 850)) : Promise.resolve();
  async function send() {
    if (busy) {
      return;
    }
    const snapshot = bridge.read();
    setStage('read');
    try {
      await wait();
      setStage('write');
      await wait();
      await bridge.write(
        snapshot,
        JSON.stringify({ id: 'gloves', type: 'Item', values: { packed: !packed } }),
      );
      setPacked(JSON.parse(bridge.read()).records[0].data.packed);
      setStage('done');
    } catch {
      setStage('failed');
    }
  }
  return (
    <section aria-label="How Gleam works" className="ga">
      <div className="gaHeader">
        <h2>How Gleam works</h2>
        <SegmentedControl label="Architecture" onChange={choose} options={topics} value={topic} />
      </div>
      <div className="gaMap" data-mode={topic}>
        <div className="gaNode">
          <div className="gaArt">
            <div className="gaMac">
              <div>
                <img alt="" src="/gleam.svg" width="24" /> Codex
              </div>
              {editing ? (
                <code>
                  Item <span>· gloves</span>
                  <br />
                  packed: <b>{stage === 'write' ? String(!packed) : String(packed)}</b>
                </code>
              ) : privacy ? (
                <>
                  <LockKeyIcon size={28} weight="duotone" />
                  Paired relay
                </>
              ) : (
                <>
                  <BackpackIcon size={30} weight="duotone" />
                  Packing list
                </>
              )}
            </div>
          </div>
          <h3>Your Mac</h3>
          <Layers
            active={topic}
            items={{
              edit: <p>Codex reads the fields your app exposes and prepares an edit.</p>,
              install: <p>Codex builds your app and publishes a version to your host.</p>,
              privacy: <p>The relay connects your paired phone to the right conversation.</p>,
            }}
          />
        </div>
        <Connection active={editing && busy} reverse={editing && stage === 'read'} />
        <div className="gaNode">
          <div className="gaArt">
            <div className="gaCloud">
              <CloudIcon size={132} weight="fill" />
              {privacy || editing ? (
                <LockKeyIcon size={38} weight="duotone" />
              ) : (
                <BackpackIcon size={40} weight="duotone" />
              )}
            </div>
          </div>
          <h3>Your host</h3>
          <Layers
            active={topic}
            items={{
              edit: <p>The host passes encrypted messages between the relay and your phone.</p>,
              install: (
                <p>Run your catalog on Void with Cloudflare or host it yourself on Mac or Linux.</p>
              ),
              privacy: (
                <p>The host can read apps, reviews and routing metadata. Chats stay encrypted.</p>
              ),
            }}
          />
        </div>
        <Connection active={editing && busy} reverse={editing && stage === 'read'} />
        <div className="gaNode">
          <div className="gaArt">
            <div className="gaDevice">
              <BackpackIcon size={30} weight="duotone" />
              <strong>Packing list</strong>
              {editing ? (
                <span data-packed={packed}>
                  <i>{packed && <CheckIcon weight="bold" />}</i> Gloves
                </span>
              ) : privacy ? (
                <LockKeyIcon size={22} />
              ) : (
                <span>Installed</span>
              )}
            </div>
          </div>
          <h3>Your iPhone</h3>
          <Layers
            active={topic}
            items={{
              edit: <p>Gleam checks the version and applies the edit to the local fate store.</p>,
              install: <p>Gleam downloads the app so you can open it offline.</p>,
              privacy: (
                <p>
                  Only expose records you want your agent to read. Keep secrets in a separate store.
                </p>
              ),
            }}
          />
        </div>
      </div>
      <Layers
        active={topic}
        items={{
          edit: (
            <div className="gaAction">
              <Button aria-disabled={busy} onClick={send}>
                {packed ? 'Unpack my gloves' : 'Mark my gloves as packed'}
              </Button>
              <div role="status">
                <Layers
                  active={stage}
                  items={{
                    done: 'The packing list is up to date.',
                    failed: 'The edit didn’t apply. Try again.',
                    idle: 'Live edits require an open app chat and a connected relay.',
                    read: 'Reading the current list…',
                    write: 'Sending the edit…',
                  }}
                />
              </div>
              <p className="gaDetail">
                The app’s typed fate schema tells Gleam which local fields it can edit. If the list
                changes before the edit arrives, the agent has to read it again.
              </p>
            </div>
          ),
          install: (
            <div className="gaAction">
              <h3>Update the app from your phone</h3>
              <p className="gaDetail">
                Ask Codex for a change in the app’s chat. It updates the source on your Mac and can
                publish a new version under the same app ID.
              </p>
            </div>
          ),
          privacy: (
            <div className="gaAction">
              <h3>You control when edits happen</h3>
              <p className="gaDetail">
                Live edits require an open app chat and a connected relay. Gleam never queues a
                write for later.
              </p>
            </div>
          ),
        }}
      />
      <div className="gaLinks">
        <a href="#runner">
          Compare <strong>agent hosts</strong> →
        </a>
        <a href="https://void.cloud">
          Hosting with <strong>Void</strong> <ArrowUpRightIcon weight="bold" />
        </a>
        <a href="https://fate.technology">
          Client state with <strong>fate</strong> <ArrowUpRightIcon weight="bold" />
        </a>
      </div>
    </section>
  );
}
