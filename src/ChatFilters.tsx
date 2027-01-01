import { Menu } from '@base-ui/react/menu';
import { DropdownMenu } from '@nkzw/design';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { FunnelIcon } from '@phosphor-icons/react/Funnel';
import { useState } from 'react';
import type { Route } from './destinations.ts';
import { DeviceIcon } from './MachineIcon.tsx';
import { isUnread, type ChatSummary } from './state.ts';

const labels = {
  all: 'All chats',
  drafts: 'Drafts',
  reviews: 'Reviews',
  unread: 'Unread',
  unsent: 'Unsent',
};
export type ChatFilter = keyof typeof labels;
const options: Array<ChatFilter> = ['all', 'unread', 'reviews', 'drafts', 'unsent'];
export function matchesFilter(chat: ChatSummary, kind: ChatFilter) {
  switch (kind) {
    case 'all':
      return true;
    case 'unread':
      return isUnread(chat);
    case 'reviews':
      return !!chat.mockups?.length;
    case 'drafts':
      return !!chat.hasDraft;
    case 'unsent':
      return !!(chat.recover.length || chat.queue.length);
  }
}
function Check() {
  return (
    <Menu.RadioItemIndicator className="nkzw-menu-check">
      <CheckIcon aria-hidden size={14} weight="bold" />
    </Menu.RadioItemIndicator>
  );
}
export function ChatFilters({
  chats,
  device,
  devices,
  kind,
  onDevice,
  onKind,
  shortcut,
}: {
  chats: ReadonlyArray<{ chat: ChatSummary }>;
  device?: Route;
  devices: ReadonlyArray<Route>;
  kind: ChatFilter;
  onDevice: (id: string) => void;
  onKind: (kind: ChatFilter) => void;
  shortcut?: string;
}) {
  const [open, setOpen] = useState(false);
  const multi = devices.length > 1;
  const active = kind !== 'all' || !!device;
  const unread = open
    ? chats.reduce((count, { chat }) => count + Number(isUnread(chat)), 0)
    : Number(chats.some(({ chat }) => isUnread(chat)));
  return (
    <DropdownMenu
      align="end"
      className="chatFilterMenu"
      label="Filter chats"
      onOpenChange={setOpen}
      open={open}
      trigger={
        <button
          aria-description={
            labels[kind] +
            ', ' +
            (device?.name ?? 'All workspaces') +
            ', ' +
            (open ? unread + ' unread' : unread ? 'Unread chats' : 'No unread chats')
          }
          aria-label="Filter chats"
          className="machineFilter flat"
          data-filtered={active}
          title={[labels[kind], device?.name, shortcut && 'Search ' + shortcut]
            .filter(Boolean)
            .join(' · ')}
          type="button"
        >
          {device ? (
            <DeviceIcon device={device} />
          ) : (
            <FunnelIcon size={16} weight={active ? 'fill' : 'regular'} />
          )}
          {unread > 0 && <span className="unreadDot nkzw-round" />}
        </button>
      }
    >
      {multi && <div className="filterHeading">Chats</div>}
      <Menu.RadioGroup aria-label="Chats" onValueChange={onKind} value={kind}>
        {options.map((k) => (
          <Menu.RadioItem className="nkzw-menu-item" closeOnClick={!multi} key={k} value={k}>
            {labels[k]}{' '}
            <small>
              {k === 'unread'
                ? unread
                : open &&
                  chats.reduce((count, { chat }) => count + Number(matchesFilter(chat, k)), 0)}
            </small>
            <Check />
          </Menu.RadioItem>
        ))}
      </Menu.RadioGroup>
      {multi && (
        <>
          <Menu.Separator className="nkzw-menu-separator" />
          <div className="filterHeading">Workspace</div>
          <Menu.RadioGroup aria-label="Workspace" onValueChange={onDevice} value={device?.id ?? ''}>
            <Menu.RadioItem className="nkzw-menu-item" closeOnClick={false} value="">
              All workspaces
              <Check />
            </Menu.RadioItem>
            {devices.map((d) => (
              <Menu.RadioItem
                className="nkzw-menu-item"
                closeOnClick={false}
                key={d.id}
                value={d.id}
              >
                <DeviceIcon device={d} />
                <span>{d.name}</span>
                <Check />
              </Menu.RadioItem>
            ))}
          </Menu.RadioGroup>
        </>
      )}
    </DropdownMenu>
  );
}
