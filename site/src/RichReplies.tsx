import { SegmentedControl } from '@nkzw/design';
import { Path } from '@nkzw/design/path';
import { BrowserIcon } from '@phosphor-icons/react/Browser';
import { FolderOpenIcon } from '@phosphor-icons/react/FolderOpen';
import { useState } from 'react';
import { ChatImages } from '../../src/ChatImages.js';
import { ServiceControl } from '../../src/ServiceControl.js';
import './replies.css';

const screenshots = new Map([
  ['/before.webp', 'Before'],
  ['/after.webp', 'After'],
]);
const paths = [...screenshots.keys()];
const sources = new Map(paths.map((path) => [path, path]));
export function Compare() {
  return (
    <>
      <p>Move across the mountain to compare the same spot in both designs.</p>
      <ChatImages
        cwd=""
        expanded={false}
        gallery={{ compare: true, index: 0, labels: screenshots, paths, video: false }}
        openFile={(path) => window.open(path, '_blank', 'noopener')}
        sources={sources}
      />
    </>
  );
}
const forecastUrl = new URL('http://localhost:4617/');
export function Preview({ children }: { children: React.ReactNode }) {
  const [version, restart] = useState(0);
  const [live, run] = useState(false);
  const [open, show] = useState(false);
  const [info, details] = useState(false);
  return (
    <>
      <p>Restart a preview without asking your agent.</p>
      <div className="previewLink">
        <button
          className="textbtn"
          onClick={() => {
            run(true);
            show(!open);
          }}
          type="button"
        >
          <BrowserIcon weight="fill" /> Snow forecast
        </button>
        <ServiceControl
          address={forecastUrl}
          command="vp dev --port 4617"
          folder={
            <>
              <FolderOpenIcon size={16} />
              <Path inline path="~/Projects/Snowboard Trip" />
            </>
          }
          icon="/mountain.png"
          live={live}
          onOpen={() => {
            show(true);
            details(false);
          }}
          onOpenChange={details}
          onRestart={async () => {
            restart((v) => v + 1);
            show(true);
          }}
          onStart={async () => {
            run(true);
            show(true);
          }}
          onStop={async () => {
            run(false);
            show(false);
            details(false);
          }}
          open={info}
          owned={live}
        />
      </div>
      {open && (
        <div className="runningPreview" key={version}>
          {children}
        </div>
      )}
      <p className="demoHint">
        This example runs in the page. In Gleam, Start runs the project command you’ve saved.
      </p>
    </>
  );
}
export function Hosting() {
  const [host, set] = useState('Cloudflare');
  const cloud = host === 'Cloudflare';
  return (
    <>
      <h2>Where your agent runs</h2>
      <SegmentedControl
        label="Agent host"
        onChange={set}
        options={['Mac', 'Cloudflare'].map((value) => ({ label: value, value }))}
        value={host}
      />
      <div className="hostDiagram">
        <strong>Mac · iPhone</strong>
        <span>↕</span>
        <section key={host}>
          <strong>{cloud ? 'Void on Cloudflare' : 'Mac relay'}</strong>
          <p>{cloud ? 'Codex · Container checkout' : 'Codex or Claude Code · Local checkout'}</p>
        </section>
      </div>
      {cloud ? (
        <>
          <p>
            With the experimental hosted runner, Codex can keep working when you close your Mac.
            Each project has a separate checkout, sign-in and chat history.
          </p>
          <p>
            Push work you need to keep. A stopped container can interrupt a turn, and its snapshot
            can expire.
          </p>
          <a
            className="nkzw-button"
            href="https://github.com/nkzw-tech/gleam/tree/main/mobile/runner"
          >
            Hosted runner setup ↗
          </a>
        </>
      ) : (
        <p>
          Keep your Mac awake with the relay running. On iPhone, you can start a Codex chat or
          continue a Claude Code chat you started in Gleam on your Mac.
        </p>
      )}
    </>
  );
}
