import { initialIcon, machineId, type MachineView } from '../agent/machines.ts';
import type { Model, Usage } from '../agent/protocol.ts';
import { isClaude, selection } from './models.ts';
import type { Project } from './projects.ts';
import type { Workspace } from './workspaceModel.ts';

type Data = Pick<Workspace, 'models' | 'machines' | 'preferences' | 'hostname' | 'offline'>;
export type Route = Pick<MachineView, 'id' | 'name' | 'icon'>;
export function thisMachine({ hostname, preferences }: Data): Route {
  return {
    id: 'local',
    ...(preferences.localMachine ?? {
      icon: initialIcon(hostname || ''),
      name: hostname || 'This computer',
    }),
  };
}
export function owningMachine(machines: Array<MachineView> | undefined, id: string) {
  const key = machineId(id);
  return key ? machines?.find((m) => m.id === key) : undefined;
}
export function unavailable(data: Data, id: string) {
  const agent = isClaude(id) ? 'claude' : 'codex';
  if (!machineId(id)) {
    return data.offline[agent];
  }
  const m = owningMachine(data.machines, id);
  return !m?.online || m.paused || !m.agents.includes(agent);
}
export function includesProject(machine: MachineView, project: Project) {
  return (
    machine.id === machineId(project.id) || Object.values(machine.links ?? {}).includes(project.id)
  );
}
export function targets(
  data: Data,
  project: Project,
  limits?: { claudeUsage?: Usage; usage?: Usage },
) {
  const { preferences: p } = data;
  function options(device: Route, checkout: Project, catalog: Array<Model>, remote?: MachineView) {
    const rows = (['codex', 'claude'] as const).flatMap((agent) => {
      const claude = agent === 'claude';
      const model = selection(
        catalog.filter((m) => isClaude(m.id) === claude),
        claude ? p.claudeModel : p.codexModel,
      );
      if (remote ? !remote.agents.includes(agent) : !model) {
        return [];
      }
      const id = checkout.id + ':' + agent;
      const usage = remote ?? limits;
      const label = claude ? 'Claude' : 'Codex';
      const disabled = !model || (remote ? !remote.online || remote.paused : data.offline[agent]);
      return [
        {
          agent,
          disabled,
          id,
          label,
          model: model?.id,
          project: checkout,
          usage: claude ? usage?.claudeUsage : usage?.usage,
        },
      ];
    });
    return { device, remote, rows };
  }
  const groups = machineId(project.id) ? [] : [options(thisMachine(data), project, data.models)];
  for (const remote of data.machines ?? []) {
    for (const checkout of remote.projects) {
      if (checkout.id === project.id || remote.links?.[checkout.id] === project.id) {
        groups.push(options(remote, { ...checkout, native: true }, remote.models, remote));
      }
    }
  }
  return groups;
}
