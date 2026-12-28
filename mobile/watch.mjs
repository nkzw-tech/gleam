// This process runs on the mini over SSH. No new port and no MacBook key on the mini.
import { createInterface } from 'node:readline';
import { chatChannel } from './chat-channel.mjs';
import { Registry } from './registry.mjs';
const registry = new Registry().forAgent(process.env.GLEAM_AGENT ?? 'primary');
const bridge = chatChannel(
  (message) => process.stdout.write(JSON.stringify(message) + '\n'),
  registry.agent,
);
let pending = '';
const version = registry.db.prepare('PRAGMA data_version');
/** @type {unknown} */
let previous;
function check() {
  const current = version.get().data_version;
  if (current === previous) {
    return;
  }
  previous = current;
  const next = JSON.stringify(registry.pending());
  if (pending !== next) {
    pending = next;
    process.stdout.write(next + '\n');
  }
}
check();
const timer = setInterval(check, 1500);
const input = createInterface({ input: process.stdin });
input.on('line', (line) => {
  const data = JSON.parse(line);
  if (data.chat) {
    bridge.reply(data);
    return;
  }
  const { directory, receipt, state } = data;
  if (directory) {
    registry.directory(directory);
    return;
  }
  registry.acknowledge(receipt, state);
  previous = undefined;
  check();
});
input.on('close', () => {
  clearInterval(timer);
  bridge.close();
  registry.close();
});
