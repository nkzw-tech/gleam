import { useCallback, useMemo } from 'react';
import { useView, useFateClient } from 'react-fate';
import {
  createGraph,
  graphReader,
  windowView,
  metaView,
  directoryView,
  limitsView,
  requestsView,
  threadView,
  type WindowState,
} from '../agent/workspace.ts';
import { save, stored } from './storage.ts';
import type { Chat, ChatSummary, Workspace } from './workspaceModel.ts';
type WorkspaceFields = Omit<Workspace, 'threads'>;
type Settings = Omit<WorkspaceFields, 'requests' | 'usage' | 'claudeUsage'>;
export function createWorkspace(initialFields: WorkspaceFields) {
  const initial: WindowState = {
    active: stored('active', ''),
    editing: '',
    editingTitle: '',
    promptFocus: 0,
    query: '',
    settings: false,
    side: stored('side', true),
  };

  return createGraph<Chat, WorkspaceFields>(initialFields, initial);
}
export type Client = ReturnType<typeof createWorkspace>;
declare module '@nkzw/fate' {
  interface ClientRegistration {
    client: Client;
  }
}

// The desktop hydrates every record with renderer-only fields before writing it.
export function workspaceReader(client: Client) {
  const reader = graphReader<Chat, WorkspaceFields>(client);
  return {
    ...reader,
    readDirectory: () =>
      reader.readDirectory() as ReadonlyArray<{ id: string; summary: ChatSummary }>,
  };
}
export function useWorkspace() {
  const client = useFateClient();
  return useView(metaView, client.ref('Workspace', 'main', metaView)).fields as Settings;
}
export function useRequests() {
  const client = useFateClient();
  return useView(requestsView, client.ref('PendingRequests', 'main', requestsView)).requests;
}
export function useLimits() {
  const client = useFateClient();
  return useView(limitsView, client.ref('AccountLimits', 'main', limitsView)).limits;
}
export function useDirectory(): Record<string, ChatSummary> {
  const client = useFateClient();
  const { directory } = useView(directoryView, client.ref('Directory', 'main', directoryView));
  return useMemo(
    () => Object.fromEntries(directory.map(({ id, summary }) => [id, summary as ChatSummary])),
    [directory],
  );
}
export function useConversation(id: string) {
  const client = useFateClient();
  // Read the transcript, live overlay and acknowledgements as one snapshot.
  const { items, reply, summary } = useView(threadView, client.ref('Conversation', id, threadView));
  const chat = useMemo(() => ({ ...summary, items }) as Chat, [summary, items]);
  return { chat, live: reply?.item };
}

export function useWindow() {
  const client = useFateClient();
  const state = useView(windowView, client.ref('Gleam', 'main', windowView));
  const change = useCallback(
    (input: Partial<WindowState>) => {
      if (input.active !== undefined) {
        save('active', input.active);
      }
      if (input.side !== undefined) {
        save('side', input.side);
      }
      void client.mutations.window.change({ input });
    },
    [client],
  );
  return { change, state };
}
