import { mkdir, writeFile } from 'node:fs/promises';
// Regenerate the iOS template images whenever the desktop workspace marks change.
import { build } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { machineIcons } from '../agent/machines.ts';

const result = await build({
  bundle: true,
  entryPoints: ['src/MachineIcon.tsx'],
  external: ['react'],
  format: 'esm',
  jsx: 'automatic',
  platform: 'node',
  write: false,
});
const { DeviceIcon } = await import(
  'data:text/javascript;base64,' +
    Buffer.from(
      result.outputFiles[0].text
        .replaceAll('"react"', JSON.stringify(import.meta.resolve('react')))
        .replaceAll(
          '"react/jsx-runtime"',
          JSON.stringify(import.meta.resolve('react/jsx-runtime')),
        ),
    ).toString('base64')
);
for (const icon of machineIcons) {
  const svg = renderToStaticMarkup(
    createElement(DeviceIcon, { device: { icon, name: icon }, size: 18 }),
  )
    .replace(
      /<svg[^>]+viewBox="([^"]+)"[^>]*>/,
      '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" fill="' +
        (icon === 'mini' ? 'none' : '#000') +
        '" viewBox="$1">',
    )
    .replace(/<title>.*?<\/title>/, '')
    .replaceAll('currentColor', '#000');
  const directory = 'ios/Gleam/Assets.xcassets/Workspace-' + icon + '.imageset';
  await mkdir(directory, { recursive: true });
  await writeFile(directory + '/icon.svg', svg + '\n');
  await writeFile(
    directory + '/Contents.json',
    JSON.stringify(
      {
        images: [{ filename: 'icon.svg', idiom: 'universal' }],
        info: { author: 'xcode', version: 1 },
        properties: {
          'preserves-vector-representation': true,
          'template-rendering-intent': 'template',
        },
      },
      null,
      2,
    ) + '\n',
  );
}
