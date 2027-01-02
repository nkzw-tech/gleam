import { contextBridge, ipcRenderer as ipc, webUtils } from 'electron';
import type { Gleam } from './bridge.ts';
if (process.isMainFrame) {
  const bridge: Gleam = {
    addApp: (url, thread) => ipc.invoke('addApp', url, thread),
    agents: (mode) => ipc.invoke('agents', mode),
    artifact: (path, mounted, threadId) => ipc.invoke('artifact', path, mounted, threadId),
    attachmentPath: async (file) => {
      const path = webUtils.getPathForFile(file);
      if (path) {
        return path;
      }
      if (!file.type.startsWith('image/')) {
        throw Error('Drop a file from your computer.');
      }
      if (file.size > 32 * 1024 * 1024) {
        throw Error('Paste an image up to 32 MB.');
      }
      return ipc.invoke('clipboardImage', new Uint8Array(await file.arrayBuffer()));
    },
    cloudAgents: (action) => ipc.invoke('cloudAgents', action),
    codex: (method, params) => ipc.invoke('codex', method, params),
    dismissBlocker: (id, turn) => ipc.invoke('dismissBlocker', id, turn),
    dismissReview: (id, path, revision, reopen) =>
      ipc.invoke('dismissReview', id, path, revision, reopen),
    feedback: (url) => ipc.invoke('feedback', url),
    folder: (multi) => ipc.invoke('folder', multi),
    folders: (prefix) => ipc.invoke('folders', prefix),
    icon: (path) => ipc.invoke('icon', path),
    image: () => ipc.invoke('image'),
    info: () => ipc.invoke('info'),
    listen: (handle) => {
      const handler = (_: unknown, event: Parameters<typeof handle>[0]) => handle(event);
      ipc.on('codex-event', handler);
      return () => {
        ipc.off('codex-event', handler);
      };
    },
    machines: (action) => ipc.invoke('machines', action),
    mobileDevices: (action, value, mode, name) =>
      ipc.invoke('mobileDevices', action, value, mode, name),
    mobileProjects: (projects) => ipc.invoke('mobileProjects', projects),
    mobileRelay: (enabled) => ipc.invoke('mobileRelay', enabled),
    mobileThreads: (threads, workspace) => ipc.invoke('mobileThreads', threads, workspace),
    notes: (method, ...args) => ipc.invoke('notes', method, ...args),
    onClose: (handle) => {
      const flush = async () => ipc.send('close-ready', await handle().catch(() => false));
      ipc.on('before-close', flush);
      return () => {
        ipc.off('before-close', flush);
      };
    },
    onMachines: (handle) => {
      const listener = (_: unknown, views: Array<import('../agent/machines.ts').MachineView>) =>
        handle(views);
      ipc.on('machines', listener);
      return () => {
        ipc.off('machines', listener);
      };
    },
    onMobileDrop: (handle) => {
      const listener = (event: Electron.IpcRendererEvent, drop: Parameters<typeof handle>[0]) => {
        const [port] = event.ports;
        void handle(drop)
          .catch(() => false)
          .then((ok) => {
            port.postMessage(ok);
            port.close();
          });
      };
      ipc.on('mobile-drop', listener);
      return () => {
        ipc.off('mobile-drop', listener);
      };
    },
    open: (target, cwd) => ipc.invoke('open', target, cwd),
    openFolder: (path) => ipc.invoke('openFolder', path),
    platform: process.platform,
    previewImage: (target, cwd, thumbnail) => ipc.invoke('previewImage', target, cwd, thumbnail),
    previewVideo: (target, cwd) => ipc.invoke('previewVideo', target, cwd),
    projectMatches: (id, projects) => ipc.invoke('projectMatches', id, projects),
    promptDraft: (thread, change) => ipc.invoke('promptDraft', thread, change),
    releaseArtifact: (url) => ipc.invoke('releaseArtifact', url),
    releaseVideo: (url) => ipc.invoke('releaseVideo', url),
    remainingChoices: (path, threadId) => ipc.invoke('remainingChoices', path, threadId),
    resolvePath: (target, cwd) => ipc.invoke('resolvePath', target, cwd),
    review: (method, params) => ipc.invoke('review', method, params),
    reviewAccents: (top, bottom) => ipc.send('review-accents', top, bottom),
    search: (request) => ipc.invoke('search', request),
    service: (request) => ipc.invoke('service', request),
    syncReviews: (threads) => ipc.invoke('syncReviews', threads),
    workspaceNote: (threadId, request) => ipc.invoke('workspaceNote', threadId, request),
    workspaceUpload: async (threadId, file) => {
      const path = await bridge.attachmentPath(file);
      return { path, upload: await ipc.invoke('workspaceUpload', threadId, path) };
    },
  };
  contextBridge.exposeInMainWorld('gleam', bridge);
}
