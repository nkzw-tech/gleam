import { Button, Disclosure } from '@nkzw/design';
import { Markdown } from '@nkzw/design/markdown';
import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { CloudSunIcon } from '@phosphor-icons/react/CloudSun';
import { DesktopIcon } from '@phosphor-icons/react/Desktop';
import { DeviceMobileIcon } from '@phosphor-icons/react/DeviceMobile';
import { useEffect, useState, type ReactNode } from 'react';
import type { CloudAction, Gleam } from '../electron/bridge.ts';
import { reportError } from './state.ts';
import { Icon } from './UI.tsx';

const deployment = `
Connect a dedicated Void project and choose a unique Worker name in \`void.config.ts\`.

~~~sh
vp exec void connect --platform cloudflare
~~~

Set these Worker secrets before deploying. Keep a private copy outside the repository.

- Generate \`GLEAM_RUNNER_TOKEN\` and \`GLEAM_PHONE_TOKEN\` separately with \`openssl rand -hex 32\`.
- Generate \`GLEAM_PHONE_KEY\` with \`openssl rand -base64 32\`.
- For Claude Code, set \`GLEAM_ANTHROPIC_API_KEY\`. To start new iPhone chats with Claude, set \`GLEAM_PHONE_AGENT\` to \`claude\`.

~~~sh
node prepare.mjs
vp exec void deploy --platform cloudflare
~~~

Save the HTTPS origin and desktop token in \`~/.config/gleam/runner.json\` with permissions \`600\`.

~~~json
{
  "origin": "https://your-runner.example",
  "token": "your-runner-token"
}
~~~

For Codex, sign in after deployment.

~~~sh
profile=~/.config/gleam/runner.json
GLEAM_RUNNER_PROFILE="$profile" node login.mjs
~~~
`;

export function CloudflareSetup({ actions, back }: { actions: ReactNode; back: () => void }) {
  return (
    <>
      <div className="row cloudSetupHeader">
        <Icon icon={<ArrowLeftIcon />} label="Back to Connections" onClick={back} />
        <h2 className="nkzw-heading">Set up on Cloudflare</h2>
        <i />
        {actions}
      </div>
      <div className="settingsScroll">
        <div className="connectionGroup">
          <p>
            Start Docker, enable Cloudflare Containers and open <code>mobile/runner</code> in the
            Gleam repository.
          </p>
          <h3>Choose your agents</h3>
          <p>
            Codex uses device sign-in. Claude Code requires a separately billed Anthropic API key.
            You can run both in the same checkout.
          </p>
          <h3>Deploy a private runner</h3>
          <p>Use one trusted project per runner. Cloudflare bills for idle time.</p>
        </div>
        <Disclosure title="Deployment commands and secrets">
          <Markdown>{deployment}</Markdown>
        </Disclosure>
        <div className="connectionGroup">
          <h3>Connect Gleam</h3>
          <p>
            Return to Connections, choose <strong>Connect existing agent</strong> and select your
            JSON profile. Verify the hostname, then click <strong>Open cloud window</strong>.
          </p>
        </div>
      </div>
    </>
  );
}

export function Connections({ children, onSetup }: { children: ReactNode; onSetup: () => void }) {
  const [agents, set] = useState<Awaited<ReturnType<Gleam['cloudAgents']>>>();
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
              Run Codex, Claude Code or both on Cloudflare with a separate checkout and chat
              history. Cloudflare bills for usage, including idle time.
            </p>
          </>
        )}
        <div className="cloudActions">
          <Button onClick={onSetup}>Cloudflare setup guide</Button>
          <Button disabled={busy} onClick={() => run({ type: 'add' })}>
            Connect existing agent
          </Button>
        </div>
      </div>
    </>
  );
}
