import { machineId } from '../agent/machines.ts';
import { type Project, ungrouped } from './projects.ts';

const cache = new Map<string, Promise<{ artwork: string; template: boolean } | undefined>>();

async function raster(
  project: Project,
  auto: boolean,
): Promise<{ artwork: string; template: boolean } | undefined> {
  const src = project.icon?.startsWith('data:image/')
    ? project.icon
    : project.icon
      ? (await import('virtual:project-icons')).default[project.icon]
      : auto && project.folders[0]
        ? await window.gleam.icon(project.folders[0])
        : undefined;
  if (!src?.startsWith('data:image/')) {
    return project.icon ? undefined : raster({ ...project, icon: 'Folder' }, false);
  }
  const img = new Image();
  img.src = src;
  await img.decode();
  const canvas = document.createElement('canvas');
  // 18.5pt glyphs at 3x. Keep full-color images within the directory's artwork budget.
  const template = !!project.icon && !project.icon.startsWith('data:image/');
  const size = template ? 56 : 48;
  canvas.width = canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) {
    return;
  }
  const scale = size / Math.max(img.naturalWidth, img.naturalHeight);
  const width = img.naturalWidth * scale;
  const height = img.naturalHeight * scale;
  context.imageSmoothingQuality = 'high';
  context.drawImage(img, (size - width) / 2, (size - height) / 2, width, height);
  return {
    artwork: canvas.toDataURL('image/png').split(',')[1],
    template,
  };
}

export async function shareProjects(
  projects: ReadonlyArray<Project>,
  auto: boolean,
  defaultTint: string,
  signal: AbortSignal,
) {
  if (!(await window.gleam.mobileProjects()) || signal.aborted) {
    return;
  }
  const output = [];
  for (const project of projects) {
    if (signal.aborted) {
      return;
    }
    if (machineId(project.id) || project.id === ungrouped) {
      continue;
    }
    if (project.removed) {
      output.push({ id: project.id, name: project.name, removed: true, template: true });
      continue;
    }
    const { icon, id, name, tint } = project;
    const key = JSON.stringify([icon, project.folders[0], auto]);
    if (!cache.has(key)) {
      cache.set(
        key,
        raster(project, auto).catch(() => undefined),
      );
    }
    const rendered = await cache.get(key);
    output.push({
      ...rendered,
      id,
      local: !project.native,
      name,
      template: rendered?.template ?? true,
      tint: tint ?? defaultTint,
    });
  }
  if (!signal.aborted) {
    await window.gleam.mobileProjects(output);
  }
}
