import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  chmodSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { packAgent } from './pack-agent.mjs';
import { packWorkspaces } from './pack-workspaces.mjs';

const root = resolve(import.meta.dirname, '..');
const stage = mkdtempSync(join(tmpdir(), 'gleam-package-'));
const output = resolve(root, 'out');
mkdirSync(output, { recursive: true });
const copy = (from, to = from) =>
  cpSync(join(root, from), join(stage, to), {
    dereference: true,
    filter: (path) => !/(^|\/)(xcuserdata|\.DS_Store|node_modules\/\.cache)(\/|$)/.test(path),
    recursive: true,
  });
try {
  const { packageManager, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  for (const file of [
    'LICENSE',
    'ios/Gleam',
    'ios/WidgetShared',
    'ios/GleamWidgets',
    'ios/Widgets-Info.plist',
    'ios/Gleam.entitlements',
    'ios/Voice/Package.swift',
    'ios/Voice/Sources',
    'ios/Gleam-Info.plist',
    'ios/GleamUITests',
    'ios/Gleam.xcodeproj',
    'codex/requests.ts',
    'codex/reviewLinks.ts',
    'codex/reviewFiles.ts',
    'codex/reviewIndex.ts',
    'codex/reliability.ts',
    'codex/delivery.ts',
    'codex/activity.ts',
    'codex/inspection.ts',
    'codex/usage.ts',
    'codex/protocol.ts',
    'codex/browser.ts',
    'codex/blocker.ts',
    'codex/blockers.ts',
    'codex/drafts.ts',
    'codex/desktop.ts',
  ]) {
    copy(file);
  }
  for (const file of [
    'access.mjs',
    'app-data.mjs',
    'catalog.mjs',
    'chat-channel.mjs',
    'chat.mjs',
    'claude-channel.mjs',
    'cli.mjs',
    'cloud.mjs',
    'devices.mjs',
    'fate.mjs',
    'install.mjs',
    'live.mjs',
    'local.mjs',
    'messages.mjs',
    'uploads.mjs',
    'parts.mjs',
    'phone-links.mjs',
    'phone.mjs',
    'platform.mjs',
    'registry.mjs',
    'relay.mjs',
    'routes.mjs',
    'server.mjs',
    'watch.mjs',
    'websocket.mjs',
    'widgets.mjs',
    'workspacePhone.mjs',
    'routes',
    'durable-objects',
    'contracts.ts',
    'env.ts',
    'tsconfig.json',
    'vite.config.ts',
    'void.config.ts',
    'void.lock.json',
    'bin',
  ]) {
    copy('mobile/' + file);
  }
  await packAgent(stage);
  await packWorkspaces(join(stage, 'mobile'));
  // pnpm resolves a standalone lock from the workspace, without desktop dependencies.
  const deploy = mkdtempSync(join(tmpdir(), 'gleam-deploy-'));
  try {
    execFileSync(
      'npx',
      ['--yes', packageManager, '--filter', 'gleam-mobile', 'deploy', deploy, '--ignore-scripts'],
      {
        cwd: root,
      },
    );
    // pnpm deploy drops the workspace's age exceptions. Keep only explicitly
    // approved versions that are direct dependencies of the standalone CLI.
    const manifest = JSON.parse(readFileSync(join(deploy, 'package.json'), 'utf8'));
    const approved = new Set(
      JSON.parse(
        execFileSync(
          'npx',
          ['--yes', packageManager, 'config', 'get', 'minimumReleaseAgeExclude', '--json'],
          { cwd: root, encoding: 'utf8' },
        ),
      ),
    );
    const exceptions = Object.entries({ ...manifest.dependencies, ...manifest.devDependencies })
      .map(([name, version]) => name + '@' + version)
      .filter((id) => approved.has(id));
    if (exceptions.length) {
      appendFileSync(
        join(deploy, 'pnpm-workspace.yaml'),
        '\nminimumReleaseAgeExclude: ' + JSON.stringify(exceptions) + '\n',
      );
    }
    // pnpm deploy omits the package manager section required by frozen installs.
    execFileSync(
      'npx',
      [
        '--yes',
        packageManager,
        'install',
        '--lockfile-only',
        '--ignore-scripts',
        '--prefer-offline',
        '--no-frozen-lockfile',
      ],
      { cwd: deploy },
    );
    for (const file of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
      cpSync(join(deploy, file), join(stage, 'mobile', file));
    }
  } finally {
    rmSync(deploy, { force: true, recursive: true });
  }
  // The CLI extracts these modules outside the npm package's module scope.
  for (const dir of ['agent', 'codex']) {
    writeFileSync(join(stage, dir, 'package.json'), JSON.stringify({ type: 'module' }));
  }
  copy('mobile/parts.mjs', 'parts.mjs');
  copy('mobile/bootstrap.mjs', 'gleam.mjs');
  chmodSync(join(stage, 'gleam.mjs'), 0o755);
  copy('mobile/README.md', 'README.md');
  copy('mobile/skills', 'skills');
  for (const skill of ['mockup', 'report', 'design']) {
    copy('node_modules/@nkzw/design/skills/' + skill, 'skills/' + skill);
  }
  const plugin = join(stage, 'mobile/claude-plugin');
  mkdirSync(join(plugin, '.claude-plugin'), { recursive: true });
  writeFileSync(join(plugin, '.claude-plugin/plugin.json'), JSON.stringify({ name: 'gleam' }));
  cpSync(join(stage, 'skills'), join(plugin, 'skills'), { recursive: true });
  const hash = createHash('sha256');
  for (const item of readdirSync(stage, { recursive: true, withFileTypes: true })) {
    if (item.isFile()) {
      hash
        .update(join(item.parentPath, item.name).slice(stage.length))
        .update(readFileSync(join(item.parentPath, item.name)));
    }
  }
  writeFileSync(
    join(stage, 'package.json'),
    JSON.stringify({
      bin: { gleam: 'gleam.mjs' },
      build: hash.digest('hex').slice(0, 16),
      dependencies: {
        '@voidzero-dev/vite-plus-prompts': JSON.parse(
          readFileSync(join(stage, 'mobile/package.json'), 'utf8'),
        ).dependencies['@voidzero-dev/vite-plus-prompts'],
      },
      description:
        'Install Gleam on Mac and iPhone and publish personal apps, reports and mockups.',
      engines: { node: '>=26.12' },
      license: 'MIT',
      name: '@nkzw/gleam',
      publishConfig: { access: 'public' },
      repository: { type: 'git', url: 'git+https://github.com/nkzw-tech/gleam.git' },
      type: 'module',
      version,
    }),
  );
  console.log(
    execFileSync('npm', ['pack', '--silent', '--pack-destination', output], {
      cwd: stage,
      encoding: 'utf8',
    }).trim(),
  );
} finally {
  rmSync(stage, { force: true, recursive: true });
}
