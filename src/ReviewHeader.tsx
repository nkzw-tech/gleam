import { ArrowLeftIcon } from '@phosphor-icons/react/ArrowLeft';
import { XIcon } from '@phosphor-icons/react/X';
import type { ReactNode } from 'react';
import { Icon } from './UI.tsx';

export function ReviewHeader({ back, children }: { back: () => void; children: ReactNode }) {
  return (
    <div className="row reviewHead">
      <button aria-label="Back to chat" className="flat backChat" onClick={back} type="button">
        <ArrowLeftIcon />
        Chat
      </button>
      {children}
      <Icon icon={<XIcon />} label="Close review" onClick={back} />
    </div>
  );
}
