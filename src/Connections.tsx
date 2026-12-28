import { Button } from '@nkzw/design';
import { Markdown } from '@nkzw/design/markdown';
import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { CloudSunIcon } from '@phosphor-icons/react/CloudSun';
import { DesktopIcon } from '@phosphor-icons/react/Desktop';
import { DeviceMobileIcon } from '@phosphor-icons/react/DeviceMobile';
import { useEffect, useState, type ReactNode } from 'react';
import type { CloudAction, Gleam } from '../electron/bridge.ts';
import guide from '../mobile/runner/README.md?raw';
import { reportError } from './state.ts';

export function Connections({ children }: { children: ReactNode }) {
  const [agents, set] = useState<Awaited<ReturnType<Gleam['cloudAgents']>>>();
  const [setup, show] = useState(false);
  const [busy, wait] = useState(false);
  useEffect(() => {
    void window.gleam.cloudAgents({ type: 'list' }).then(set, reportError);
  }, []);
  async function run(action: CloudAction) {
    wait(true);
    try {
      set(await window.gleam.cloudAgents(action));
    } catch (error) {
      reportError(error);
    } finally {
      wait(false);
    }
  }
  if (!agents) {
    return <p>Loading connections…</p>;
  }
  if (agents.current) {
    return (
      <>
        <h3>Cloud agent</h3>
        <strong>{agents.current}</strong>
        <p>Manage your devices and cloud agents in your local Gleam window.</p>
      </>
    );
  }
  if (setup) {
    return (
      <>
        <div>
          <Button appearance="flat" onClick={() => show(false)}>
            <ArrowLeftIcon /> Connections
          </Button>
        </div>
        <h3>Set up on Cloudflare</h3>
        <p>
          Use the terminal in <code>mobile/runner</code> in the Gleam repository. You’ll need
          Docker, the project dependencies and a Cloudflare account with Containers enabled.
        </p>
        <Markdown headingOffset={1}>
          {guide.slice(guide.indexOf('Use a separate Void project'))}
        </Markdown>
      </>
    );
  }
  return (
    <>
      <div className="connectionGroup">
        <h3>Your devices</h3>
        {children}
      </div>
      <div className="connectionGroup">
        <div className="cloudTitle">
          <h3>Cloud agents</h3>
          <span>Experimental</span>
        </div>
        {agents.hosts.length ? (
          <>
            {agents.hosts.map((host) => (
              <div className="settingLine cloudHost" key={host}>
                <strong>{host}</strong>
                <div className="cloudActions">
                  <Button disabled={busy} onClick={() => run({ host, type: 'open' })}>
                    Open cloud window <ArrowSquareOutIcon />
                  </Button>
                  <Button
                    appearance="flat"
                    disabled={busy}
                    onClick={() => run({ host, type: 'forget' })}
                  >
                    Forget
                  </Button>
                </div>
              </div>
            ))}
            <p>Forgetting a profile leaves open windows and the Cloudflare deployment running.</p>
          </>
        ) : (
          <>
            <div aria-hidden="true" className="cloudArt">
              <span>
                <DesktopIcon />
              </span>
              <i />
              <span>
                <CloudSunIcon weight="duotone" />
              </span>
              <i />
              <span>
                <DeviceMobileIcon />
              </span>
            </div>
            <strong>Keep working while your Mac sleeps</strong>
            <p>
              Run Codex in your own Cloudflare container with a separate checkout, sign-in and chat
              history. Cloudflare bills for usage, including idle time.
            </p>
          </>
        )}
        <div className="cloudActions">
          <Button onClick={() => show(true)}>Cloudflare setup guide</Button>
          <Button disabled={busy} onClick={() => run({ type: 'add' })}>
            Connect existing agent
          </Button>
        </div>
      </div>
    </>
  );
}
