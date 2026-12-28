import { Button, Popover } from '@nkzw/design';
import { ArrowClockwiseIcon } from '@phosphor-icons/react/ArrowClockwise';
import { ArrowSquareOutIcon } from '@phosphor-icons/react/ArrowSquareOut';
import { BrowserIcon } from '@phosphor-icons/react/Browser';
import { CaretDownIcon } from '@phosphor-icons/react/CaretDown';
import { PlayIcon } from '@phosphor-icons/react/Play';
import { TerminalIcon } from '@phosphor-icons/react/Terminal';
import type { ReactNode } from 'react';
import { Command } from './Activity.tsx';
import './localService.css';

type Action = () => Promise<void>;
type Props = {
  address: Pick<URL, 'port' | 'host' | 'href' | 'pathname' | 'search' | 'hash'>;
  busy?: boolean;
  children?: ReactNode;
  command?: string;
  folder: ReactNode;
  footer?: ReactNode;
  icon?: string;
  live: boolean;
  onIconError?: () => void;
  onOpen: () => void;
  onOpenChange: (value: boolean) => void;
  onRestart: Action;
  onStart?: Action;
  onStop: Action;
  open: boolean;
  owned: boolean;
  setup?: ReactNode;
};
export function ServiceControl({
  address,
  busy,
  children,
  command,
  folder,
  footer,
  icon,
  live,
  onIconError,
  onOpen,
  onOpenChange,
  onRestart,
  onStart,
  onStop,
  open,
  owned,
  setup,
}: Props) {
  const start = !live;
  return (
    <Popover
      align="end"
      className="servicePopup"
      label="Local server"
      onOpenChange={(next) => {
        if (next && start && onStart) {
          void onStart();
          return;
        }
        onOpenChange(next);
      }}
      open={open}
      trigger={
        <button
          aria-label={
            live ? 'Server on port ' + address.port : 'Start server on port ' + address.port
          }
          className="serviceBadge"
          data-start={start}
          disabled={busy && !open}
          type="button"
        >
          {start ? (
            <>
              <PlayIcon size={11} weight="fill" />
              Start
            </>
          ) : (
            <>
              :{address.port}
              <CaretDownIcon size={11} weight="bold" />
            </>
          )}
        </button>
      }
    >
      <div className="serviceChrome">
        <button
          className="serviceAddress"
          disabled={!live}
          onClick={onOpen}
          title={address.href}
          type="button"
        >
          {icon ? (
            <img alt="" height={20} onError={onIconError} src={icon} width={20} />
          ) : (
            <BrowserIcon size={20} />
          )}
          <span>
            {address.host}
            <span>{address.pathname + address.search + address.hash}</span>
          </span>
          <ArrowSquareOutIcon size={15} />
        </button>
      </div>
      <div className="serviceRows">
        {live && !owned ? (
          <span>This server started outside Gleam.</span>
        ) : (
          <>
            <div className="serviceFolder">{folder}</div>
            {setup}
            {command && (
              <div className="serviceCommand">
                <TerminalIcon size={16} />
                <Command text={command} />
              </div>
            )}
          </>
        )}
        {children}
      </div>
      {owned ? (
        <div className="serviceButtons">
          <Button action={onStop} disabled={busy} tone="danger">
            Stop
          </Button>
          <Button action={onRestart} disabled={busy} icon={<ArrowClockwiseIcon />}>
            Restart
          </Button>
        </div>
      ) : footer ? (
        <div className="serviceButtons">{footer}</div>
      ) : null}
    </Popover>
  );
}
