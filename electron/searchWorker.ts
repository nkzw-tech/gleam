import { parentPort, workerData } from 'node:worker_threads';
import type { Thread } from '../codex/types.ts';
import { SearchIndex, type Message, type SearchRequest } from './searchIndex.ts';

export type Task =
  | { archived: boolean; kind: 'list'; threads: Array<Thread> }
  | { keep: Array<string>; kind: 'purge' }
  | { id: string; kind: 'delete' }
  | { id: string; items: Array<Message>; kind: 'write'; stamp: number }
  | { kind: 'find'; request: SearchRequest };

const index = new SearchIndex(workerData);
function run(task: Task) {
  switch (task.kind) {
    case 'list':
      return task.threads.filter((t) => index.set(t, task.archived)).map((t) => t.id);
    case 'purge':
      return index.purge(new Set(task.keep));
    case 'delete':
      return index.remove(task.id);
    case 'write':
      return index.replace(task.id, task.stamp, task.items);
    case 'find':
      return index.find(task.request);
  }
}
parentPort!.on('message', ({ seq, task }: { seq: number; task: Task }) => {
  parentPort!.postMessage({ seq, value: run(task) });
});
