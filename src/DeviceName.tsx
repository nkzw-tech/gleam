import { TextField } from '@nkzw/design';
import { useState } from 'react';

export function DeviceName({
  label,
  name,
  onSave,
}: {
  label: string;
  name: string;
  onSave: (name: string) => void;
}) {
  const [draft, rename] = useState<string>();
  return (
    <TextField
      aria-label={label}
      maxLength={80}
      onBlur={(event) => {
        const next = event.currentTarget.value.trim();
        if (next && next !== name) {
          onSave(next);
        }
        rename(undefined);
      }}
      onChange={(event) => rename(event.target.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) {
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          event.currentTarget.value = name;
          event.currentTarget.blur();
        } else if (event.key === 'Enter') {
          event.currentTarget.blur();
        }
      }}
      value={draft ?? name}
    />
  );
}
