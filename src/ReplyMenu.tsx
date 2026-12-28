import { DropdownMenu } from '@nkzw/design';
import { AtIcon } from '@phosphor-icons/react/At';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { CopyIcon } from '@phosphor-icons/react/Copy';
import { DotsThreeIcon } from '@phosphor-icons/react/DotsThree';
import { GitBranchIcon } from '@phosphor-icons/react/GitBranch';
import { useEffect, useState, type PointerEvent } from 'react';
import { reportError } from './state.ts';

export function trackReplyProximity({
  clientX,
  clientY,
  currentTarget,
}: PointerEvent<HTMLDivElement>) {
  const button = currentTarget.querySelector<HTMLButtonElement>(':scope > .replyMenu');
  if (!button) {
    return;
  }
  const { height, left, top, width } = button.getBoundingClientRect();
  const distance = Math.hypot(clientX - left - width / 2, clientY - top - height / 2);
  // Stay fully visible inside the target and ease out over the next 220px.
  const t = Math.min(1, Math.max(0, 1 - (distance - 20) / 220));
  button.style.setProperty('--reply-opacity', String(0.17 + 0.83 * t * t * (3 - 2 * t)));
}

export function ReplyMenu({
  onAsk,
  onBranch,
  text,
}: {
  onAsk: () => void;
  onBranch?: () => void;
  text: string;
}) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (copied) {
      const timer = setTimeout(() => setCopied(false), 1300);
      return () => clearTimeout(timer);
    }
  }, [copied]);
  return (
    <DropdownMenu
      action={async (action) => {
        if (action === 'branch') {
          onBranch?.();
          return;
        }
        if (action === 'ask') {
          onAsk();
          return;
        }
        try {
          await navigator.clipboard.writeText(text);
          setCopied(true);
        } catch (error) {
          reportError(error);
        }
      }}
      items={[
        { icon: <CopyIcon />, label: 'Copy as Markdown', value: 'copy' },
        {
          disabled: !onBranch,
          icon: <GitBranchIcon />,
          label: 'Branch from here',
          value: 'branch',
        },
        { icon: <AtIcon />, label: 'Ask about this', value: 'ask' },
      ]}
      label="Reply actions"
      trigger={
        <button
          aria-label={copied ? 'Copied' : 'Reply actions'}
          className="flat replyMenu"
          data-copied={copied}
          type="button"
        >
          {copied ? <CheckIcon size={16} /> : <DotsThreeIcon size={18} weight="bold" />}
        </button>
      }
    />
  );
}
