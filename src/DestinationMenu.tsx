import { DropdownMenu } from '@nkzw/design';
import { Fragment } from 'react';
import { targets } from './destinations.ts';
import { DeviceIcon } from './MachineIcon.tsx';
import { attempt, useLimits, useWorkspace, type Project } from './state.ts';

export function DestinationMenu({
  anchor,
  close,
  project,
  start,
}: {
  anchor: DOMRect;
  close: () => void;
  project: Project;
  start: (p: Project, model?: string) => void;
}) {
  const groups = targets(useWorkspace(), project, useLimits());
  return (
    <DropdownMenu
      anchor={anchor}
      className="destinationMenu"
      label={'New chat in ' + project.name}
      onClose={close}
    >
      {groups.map(({ device, remote, rows }) => (
        <Fragment key={device.id}>
          <div className="destinationTitle">
            <DeviceIcon device={device} />
            <strong>{device.name}</strong>
            {remote && !remote.online && <small>{remote.paused ? 'Paused' : 'Offline'}</small>}
          </div>
          {remote && !remote.online && !remote.paused && (
            <DropdownMenu.Item
              onClick={() => {
                close();
                attempt(window.gleam.machines({ id: device.id, type: 'wake' }));
              }}
            >
              Reconnect to {device.name}
            </DropdownMenu.Item>
          )}
          {rows.map((row) => {
            const remaining = [row.usage?.primary, row.usage?.secondary].flatMap((v) =>
              v ? [v.remaining] : [],
            );
            return (
              <DropdownMenu.Item
                disabled={row.disabled}
                key={row.id}
                onClick={() => {
                  close();
                  start(row.project, row.model);
                }}
              >
                <span className="agentMark" data-agent={row.agent} />
                <span className="destinationName">{row.label}</span>
                {!!remaining.length && <small>{Math.min(...remaining)}%</small>}
              </DropdownMenu.Item>
            );
          })}
        </Fragment>
      ))}
    </DropdownMenu>
  );
}
