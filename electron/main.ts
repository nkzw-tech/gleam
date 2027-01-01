import { mkdirSync } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { homedir } from 'node:os';
import { join, resolve, extname, delimiter } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  MessageChannelMain,
  nativeImage,
  nativeTheme,
  net,
  protocol,
  session,
  shell,
} from 'electron';
import { MachineHub } from '../agent/machineHub.ts';
import { machineId, type MachineAction } from '../agent/machines.ts';
import { projectOrigins, compareOrigins, type Checkout } from '../agent/projectOrigins.ts';
import { type AgentEvent, type AgentAPI, resetsThread } from '../agent/protocol.ts';
import { ReviewResolutions } from '../agent/tools.ts';
import { ClaudeClient } from '../claude/client.ts';
import { Blockers } from '../codex/blockers.ts';
import { PromptDrafts, type DraftChange } from '../codex/drafts.ts';
import { Codex } from '../codex/index.ts';
import { ReviewIndex } from '../codex/reviewIndex.ts';
import { runner } from '../codex/runner.ts';
import { handleNotes } from '../notes/main.ts';
import { review, trackRepositories } from '../review/main.ts';
import { detectAgents, disabledCodex } from './agents.ts';
import { appOrigin, artifactPolicy, Artifacts, inside } from './artifacts.ts';
import type { ReviewThread } from './bridge.ts';
import type { AgentMode } from './bridge.ts';
import { clipboardImage } from './clipboardImage.ts';
import { cloudAgents, openCloudWindow } from './cloud.ts';
import { folderSearch } from './folders.ts';
import { addApp, desktopCompanion, draftsEnabled, mobileDevices, mobileRelay } from './mobile.ts';
import { ThreadSearch } from './search.ts';
import { Services, type ServiceRequest } from './services.ts';
import { clearVideos, previewVideo, releaseVideo, streamVideo } from './video.ts';

// Keep even the first frame of an automated run off the user's desktop.
const background =
  process.env.GLEAM_TEST === '1' ||
  (!!process.env.GLEAM_DATA && app.commandLine.hasSwitch('remote-debugging-port'));
if (background && process.platform === 'darwin') {
  app.setActivationPolicy('prohibited');
}
app.setName('Gleam');
if (runner) {
  const profile = join(process.env.GLEAM_DATA || app.getPath('userData'), 'runners', runner.id);
  mkdirSync(profile, { recursive: true });
  app.setPath('userData', profile);
} else if (process.env.GLEAM_DATA) {
  mkdirSync(process.env.GLEAM_DATA, { recursive: true });
  app.setPath('userData', process.env.GLEAM_DATA);
}
const home = homedir(),
  dir = import.meta.dirname,
  data = app.getPath('userData');
process.env.PATH = [
  process.env.PATH,
  '/opt/homebrew/bin',
  '/usr/local/bin',
  join(home, '.local/bin'),
  join(home, 'Library/pnpm'),
].join(delimiter);
const services = new Services(data);
const output = join(data, 'reviews');
const visualizations = join(process.env.CODEX_HOME || join(home, '.codex'), 'visualizations');
const artifacts = new Artifacts([output, visualizations]);
const instructions = runner
  ? 'Use the Gleam skill and CLI on the private runner.'
  : `Gleam is a desktop client. Keep simple replies in Markdown. For design choices use the Apollo mockup skill. For decisions, comparisons or technical investigations that benefit from interaction use the report skill. No explicit invocation is needed. Use Apollo components for interactive replies. Use visualize implicitly for a small chart, diagram or interactive example when it helps explain the answer. Keep all styles, fonts and scripts self-contained. Omit data-nkzw-accent to inherit Gleam’s accent unless the user requests another color. Open sources in the system browser. Write standalone HTML in ${output} using unique filenames. Present HTML with the Gleam present tool. For screenshot comparisons, link the two local images as Before and After in one reply. For reports, use the main conclusion as the title so the collapsed card stays useful. Gleam renders this inline and hosts the HTML itself. Do not start another server for standalone pages. Use feedback before applying choices. Only apply decisions when the user asks to continue. Respect the mockup skill’s revision rules. Keep pinned Markdown notes read-only unless the user explicitly asks to write that note.`;
let win: BrowserWindow | undefined;
let allowClose = false;
const working = new Map<string, Array<string>>();
const update = (event: AgentEvent) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('codex-event', event);
  }
};
const hub = new MachineHub(data, update, (views) => {
  if (win && !win.isDestroyed()) {
    win.webContents.send('machines', views);
  }
});
const git = (method: string, params: unknown) => {
  const input = params as { threadId: string };
  if (machineId(String(input?.threadId))) {
    return hub.call('review', { ...input, method });
  }
  return review(method, params, data);
};
let search: ThreadSearch | undefined;
function publishReviews(threadId: string) {
  if (reviewIndex) {
    const reviews = reviewIndex.list(threadId);
    if (reviews.length) {
      update({ reviews, threadId, type: 'reviewIndex' });
    }
  }
}
const reviewIndex = runner
  ? undefined
  : ReviewIndex.open(join(data, 'reviews.sqlite'), artifacts.roots, publishReviews);
const resolving = new ReviewResolutions();
function handleEvent(event: AgentEvent) {
  // A phone turn can be delivered to this writer. Its revision-bound tokens
  // belong to the shared index, while the renderer owns desktop-only UUIDs.
  if (event.type === 'item' && event.item.resolvedReview?.length === 64) {
    resolving.add(event.threadId, event.item.turnId, event.item.resolvedReview);
  } else if (event.type === 'completed') {
    for (const token of resolving.finish(event.threadId, event.turnId, event.status)) {
      void reviewIndex?.resolveToken(event.threadId, token).catch(() => {});
    }
  } else if (resetsThread(event)) {
    resolving.delete(event.threadId);
  } else if (event.type === 'disconnected' && event.provider !== 'claude') {
    resolving.clear();
  }
  if (event.type === 'started' || (event.type === 'status' && event.active)) {
    reviewIndex?.invalidate(event.threadId);
  }
  if (event.type === 'item' && event.item.type === 'assistant') {
    void reviewIndex?.record(event.threadId, event.item.id, event.item.text).catch(() => {});
  }
  if (event.type === 'completed' || event.type === 'title') {
    search?.refresh(event.threadId);
  }
  if (event.type === 'threadChange') {
    search?.refresh(event.threadId, true);
    if (event.change === 'delete') {
      reviewIndex?.forget(event.threadId);
    }
    if (event.change === 'revert') {
      reviewIndex?.invalidate(event.threadId);
    }
  }
  if (event.type === 'move') {
    search?.refresh(event.threadId);
  }
  companion.update(event);
  if (event.type === 'completed' && working.has(event.threadId)) {
    const threadId = event.threadId,
      roots = working.get(threadId)!;
    working.delete(threadId);
    void trackRepositories(roots, threadId, data, 'finish')
      .catch(() => {})
      .finally(() => update(event));
  } else {
    update(event);
  }
}
const blockerFile = join(data, 'blockers.sqlite');
const blockers = new Blockers(blockerFile);
const codex = new Codex(handleEvent, {
  binary: process.env.GLEAM_CODEX_BIN,
  blockers,
  instructions,
  reviewRoot: runner ? undefined : output,
  reviews: reviewIndex,
  skillRoots: runner ? ['/opt/gleam/skills'] : [join(dir, 'skills')],
});
// A large history response may close its WebSocket. Never share that
// failure domain with turns, usage, pending questions or submissions.
// The in-memory test fixture only exists inside its original child process.
const reader =
  process.env.GLEAM_TEST === '1' && process.env.GLEAM_CODEX_BIN
    ? codex
    : new Codex(
        (event) => {
          if (event.type === 'disconnected') {
            search?.disconnected();
          }
        },
        { binary: process.env.GLEAM_CODEX_BIN },
      );
function refreshBlocker(threadId: string) {
  const { blocker: reason, blockerID } = blockers.visible(threadId);
  update({ blockerID, reason, threadId, type: 'blocker' });
}
let claude: ClaudeClient | undefined;
let enabledCodex = false;
let currentBinary: string | undefined;
function route(server: Codex) {
  const base = enabledCodex ? server.call.bind(server) : disabledCodex;
  const invoke = claude?.with(base) ?? base;
  // The runner's project registry owns the checkout even without a Codex login.
  if (runner && !enabledCodex) {
    const withProject: typeof invoke = (method, params) =>
      method === 'projects' ? server.call(method, params) : invoke(method, params);
    return withProject;
  }
  return invoke;
}
// Preload can issue requests before React has supplied the saved agent choice.
const configured = Promise.withResolvers<void>();
let call = route(codex);
async function configure(mode: AgentMode) {
  const { binary, config } = await detectAgents(mode);
  const useCodex = config.codex && config.mode !== 'claude';
  if (binary !== currentBinary || enabledCodex !== useCodex) {
    search?.close();
    search = undefined;
    if (!useCodex) {
      codex.suspend();
      if (reader !== codex) {
        reader.suspend();
      }
    }
    enabledCodex = useCodex;
    if (binary !== currentBinary) {
      claude?.close();
      currentBinary = binary;
      claude = binary
        ? new ClaudeClient({
            binary,
            data,
            dir,
            emit: handleEvent,
            instructions,
            remote: runner,
          })
        : undefined;
    }
    call = route(codex);
  }
  configured.resolve();
  return config;
}
const companion = desktopCompanion(
  (response) => call('respond', response),
  refreshBlocker,
  publishReviews,
  () => ({ claude: !!claude, codex: enabledCodex }),
  (drop) =>
    new Promise<boolean>((resolve) => {
      if (!win || win.isDestroyed() || runner) {
        resolve(false);
        return;
      }
      const { port1, port2 } = new MessageChannelMain();
      const finish = (ok: boolean) => {
        clearTimeout(timer);
        port1.close();
        resolve(ok);
      };
      const timer = setTimeout(() => finish(false), 8000);
      port1.once('message', ({ data }) => finish(data === true));
      port1.start();
      win.webContents.postMessage('mobile-drop', drop, [port2]);
    }),
);
protocol.registerSchemesAsPrivileged([
  {
    privileges: { secure: true, standard: true, stream: true, supportFetchAPI: true },
    scheme: 'gleam',
  },
]);
function trusted(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  return (
    !!win &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame.url === appOrigin + '/index.html'
  );
}
function allowClipboardWrite(
  contents: Electron.WebContents | null,
  permission: string,
  frame: { isMainFrame: boolean; requestingUrl?: string },
) {
  return (
    permission === 'clipboard-sanitized-write' &&
    contents === win?.webContents &&
    frame.isMainFrame &&
    frame.requestingUrl === appOrigin + '/index.html'
  );
}
async function image(path: string) {
  const meta = await lstat(path);
  if (!meta.isFile() || meta.size > 2_000_000) {
    return null;
  }
  if (extname(path) === '.svg') {
    return 'data:image/svg+xml;base64,' + (await readFile(path)).toString('base64');
  }
  const img = nativeImage.createFromPath(path);
  return img.isEmpty() ? null : img.resize({ width: 96 }).toDataURL();
}
async function projectImage(path: string) {
  const roots = [
    'public',
    'web/public',
    'site/public',
    'docs/public',
    'src/assets',
    'app',
    'assets',
    '',
  ];
  const names = [
    'apple-touch-icon.png',
    'icon-512.png',
    'icon-192.png',
    'icon.png',
    'favicon.svg',
    'favicon.png',
    'logo.svg',
    'logo.png',
    'favicon.ico',
  ];
  for (const root of roots) {
    for (const file of names) {
      const icon = await image(join(path, root, file)).catch(() => null);
      if (icon) {
        return icon;
      }
    }
  }
  return null;
}
function resolvePath(target: string, cwd = home) {
  if (target.startsWith('file:')) {
    target = fileURLToPath(target);
  }
  if (target.startsWith('~/')) {
    target = join(home, target.slice(2));
  }
  if (/^\w+:/i.test(target) && process.platform !== 'win32') {
    throw Error('Unsupported link');
  }
  return resolve(cwd, target.replace(/(:\d+){1,2}$|#L\d+.*$/, ''));
}
async function open(target: string, cwd = home) {
  if (/^https?:\/\//i.test(target)) {
    await shell.openExternal(new URL(target).href);
    return;
  }
  return openFile(resolvePath(target, cwd));
}
async function openFile(file: string, folder = false) {
  const metadata = await lstat(file);
  if (
    (folder && !metadata.isDirectory()) ||
    /\.(app|exe|command|desktop|lnk|bat|cmd|sh|ps1|url|webloc|workflow|pkg|action|scpt)$/i.test(
      file,
    ) ||
    (!metadata.isDirectory() &&
      (!metadata.isFile() || (process.platform !== 'win32' && metadata.mode & 0o111)))
  ) {
    shell.showItemInFolder(file);
    return;
  }
  const problem = await shell.openPath(file);
  if (problem) {
    throw Error(problem);
  }
}
function handle<Args extends Array<unknown>, Result>(
  name: string,
  handler: (...args: Args) => Result,
) {
  ipcMain.handle(name, (event, ...args: Args) => {
    if (!trusted(event)) {
      throw Error('Unexpected caller');
    }
    if (
      runner &&
      [
        'folder',
        'service',
        'review',
        'previewImage',
        'previewVideo',
        'openFolder',
        'workspaceNote',
        'workspaceUpload',
        'artifact',
        'releaseArtifact',
        'remainingChoices',
        'syncReviews',
        'dismissReview',
        'feedback',
        'image',
        'folders',
        'icon',
        'addApp',
        'mobileRelay',
        'mobileDevices',
        'mobileProjects',
        'mobileThreads',
      ].includes(name)
    ) {
      throw Error('This action needs a local workspace.');
    }
    if (runner && name === 'open' && !/^https:\/\//i.test(String(args[0]))) {
      throw Error('Cannot open a remote path on this Mac.');
    }
    return handler(...args);
  });
}
function getSearch() {
  if (!search) {
    search = new ThreadSearch(route(reader), data, visualizations, dir);
  }
  return search;
}
const accents = new Set(['blue', 'purple', 'pink', 'red', 'orange', 'green', 'teal']);
let reviewTheme = { bottom: 'purple', top: 'blue' };

function themeReview(frame: Electron.WebFrameMain) {
  if (frame.isDestroyed() || !frame.url || !artifacts.has(frame.url)) {
    return;
  }
  // Only supply defaults. A document or a nested demo can own its own accent.
  void frame
    .executeJavaScript(`(() => {
    const root = document.documentElement.dataset;
    if (root.nkzwAccent !== undefined && root.nkzwAccent !== root.gleamAccent) return;
    root.nkzwAccent = root.gleamAccent = '${reviewTheme.top}';
    root.gleamAccentEnd = '${reviewTheme.bottom}';
  })()`)
    .catch(() => {
      /* The user navigated away. */
    });
}
function register() {
  if (!runner) {
    hub.start();
  }
  handle('projectMatches', async (id: string, projects: Array<Checkout>) => {
    if (runner) {
      return {};
    }
    const [local, remote] = await Promise.all([projectOrigins(projects), hub.origins(id)]);
    return compareOrigins(local, remote);
  });
  handle('machines', (action: MachineAction) => {
    if (runner) {
      return [];
    }
    return hub.manage(action);
  });
  ipcMain.on('review-accents', (event, top: string, bottom: string) => {
    if (!trusted(event) || !accents.has(top) || !accents.has(bottom)) {
      return;
    }
    reviewTheme = { bottom, top };
    for (const frame of event.sender.mainFrame.frames) {
      themeReview(frame);
    }
  });
  handle('agents', configure);
  handle('search', async (request: import('./searchIndex.ts').SearchRequest) => {
    await configured.promise;
    return getSearch().find(request);
  });
  handle(
    'cloudAgents',
    cloudAgents(
      data,
      async () => {
        const result = await dialog.showOpenDialog({
          filters: [{ extensions: ['json'], name: 'Gleam agent profile' }],
          properties: ['openFile', 'showHiddenFiles'],
          title: 'Select a trusted cloud agent profile',
        });
        return result.filePaths[0];
      },
      (path) => openCloudWindow(path, app.isPackaged ? [] : [app.getAppPath()]),
    ),
  );
  let prompts: PromptDrafts | undefined;
  handle('promptDraft', (thread: string, change?: DraftChange) => {
    if (machineId(thread) || runner || (!process.env.GLEAM_TEST_DRAFTS && !draftsEnabled())) {
      return null;
    }
    prompts ??= new PromptDrafts(join(data, 'prompts.sqlite'));
    return prompts.sync(thread, change);
  });
  handle('addApp', async (url: string, thread: string) => {
    const source = machineId(thread)
      ? await artifacts.remoteSnapshot(url, thread)
      : artifacts.installedSource(url);
    return addApp(source, thread);
  });
  handle('mobileDevices', mobileDevices);
  handle('mobileRelay', mobileRelay);
  handle('mobileProjects', companion.projects);
  handle('mobileThreads', companion.threads);
  handle('workspaceNote', (threadId: string, request: unknown) =>
    hub.resource(threadId, 'note', request),
  );
  handle('workspaceUpload', (threadId: string, path: string) => hub.upload(threadId, path));
  handle('artifact', (path: string, mounted?: boolean, threadId?: string) =>
    threadId && machineId(threadId)
      ? artifacts.loadRemote(path, mounted ?? false, threadId, (params) =>
          hub.resource(threadId, 'artifact', params),
        )
      : artifacts.load(path, mounted),
  );
  handle('releaseArtifact', (url: string) => artifacts.release(url));
  handle('codex', async (method: keyof AgentAPI, params: AgentAPI[keyof AgentAPI]['params']) => {
    const input = params as import('../agent/machineHub.ts').RouteFields;
    const target = machineId(
      String(input.threadId || input.parentId || input.id || input.projectId),
    );
    if (target) {
      if (method === 'create' && !machineId(String(input.projectId))) {
        throw Error('Choose a remote project.');
      }
      return hub.call(method, params);
    }
    if (machineId(String(input.projectId))) {
      throw Error('Cannot move a chat between machines.');
    }
    await configured.promise;
    if (!runner && method === 'send' && 'threadId' in params && 'cwd' in params && params.cwd) {
      const { cwd, threadId } = params;
      const folders = 'folders' in params && Array.isArray(params.folders) ? params.folders : [];
      working.set(
        threadId,
        await trackRepositories([cwd, ...folders], threadId, data, 'begin').catch(() => []),
      );
    }
    try {
      const response = await call(method, params);
      if (method === 'claudeHistory' && 'enabled' in params) {
        search?.close();
        search = undefined;
      }
      if (
        (method === 'archive' ||
          method === 'delete' ||
          method === 'restore' ||
          method === 'assign') &&
        'threadId' in params &&
        params.threadId
      ) {
        if (method === 'delete') {
          reviewIndex?.forget(params.threadId);
          prompts?.clear(params.threadId);
        }
        search?.refresh(params.threadId, method !== 'assign');
      }
      return response;
    } catch (error) {
      if (!runner && method === 'send' && 'threadId' in params && 'cwd' in params) {
        const roots = working.get(params.threadId) ?? [];
        working.delete(params.threadId);
        await trackRepositories(roots, params.threadId, data, 'cancel').catch(() => {});
      }
      throw error;
    }
  });
  handle('clipboardImage', clipboardImage);
  handle('dismissBlocker', (threadId: string, turn: string) => {
    blockers.dismiss(threadId, turn);
    refreshBlocker(threadId);
  });
  handle('syncReviews', (threads: Array<ReviewThread>) => {
    threads = threads.filter((t) => !machineId(t.id));
    if (!reviewIndex) {
      return;
    }
    for (const { dismissed, id } of threads) {
      for (const { path, revision } of dismissed ?? []) {
        reviewIndex.dismiss(id, path, revision, false);
      }
      publishReviews(id);
      void reviewIndex.refresh(id).catch(() => {});
    }
    if (enabledCodex) {
      void reviewIndex.reconcile(
        threads.filter((t) => !t.id.startsWith('claude:') && !t.active),
        (id, cursor) => reader.reviewPage(id, cursor),
      );
    }
  });
  handle('dismissReview', (id: string, path: string, revision: string, reopen: boolean) =>
    machineId(id)
      ? hub.resource(id, 'artifact', { action: 'dismiss', path, reopen, revision })
      : reviewIndex?.dismiss(id, path, revision, reopen),
  );
  handle('remainingChoices', async (path: string, threadId?: string) => {
    if (threadId && machineId(threadId)) {
      return hub.resource(threadId, 'artifact', { action: 'progress', path });
    }
    const progress = await artifacts.progress(path);
    reviewIndex?.progress(path, progress);
    return progress;
  });
  handle('feedback', (url: string) => artifacts.feedback(url));
  handle(
    'folder',
    async (multi = false) =>
      (
        await dialog.showOpenDialog({
          properties: multi
            ? ['openDirectory', 'multiSelections', 'createDirectory']
            : ['openDirectory', 'createDirectory'],
        })
      ).filePaths,
  );
  handle('folders', folderSearch());
  handle('service', (request: ServiceRequest) => services.request(request));
  handle('icon', projectImage);
  handle('image', async () => {
    const { filePaths } = await dialog.showOpenDialog({
      filters: [{ extensions: ['png', 'jpg', 'jpeg', 'webp', 'svg', 'ico'], name: 'Images' }],
      properties: ['openFile'],
    });
    return filePaths.length ? image(filePaths[0]) : null;
  });
  handle('info', () => ({
    artifacts: output,
    home: runner ? '/home/node' : home,
    hostname: hostname().replace(/\.local$/, ''),
    visualizations,
  }));
  handle('notes', handleNotes);
  handle('open', open);
  handle('openFolder', (path: string) => openFile(path, true));
  handle('previewVideo', (target: string, cwd: string) => previewVideo(resolvePath(target, cwd)));
  handle('releaseVideo', releaseVideo);
  handle('previewImage', async (target: string, cwd: string, thumbnail = false) => {
    const path = resolvePath(target, cwd);
    const format = extname(path).slice(1).toLowerCase();
    if (!/^(png|jpe?g|gif|webp|avif|svg|bmp|ico)$/.test(format)) {
      throw Error('Unsupported image.');
    }
    const meta = await lstat(path);
    if (!meta.isFile() || meta.size > 32 * 1024 * 1024) {
      throw Error('Cannot preview this image.');
    }
    if (
      thumbnail &&
      (process.platform === 'darwin' || process.platform === 'win32') &&
      format !== 'svg'
    ) {
      const thumb = await nativeImage
        .createThumbnailFromPath(path, { height: 128, width: 96 })
        .catch(() => null);
      if (thumb && !thumb.isEmpty()) {
        return thumb.toDataURL();
      }
    }
    const mime = format === 'svg' ? 'svg+xml' : format === 'jpg' ? 'jpeg' : format;
    return 'data:image/' + mime + ';base64,' + (await readFile(path)).toString('base64');
  });
  handle('resolvePath', resolvePath);
  handle('review', git);
  ipcMain.on('close-ready', (e, ready) => {
    if (trusted(e) && ready) {
      e.sender.session.flushStorageData();
      allowClose = true;
      win?.close();
    }
  });
}
function launch() {
  allowClose = false;
  const w = new BrowserWindow({
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#121316' : '#f1f2f6',
    focusable: !background,
    height: 910,
    minHeight: 430,
    minWidth: 540,
    show: false,
    title: 'Gleam',
    titleBarStyle: 'hidden',
    ...(process.platform === 'darwin'
      ? // Leave 14pt inside the 8pt inset chat frame when projects are collapsed.
        { titleBarOverlay: true, trafficLightPosition: { x: 22, y: 25 } }
      : { titleBarOverlay: { color: '#00000000', height: 48 } }),
    webPreferences: {
      backgroundThrottling: !background,
      contextIsolation: true,
      nodeIntegration: false,
      preload: join(dir, 'preload.cjs'),
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
    width: 1360,
  });
  win = w;
  if (!background) {
    w.once('ready-to-show', () => w.show());
  }
  w.webContents.on('frame-created', (_, { frame }) => {
    if (frame && frame.parent === w.webContents.mainFrame) {
      frame.on('dom-ready', () => {
        themeReview(frame);
        if (frame.isDestroyed() || !frame.url || !artifacts.has(frame.url)) {
          return;
        }
        void frame
          .executeJavaScript(`(() => {
          if (document.querySelector('meta[name="gleam-presentation"]')?.content !== 'inline') return;
          let last = 0;
          new ResizeObserver(() => {
            const body = document.body;
            const height = Math.ceil(body.getBoundingClientRect().bottom + parseFloat(getComputedStyle(body).marginBottom));
            if (height > 0 && height !== last) {
              last = height;
              parent.postMessage({gleamHeight: height}, '*');
            }
          }).observe(document.body);
        })()`)
          .catch(() => {
            /* The frame closed. */
          });
      });
    }
  });
  w.webContents.on('did-navigate', () => artifacts.releaseAll());
  w.webContents.on('render-process-gone', () => artifacts.releaseAll());
  w.webContents.on('did-navigate', clearVideos);
  w.once('closed', clearVideos);
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) {
      void open(url).catch(() => {});
    }
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e) => e.preventDefault());
  w.webContents.on('will-attach-webview', (e) => e.preventDefault());
  w.webContents.on('will-frame-navigate', (e) => {
    const url = e.url;
    if (
      !e.isMainFrame &&
      !(
        url === 'gleam://review/review/frame.html' ||
        url.startsWith('about:') ||
        url.startsWith('blob:') ||
        artifacts.has(url)
      )
    ) {
      e.preventDefault();
    }
  });
  w.on('close', (e) => {
    if (
      !allowClose &&
      !w.webContents.isCrashed() &&
      w.webContents.getURL() === appOrigin + '/index.html'
    ) {
      e.preventDefault();
      w.webContents.send('before-close');
    }
  });
  w.once('closed', () => {
    win = undefined;
  });
  void w.loadURL(appOrigin + '/index.html');
}
if (!background && !app.requestSingleInstanceLock()) {
  app.quit();
} else {
  if (!background) {
    app.on('second-instance', () => {
      win?.show();
      win?.focus();
    });
  }
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    hub.close();
    reviewIndex?.close();
    companion.close();
    services.close();
    search?.close();
    if (reader !== codex) {
      reader.close();
    }
    claude?.close();
    codex.close();
    artifacts.close();
  });
  app.once('ready', () => {
    mkdirSync(output, { mode: 0o700, recursive: true });
    protocol.handle('gleam', (req) => {
      const u = new URL(req.url);
      if (u.host === 'media') {
        return streamVideo(req);
      }
      const path = resolve(dir, '.' + decodeURIComponent(u.pathname));
      if (
        !['app', 'review'].includes(u.host) ||
        (u.host === 'review' && u.pathname === '/index.html') ||
        !inside(dir, path) ||
        !/^\/(index\.html|review\/frame\.html|assets\/[a-zA-Z0-9._-]+)$/.test(u.pathname)
      ) {
        return new Response('Not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(path).href);
    });
    session.defaultSession.setPermissionRequestHandler((contents, permission, done, frame) =>
      done(allowClipboardWrite(contents, permission, frame)),
    );
    session.defaultSession.setPermissionCheckHandler((contents, permission, _origin, frame) =>
      allowClipboardWrite(contents, permission, frame),
    );
    session.defaultSession.webRequest.onHeadersReceived(
      { urls: ['http://127.0.0.1/*'] },
      (details, cb) => {
        if (!artifacts.has(details.url)) {
          return cb({});
        }
        cb({
          responseHeaders: {
            ...details.responseHeaders,
            'Content-Security-Policy': [artifactPolicy],
          },
        });
      },
    );
    session.defaultSession.on('will-download', (e) => e.preventDefault());
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        ...(process.platform === 'darwin' ? [{ role: 'appMenu' as const }] : []),
        { role: 'fileMenu' },
        { role: 'editMenu' },
        {
          label: 'View',
          submenu: [
            { role: 'resetZoom' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { role: 'togglefullscreen' },
            ...(!app.isPackaged ? [{ role: 'toggleDevTools' as const }] : []),
          ],
        },
        { role: 'windowMenu' },
      ]),
    );
    register();
    if (!background && !runner) {
      companion.start();
    }
    launch();
  });
}
