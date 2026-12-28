import { Button, Select } from '@nkzw/design';
import { useEffect, useState, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { Recipe, ServiceInfo, ServiceRequest } from '../electron/services.ts';
import { Command } from './Activity.tsx';
import { FolderPath } from './FilePreview.tsx';
import { ServiceControl } from './ServiceControl.tsx';
import { attempt } from './state.ts';

const changes = new EventTarget();
const checks = new Map<string, Promise<ServiceInfo>>();
function status(cwd: string, url: string, key: string) {
  let check = checks.get(key);
  if (!check) {
    check = window.gleam.service({ action: 'status', cwd, url }).finally(() => checks.delete(key));
    checks.set(key, check);
  }
  return check;
}
type Props = { anchor: HTMLAnchorElement; cwd: string; script?: string };
export function LocalService({ anchor, cwd, script }: Props) {
  const [host] = useState(() => document.createElement('span'));
  useLayoutEffect(() => {
    anchor.after(host);
    return () => host.remove();
  }, [anchor, host]);
  return createPortal(
    <Service anchor={anchor} cwd={cwd} key={cwd + anchor.href} script={script} />,
    host,
  );
}
function Service({ anchor, cwd, script }: Props) {
  const url = anchor.href;
  const key = JSON.stringify([cwd, anchor.origin]);
  const [info, set] = useState<ServiceInfo>();
  const [editing, edit] = useState(false);
  const [open, show] = useState(false);
  const [busy, lock] = useState(false);
  const [error, fail] = useState('');
  const [icon, logo] = useState<string>();
  const [options, list] = useState<Array<Recipe>>();
  const [index, select] = useState(0);
  const [folder, choose] = useState(cwd);
  const revision = useRef(0);
  useEffect(() => {
    let visible = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = () => {
      clearTimeout(timer);
      if (!visible || document.hidden || busy) {
        return;
      }
      const stamp = ++revision.current;
      void status(cwd, url, key)
        .then((next) => {
          if (stamp === revision.current) {
            set(next);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (stamp === revision.current && visible) {
            timer = setTimeout(refresh, 15_000);
          }
        });
    };
    const observer = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      refresh();
    });
    observer.observe(anchor);
    changes.addEventListener(key, refresh);
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      visible = false;
      clearTimeout(timer);
      observer.disconnect();
      changes.removeEventListener(key, refresh);
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [anchor, cwd, key, url, busy]);
  const live = info?.live;
  const saved = info?.recipe;
  const setup = open && !live && (!saved || editing);
  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    if (setup) {
      void window.gleam
        .service({ action: 'setup', cwd, folder, url })
        .then((r) => {
          if (!cancelled) {
            const choices = r.options ?? [];
            select(
              Math.max(
                0,
                choices.findIndex((option) => option.script === script),
              ),
            );
            list(choices);
          }
        })
        .catch(() => {
          if (!cancelled) {
            fail('Could not read project scripts.');
          }
        });
    } else if (live) {
      void window.gleam
        .service({ action: 'icon', cwd, url })
        .then((r) => r.icon ?? window.gleam.icon(saved?.folder ?? cwd))
        .then((src) => {
          if (!cancelled) {
            logo(src ?? undefined);
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [cwd, folder, live, open, saved?.folder, script, setup, url]);
  async function run(action: ServiceRequest['action'], recipe?: Recipe) {
    if (busy) {
      return;
    }
    lock(true);
    revision.current++;
    fail('');
    try {
      const next = await window.gleam.service({ action, cwd, recipe, url });
      set(next);
      edit(false);
      changes.dispatchEvent(new Event(key));
      if (action !== 'restart') {
        show(false);
      }
      if (action === 'start') {
        attempt(window.gleam.open(url));
      }
    } catch (error_) {
      fail(String(error_).split('Error: ').at(-1) ?? 'Could not update the server.');
      show(true);
    } finally {
      lock(false);
    }
  }
  const selected = setup ? options?.[index] : saved;
  if (!info) {
    return <span aria-hidden className="servicePlaceholder" />;
  }
  return (
    <ServiceControl
      address={anchor}
      busy={busy}
      command={selected?.command}
      folder={<FolderPath close={() => show(false)} compact path={selected?.folder ?? folder} />}
      footer={
        setup && selected ? (
          <Button action={() => run('start', selected)}>Remember and start</Button>
        ) : null
      }
      icon={icon}
      live={info.live}
      onIconError={() => logo(undefined)}
      onOpen={() => attempt(window.gleam.open(url))}
      onOpenChange={(next) => {
        if (!next) {
          edit(false);
          fail('');
        }
        show(next);
      }}
      onRestart={() => run('restart')}
      onStart={saved && !error ? () => run('start') : undefined}
      onStop={() => run('stop')}
      open={open}
      owned={info.owned}
      setup={
        setup && (
          <>
            <Button
              action={async () => {
                const [path] = await window.gleam.folder();
                if (path) {
                  list(undefined);
                  select(0);
                  choose(path);
                }
              }}
              size="small"
              variant="quiet"
            >
              Choose folder
            </Button>
            {options && options.length > 1 && (
              <Select
                aria-label="Project script"
                onChange={(v) => select(Number(v))}
                value={String(index)}
              >
                {options.map((r, i) => (
                  <option key={r.script} value={String(i)}>
                    {r.script}
                  </option>
                ))}
              </Select>
            )}
            {options?.length === 0 && (
              <span>
                No server script here. Choose the folder containing the preview’s package.json.
              </span>
            )}
          </>
        )
      }
    >
      {setup && selected && <Command text={selected.source} />}
      {error && <span role="alert">{error}</span>}
      {error && !live && saved && !setup && (
        <Button
          onClick={() => {
            choose(saved.folder);
            list(undefined);
            select(0);
            edit(true);
          }}
        >
          Change script
        </Button>
      )}
    </ServiceControl>
  );
}
