import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildArgs } from '../install.mjs';

void test('the iPhone build uses a distinct team, device and bundle', () => {
  const device = '00000000-0000000000000000';
  const team = 'A123456789';
  const bundle = 'dev.gleam.personal.test';
  const args = buildArgs({ bundle, device, team }, 'Build');
  assert(args.includes('-allowProvisioningUpdates'));
  assert(args.includes('DEVELOPMENT_TEAM=' + team));
  assert(args.includes('GLEAM_BUNDLE_ID=' + bundle));
  assert.throws(() => buildArgs({ bundle, device: '-bad', team }, 'Build'));
});

void test(
  'personal pairing, relay and upgrades use only the selected installation',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'gleam-personal-'));
    t.after(() => rmSync(home, { force: true, recursive: true }));
    const shim = (name, source) =>
      writeFileSync(join(home, name), '#!/bin/bash\nset -eu\n' + source, { mode: 0o700 });
    shim(
      'xcodebuild',
      `
 while [[ $# -gt 0 ]]; do
   case "$1" in
     -derivedDataPath) dir="$2";shift;;
     GLEAM_BUNDLE_ID=*) id="\${1#*=}";;
   esac
   shift
 done
 mkdir -p "$dir/Build/Products/Release-iphoneos/Gleam.app"
 printf '{"CFBundleIdentifier":"%s"}' "$id" >"$dir/Build/Products/Release-iphoneos/Gleam.app/Info.plist"
 `,
    );
    shim(
      'xcrun',
      `
 if [[ "$2" == list ]]; then
   cp "$HOME/discovery" "\${!#}"
 elif [[ "$3" == install ]]; then
   echo "$6" >> "$HOME/installed"
 elif [[ "$3" == process ]]; then
  [[ "$DEVICECTL_CHILD_GLEAM_TOKEN" == g1_* ]]
  test -n "$DEVICECTL_CHILD_GLEAM_PHONE_KEY"
  test "$DEVICECTL_CHILD_GLEAM_SERVER" == https://phone.example.com
  echo "\${!#}" >> "$HOME/paired"
 fi
 `,
    );
    shim('launchctl', 'echo "$1" >> "$HOME/service"');
    const mock = join(home, 'keyring.cjs');
    writeFileSync(
      mock,
      `const {Entry}=require(${JSON.stringify(import.meta.resolve('@napi-rs/keyring').slice(7))});
    const fs=require('node:fs');
    const path=process.env.HOME+'/secret';
    Entry.prototype.setPassword=(key)=>fs.writeFileSync(path,key);
    Entry.prototype.getPassword=()=>fs.readFileSync(path,'utf8');`,
    );
    const env = {
      GLEAM_CLI_HOME: join(home, 'cli'),
      GLEAM_VOID_HOME: join(home, 'void'),
      HOME: home,
      NODE_OPTIONS: '--require=' + mock,
      PATH: home + ':/usr/bin:/bin',
    };
    mkdirSync(env.GLEAM_CLI_HOME);
    const cli = (...args) =>
      execFileSync(process.execPath, [join(import.meta.dirname, '../cli.mjs'), ...args], {
        env,
        stdio: 'pipe',
      });
    cli('setup', '--local', '--origin', 'https://phone.example.com', '--yes');
    cli('install', 'ios', '--device', '00000000-0000000000000000', '--team', 'A123456789');
    const [phone] = JSON.parse(cli('devices')).devices;
    assert.equal(phone.mode, 'read');
    const a = '00000000-0000000000000000';
    const b = '00000000-0000000000000001';
    const c = '00000000-0000000000000002';
    const record = join(env.GLEAM_CLI_HOME, 'device.json');
    const { bundle, team } = JSON.parse(readFileSync(record, 'utf8'));
    assert.match(bundle, /^dev\.gleam\.personal\.g/);
    // Existing single-device installs must survive adding a tablet.
    writeFileSync(record, JSON.stringify({ bundle, device: a, team }));
    cli('install', 'ios', '--device', b, '--mode', 'control');
    cli('install', 'ios', '--device', c);
    const list = JSON.parse(cli('devices')).devices;
    assert.equal(list.length, 3);
    assert(list.some((d) => d.id === phone.id && d.mode === 'read'));
    assert.equal(list.filter((d) => d.mode === 'control').length, 1);
    assert.deepEqual(JSON.parse(readFileSync(record, 'utf8')).devices, [a, b, c]);
    writeFileSync(
      join(home, 'discovery'),
      JSON.stringify({
        result: {
          devices: [a, b, c].map((udid, i) => ({
            connectionProperties: {
              pairingState: 'paired',
              tunnelState: i === 2 ? 'unavailable' : 'connected',
            },
            deviceProperties: { name: 'Test', osVersionNumber: '26' },
            hardwareProperties: { deviceType: i === 1 ? 'iPad' : 'iPhone', udid },
          })),
        },
      }),
    );
    cli('relay', 'install');
    cli('update');
    cli('update', '--device', b);
    assert.deepEqual(JSON.parse(cli('devices')).devices, list);
    cli('relay', 'remove');
    assert.deepEqual(readFileSync(join(home, 'installed'), 'utf8').trim().split('\n'), [
      a,
      b,
      c,
      a,
      b,
      b,
    ]);
    assert.deepEqual(readFileSync(join(home, 'paired'), 'utf8').trim().split('\n'), [
      bundle,
      bundle,
      bundle,
    ]);
    assert.throws(() => cli('update', '--device', '00000000-0000000000000003'));
    assert.match(readFileSync(join(home, 'service'), 'utf8'), /bootstrap/);
    assert.throws(() => cli('update', '--team', 'OTHER12345'));
  },
);

void test(
  'desktop setup never configures hosting and only successful installs are upgraded',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'gleam-brew-'));
    t.after(() => rmSync(home, { force: true, recursive: true }));
    const env = { GLEAM_CLI_HOME: home, HOME: home, PATH: home };
    const cli = (...args) =>
      execFileSync(process.execPath, [join(import.meta.dirname, '../cli.mjs'), ...args], {
        env,
        stdio: 'pipe',
      });
    assert.throws(
      () => cli('setup', '--mac'),
      /Homebrew is required.*github\.com\/nkzw-tech\/gleam\/releases/,
    );
    writeFileSync(
      join(home, 'brew'),
      '#!/bin/sh\necho "$*" >> "$HOME/log"\nif [ "$1" = install ]; then exit 1; fi\n',
      { mode: 0o700 },
    );
    assert.throws(() => cli('install', 'mac'), /Homebrew could not/);
    assert.throws(() => cli('update'), /Run gleam setup first/);
    writeFileSync(join(home, 'brew'), '#!/bin/sh\necho "$*" >> "$HOME/log"\n');
    cli('setup', '--mac', '--yes');
    cli('update');
    assert.deepEqual(readFileSync(join(home, 'log'), 'utf8').trim().split('\n').slice(-2), [
      'install --cask nkzw-tech/tap/gleam',
      'upgrade --cask nkzw-tech/tap/gleam',
    ]);
    assert.throws(() => cli('setup', '--ios', '--yes'), /Configure a host/);
  },
);
void test(
  'a host-only update refreshes the managed relay without building an iPhone app',
  { skip: process.platform !== 'darwin' },
  (t) => {
    const home = mkdtempSync(join(tmpdir(), 'gleam-relay-only-'));
    t.after(() => rmSync(home, { force: true, recursive: true }));
    const env = {
      GLEAM_CLI_HOME: home,
      GLEAM_VOID_HOME: join(home, 'void'),
      HOME: home,
      PATH: home + ':/usr/bin:/bin',
    };
    writeFileSync(join(home, 'launchctl'), '#!/bin/sh\necho "$1" >> "$HOME/service"\n', {
      mode: 0o700,
    });
    const cli = (...args) =>
      execFileSync(process.execPath, [join(import.meta.dirname, '../cli.mjs'), ...args], {
        env,
        stdio: 'pipe',
      });
    cli('setup', '--host', '--local', '--origin', 'https://gleam.example.org', '--yes');
    cli('update');
    assert.equal(readFileSync(join(home, 'service'), 'utf8').match(/bootstrap/g)?.length, 2);
    cli('relay', 'remove');
    assert.throws(() => cli('relay', 'install', '--remote=-bad'), /trusted SSH/);
    cli('relay', 'install', '--remote', 'example-host');
    cli('update');
    const plist = readFileSync(
      join(home, 'Library/LaunchAgents/tech.nakazawa.gleam.relay.plist'),
      'utf8',
    );
    assert.match(plist, /<key>GLEAM_REMOTE<\/key>\s*<string>example-host<\/string>/);
    cli('relay', 'remove');
    const before = readFileSync(join(home, 'service'), 'utf8');
    cli('update');
    assert.equal(readFileSync(join(home, 'service'), 'utf8'), before);
  },
);
