import { parentPort, workerData } from 'node:worker_threads';
import type { Thread } from '../agent/protocol.ts';
import { indexVisuals, SearchIndex, type Message, type SearchRequest } from './searchIndex.ts';

export type Task =
  | { archived: boolean; kind: 'list'; threads: Array<Thread> }
  | { keep: Array<string>; kind: 'purge' }
  | { id: string; kind: 'delete' }
  | { id: string; items: Array<Message>; kind: 'write'; stamp: number }
  | { kind: 'find'; request: SearchRequest };

const index = new SearchIndex(workerData.file);
async function run(task: Task) {
  switch (task.kind) {
    case 'list':
      return task.threads.filter((t) => index.set(t, task.archived)).map((t) => t.id);
    case 'purge':
      return index.purge(new Set(task.keep));
    case 'delete':
      return index.remove(task.id);
    case 'write':
      await indexVisuals(task.items, workerData.roots);
      return index.replace(task.id, task.stamp, task.items);
    case 'find':
      return index.find(task.request);
  }
}
parentPort!.on('message', async ({ seq, task }: { seq: number; task: Task }) => {
  parentPort!.postMessage({ seq, value: await run(task) });
});
