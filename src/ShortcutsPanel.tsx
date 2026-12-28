import { Button } from '@nkzw/design';
import { BackspaceIcon } from '@phosphor-icons/react/Backspace';
import { CheckIcon } from '@phosphor-icons/react/Check';
import { PencilSimpleIcon } from '@phosphor-icons/react/PencilSimple';
import { XIcon } from '@phosphor-icons/react/X';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import {
  formatActiveModifiers,
  formatShortcut,
  recordKeyCombo,
  binding,
  bindings,
  parseBinding,
  type Keymap,
  type Shortcut,
} from './shortcuts.ts';
import { settings } from './state.ts';
import './shortcuts.css';

export function Shortcuts({ map }: { map: Keymap }) {
  return (
    <div className="shortcutList">
      {(Object.keys(bindings) as Array<Shortcut>).map((key) => (
        <ShortcutRecorder
          key={key}
          label={bindings[key][0]}
          onCommit={(raw) => {
            const result = parseBinding(raw, key, map);
            if (result.error) {
              return result.error;
            }
            settings({ shortcuts: { ...map, [key]: result.value } });
          }}
          value={binding(map, key)}
        />
      ))}
    </div>
  );
}

function Keycaps({ value }: { value: string }) {
  if (!value) {
    return <span className="shortcut-muted">Unassigned</span>;
  }
  return (
    <span className="key-combo">
      {value.split('+').map((part, position) => (
        <kbd key={position}>{formatShortcut(part)}</kbd>
      ))}
    </span>
  );
}

function ShortcutRecorder({
  label,
  onCommit,
  value,
}: {
  label: string;
  onCommit: (value: string) => string | undefined;
  value: string;
}) {
  const id = useId();
  const [error, fail] = useState<string>();
  const [mode, setMode] = useState<'record' | 'type' | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const [modifiers, setModifiers] = useState('');
  const previewValue = modifiers || draft;
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const preview = useRef<HTMLSpanElement>(null);
  const restoreFocus = useRef(false);

  useLayoutEffect(() => {
    if (mode === 'record') {
      preview.current?.focus();
    } else if (mode === 'type') {
      input.current?.focus();
      input.current?.select();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      trigger.current?.focus({ preventScroll: true });
    }
  }, [mode]);

  const start = (next: 'record' | 'type') => {
    setDraft(next === 'type' ? value : null);
    setModifiers('');
    fail(undefined);
    setMode(next);
  };

  const finish = (apply: boolean) => {
    if (apply && draft != null) {
      const issue = onCommit(draft);
      if (issue) {
        fail(issue);
        return;
      }
    }
    restoreFocus.current = true;
    setMode(null);
  };

  return (
    <div className="shortcut-row">
      <div>
        <label htmlFor={id}>{label}</label>
        {mode && error && <div role="alert">{error}</div>}
      </div>
      {mode ? (
        <div
          className="shortcut-field"
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) {
              setMode(null);
            }
          }}
          onKeyDown={(event) => {
            const unmodified = !event.altKey && !event.ctrlKey && !event.metaKey;
            if (unmodified && !event.shiftKey && event.key === 'Escape') {
              event.preventDefault();
              event.stopPropagation();
              finish(false);
              return;
            }
            if (
              event.target === input.current &&
              event.key === 'Enter' &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              finish(true);
              return;
            }
            if (event.target !== preview.current || (unmodified && event.key === 'Tab')) {
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            if (!event.repeat) {
              const combo = recordKeyCombo(event);
              if (combo) {
                fail(undefined);
                setDraft(combo);
              }
              setModifiers(combo ? '' : formatActiveModifiers(event));
            }
          }}
        >
          {mode === 'type' ? (
            <input
              id={id}
              onChange={(event) => {
                fail(undefined);
                setDraft(event.target.value);
              }}
              ref={input}
              spellCheck={false}
              value={draft ?? ''}
            />
          ) : (
            <span
              aria-label={`Recording shortcut for ${label}`}
              aria-live="polite"
              className="shortcut-preview"
              id={id}
              onBlur={() => setModifiers('')}
              onKeyUp={(event) => {
                // Once a chord is complete, releasing its keys must not restart the preview.
                if (modifiers) {
                  setModifiers(formatActiveModifiers(event));
                }
              }}
              ref={preview}
              role="status"
              tabIndex={0}
            >
              {previewValue == null ? 'Press keys…' : <Keycaps value={previewValue} />}
            </span>
          )}
          <span className="shortcut-actions" onMouseDown={(event) => event.preventDefault()}>
            <Button
              aria-label="Clear shortcut"
              icon={<BackspaceIcon size={15} weight="bold" />}
              iconOnly
              onClick={() => {
                setDraft('');
                setModifiers('');
                (preview.current ?? input.current)?.focus();
              }}
              title="Clear shortcut"
              variant="quiet"
            />
            <Button
              aria-label="Cancel recording"
              icon={<XIcon size={15} weight="bold" />}
              iconOnly
              onClick={() => finish(false)}
              title="Cancel"
              variant="quiet"
            />
            <Button
              aria-label="Confirm shortcut"
              className="shortcut-apply"
              disabled={draft == null}
              icon={<CheckIcon size={15} weight="bold" />}
              iconOnly
              onClick={() => finish(true)}
              title="Apply"
              variant="quiet"
            />
          </span>
        </div>
      ) : (
        <div className="shortcut-display">
          <Button
            aria-label={`Type shortcut for ${label}`}
            className="shortcut-type"
            icon={<PencilSimpleIcon size={15} weight="bold" />}
            iconOnly
            onClick={() => start('type')}
            title="Type shortcut"
            variant="quiet"
          />
          <button
            aria-describedby={id + '-keys'}
            aria-label={`Record shortcut for ${label}`}
            className="shortcut-binding"
            id={id}
            onClick={() => start('record')}
            ref={trigger}
            title="Record shortcut"
            type="button"
          >
            <span id={id + '-keys'}>
              <Keycaps value={value} />
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
