import { Dialog, Progress, Button, accents, DropdownMenu } from '@nkzw/design';
import { ArchiveIcon } from '@phosphor-icons/react/Archive';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { EnvelopeSimpleIcon } from '@phosphor-icons/react/EnvelopeSimple';
import { EnvelopeSimpleOpenIcon } from '@phosphor-icons/react/EnvelopeSimpleOpen';
import { FoldersIcon } from '@phosphor-icons/react/Folders';
import { GitBranchIcon } from '@phosphor-icons/react/GitBranch';
import { PencilSimpleIcon } from '@phosphor-icons/react/PencilSimple';
import { TrashIcon } from '@phosphor-icons/react/Trash';
import { useState } from 'react';
import type { ReactElement } from 'react';
import type { ContextUse } from '../agent/protocol.ts';
import type { Route } from './destinations.ts';
import { DeviceIcon } from './MachineIcon.tsx';
import { shortcutLabel, type Keymap } from './shortcuts.ts';
export function Icon({
  className = '',
  disabled,
  icon,
  label,
  onClick,
  title = label,
}: {
  className?: string;
  disabled?: boolean;
  icon: ReactElement;
  label: string;
  onClick: () => void;
  title?: string;
}) {
  return (
    <Button
      aria-label={label}
      className={'ic ' + className}
      disabled={disabled}
      icon={icon}
      iconOnly
      onClick={onClick}
      title={title}
      variant="quiet"
    />
  );
}
export function Swatches({
  label,
  onChange,
  value,
}: {
  label: string;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <div aria-label={label} className="swatches" role="group">
      {accents.map((color) => (
        <button
          aria-label={color}
          aria-pressed={value === color}
          data-nkzw-accent={color}
          key={color}
          onClick={() => onChange(color)}
          title={color}
          type="button"
        />
      ))}
    </div>
  );
}
export function chatItems(unread: boolean, shortcuts?: Keymap) {
  return [
    unread
      ? { icon: <EnvelopeSimpleOpenIcon />, label: 'Mark as read', value: 'read' }
      : { icon: <EnvelopeSimpleIcon />, label: 'Mark as unread', value: 'unread' },
    {
      icon: <PencilSimpleIcon />,
      label: 'Rename chat',
      shortcut: shortcuts && shortcutLabel(shortcuts, 'rename'),
      value: 'rename',
    },
    { icon: <FoldersIcon />, label: 'Move to project', value: 'move' },
    {
      icon: <GitBranchIcon />,
      label: 'Branch chat',
      shortcut: shortcuts && shortcutLabel(shortcuts, 'branch'),
      value: 'branch',
    },
    { icon: <ArchiveIcon />, label: 'Archive chat', separatorBefore: true, value: 'archive' },
    { icon: <TrashIcon />, label: 'Delete chat', tone: 'danger' as const, value: 'delete' },
  ];
}
export function Title({
  action,
  context,
  device,
  name,
  shortcuts,
  unread,
}: {
  action: (key: string) => void;
  context?: ContextUse;
  device?: Route;
  name: string;
  shortcuts: Keymap;
  unread: boolean;
}) {
  const [details, setDetails] = useState(false);
  return (
    <>
      {context && (
        <Dialog onOpenChange={setDetails} open={details} title="Chat context">
          {context.window && (
            <Progress label="Model window" max={context.window} value={context.input} />
          )}
          <dl className="contextCounts">
            {[
              ['Latest input', context.input],
              ['Latest output', context.output],
              ['Total across turns', context.total],
            ].map(([label, n]) => (
              <div className="row" key={label}>
                <dt>{label}</dt>
                <i />
                <dd>{n.toLocaleString()}</dd>
              </div>
            ))}
          </dl>
        </Dialog>
      )}
      <DropdownMenu
        action={(key) => {
          if (key === 'context') {
            setDetails(true);
          } else {
            action(key);
          }
        }}
        className="chatActions"
        items={[
          ...(context
            ? [
                {
                  label:
                    'Context' +
                    (context.window
                      ? ' · ' + Math.round((100 * context.input) / context.window) + '% used'
                      : ''),
                  value: 'context',
                },
              ]
            : []),
          ...chatItems(unread, shortcuts),
        ]}
        label="Chat actions"
        trigger={
          <button className="chatTitle flat" title={name} type="button">
            {device && <DeviceIcon device={device} size={17} />}
            <strong>{name}</strong>
            <CaretDownIcon size={12} weight="bold" />
          </button>
        }
      />
    </>
  );
}
