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
  canvas.width = canvas.height = 48;
  const context = canvas.getContext('2d');
  if (!context) {
    return;
  }
  context.drawImage(img, 0, 0, 48, 48);
  return {
    artwork: canvas.toDataURL('image/png').split(',')[1],
    template: !!project.icon && !project.icon.startsWith('data:image/'),
  };
}

export async function shareProjects(
  projects: ReadonlyArray<Project>,
  auto: boolean,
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
    if (project.id === ungrouped) {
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
      tint,
    });
  }
  if (!signal.aborted) {
    await window.gleam.mobileProjects(output);
  }
}
