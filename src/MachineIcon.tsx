import { CloudIcon } from '@phosphor-icons/react/Cloud';
import { CubeIcon } from '@phosphor-icons/react/Cube';
import { DatabaseIcon } from '@phosphor-icons/react/Database';
import { DesktopTowerIcon } from '@phosphor-icons/react/DesktopTower';
import { LaptopIcon } from '@phosphor-icons/react/Laptop';
import { MonitorIcon } from '@phosphor-icons/react/Monitor';
import { TerminalWindowIcon } from '@phosphor-icons/react/TerminalWindow';
import type { Route } from './destinations.ts';
const marks = {
  cloud: CloudIcon,
  cube: CubeIcon,
  display: MonitorIcon,
  laptop: LaptopIcon,

  server: DatabaseIcon,
  terminal: TerminalWindowIcon,
  tower: DesktopTowerIcon,
};
export function DeviceIcon({
  device,
  size = 15,
}: {
  device: Pick<Route, 'icon' | 'name'>;
  size?: number;
}) {
  if (device.icon === 'mini') {
    return (
      <svg
        aria-label={device.name}
        className="workspaceIcon"
        fill="none"
        height={size}
        role="img"
        viewBox="0 0 24 24"
        width={size}
      >
        <title>{device.name}</title>
        <g stroke="currentColor" strokeLinecap="round" strokeWidth="1.6">
          <path
            d="M2 11Q2 10 2.5 9.2L5 5.9Q5.7 5 7 5H17Q18.3 5 19 5.9L21.5 9.2Q22 10 22 11"
            fill="currentColor"
            fillOpacity=".25"
          />
          <rect fill="currentColor" fillOpacity=".09" height="8" rx="2.5" width="20" x="2" y="10" />
          <path d="M6 14h1.4m2.6 0h1.4M7 20h10" />
        </g>
        <circle cx="18" cy="14" fill="currentColor" r="1.1" />
      </svg>
    );
  }
  const Icon = marks[device.icon] ?? MonitorIcon;
  return (
    <Icon
      aria-label={device.name}
      className="workspaceIcon"
      role="img"
      size={size}
      weight="duotone"
    >
      <title>{device.name}</title>
    </Icon>
  );
}
