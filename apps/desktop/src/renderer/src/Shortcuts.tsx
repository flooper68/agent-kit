import { RotateCcw, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import {
  COMMANDS,
  GROUPS,
  groupOf,
  keysOfAll,
  keysText,
  shortcutProblem,
  type Shortcuts,
} from '../../commands.ts';
import { fold } from '@agent-kit/protocol';
import type { Client } from './client.ts';
import { useAttempt } from './hooks.ts';
import { setOwnKeys } from './keys.ts';
import { Marked } from './Search.tsx';
import { Button } from './ui.tsx';
import { listOf } from './words.ts';

// The person's own keys for the commands. They are a setting of every machine,
// so all apps have the same ones. The app keeps the last ones too.

const SAVED = 'shortcuts';
/** Approve, Decline and Send are no commands, so they are not in the list. */
const LISTED = COMMANDS;
const WAIT_MS = 5_000;

/** The newest on the machines that answer. Undefined when none can keep them. */
export function newestShortcuts(clients: Client[]) {
  let newest: Shortcuts | null | undefined;
  for (const client of clients) {
    if (client.state !== 'online') continue;
    const own = client.machine?.settings.shortcuts;
    if (own === undefined) continue;
    if (!newest || (own && own.at > newest.at)) newest = own ?? newest ?? null;
  }
  return newest;
}

/** Puts the newest keys to work, and on every machine that has others. */
export function useShortcuts(clients: Client[]) {
  const newest = newestShortcuts(clients);
  const own =
    newest === undefined
      ? (JSON.parse(localStorage.getItem(SAVED) ?? '{}') as Shortcuts['keys'])
      : (newest?.keys ?? {});
  // Now, so that this drawing of the window already shows them.
  setOwnKeys(own);
  const text = JSON.stringify(own);
  useEffect(() => {
    localStorage.setItem(SAVED, text);
    window.desktop.setShortcuts(JSON.parse(text) as Shortcuts['keys']);
  }, [text]);
  const behind = clients.filter(
    (c) =>
      newest &&
      c.state === 'online' &&
      c.machine?.settings.shortcuts !== undefined &&
      c.machine.settings.shortcuts?.at !== newest.at
  );
  const names = behind.map((c) => c.connection.id).join();
  useEffect(
    () => {
      for (const client of behind)
        void client.set({ shortcuts: newest }).catch(() => {});
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once for each that differs
    [names, newest?.at]
  );
}

const MAC = () => window.desktop.platform === 'darwin';

/** Electron's words for what was pressed. Null while only modifiers are down. */
function pressed(e: KeyboardEvent, layout: Map<string, string> | null) {
  const { code } = e;
  let key: string | null = null;
  if (/^Key[A-Z]$/.test(code))
    key = (layout?.get(code) ?? code.slice(3)).toUpperCase();
  else if (/^Digit\d$/.test(code)) key = code.slice(5);
  else if (/^F\d{1,2}$/.test(code)) key = code;
  else if (code.startsWith('Arrow')) key = code.slice(5);
  else if (!/^(Shift|Control|Alt|Meta|OS)/.test(code))
    key = layout?.get(code) ?? (e.key.length === 1 ? e.key : null);
  if (!key) return null;
  if (key === '+') key = 'Plus';
  const mods = [
    MAC() && e.ctrlKey && 'Ctrl',
    e.altKey && 'Alt',
    e.shiftKey && 'Shift',
    (MAC() ? e.metaKey : e.ctrlKey) && 'CmdOrCtrl',
  ].filter(Boolean);
  return [...mods, key].join('+');
}

interface Refused {
  keys: string;
  problem: string;
  usedBy?: string;
}

export function ShortcutsSection({ clients }: { clients: Client[] }) {
  const attempt = useAttempt();
  const newest = newestShortcuts(clients);
  const own = newest?.keys ?? {};
  const all = keysOfAll(own);
  const [query, setQuery] = useState('');
  const [waiting, setWaiting] = useState<string | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
  const [silent, setSilent] = useState(false);
  const layout = useRef<Map<string, string> | null>(null);
  const online = clients.filter((c) => c.state === 'online');
  const canChange = newest !== undefined;

  const save = async (keys: Shortcuts['keys']) => {
    const next = {
      at: Math.max(Date.now(), (newest?.at ?? 0) + 1),
      keys,
    };
    for (const client of clients)
      await attempt(client.set({ shortcuts: next }));
  };
  const give = (
    id: string,
    value: string | null,
    also: Shortcuts['keys'] = {}
  ) => {
    const rest = { ...own, ...also };
    delete rest[id];
    // The default again is no change.
    if (value && keysOfAll(rest)[id] === value) return save(rest);
    return save({ ...rest, [id]: value });
  };
  const stop = () => {
    setWaiting(null);
    setRefused(null);
    setSilent(false);
  };

  useEffect(() => {
    if (!waiting) return;
    window.desktop.recordKeys(true);
    const nav = navigator as Navigator & {
      keyboard?: { getLayoutMap(): Promise<Map<string, string>> };
    };
    void nav.keyboard
      ?.getLayoutMap()
      .then((map) => (layout.current = map))
      .catch(() => {});
    const timer = setTimeout(() => setSilent(true), WAIT_MS);
    const down = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(timer);
      setSilent(false);
      const alone = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (e.key === 'Escape' && alone) return stop();
      if (e.key === 'Backspace' && alone) {
        stop();
        return void give(waiting, null);
      }
      const keys = pressed(e, layout.current);
      if (!keys) return;
      const problem = shortcutProblem(waiting, keys, own);
      if (problem) return setRefused({ keys, ...problem });
      stop();
      void give(waiting, keys);
    };
    const away = () => stop();
    window.addEventListener('keydown', down, true);
    window.addEventListener('blur', away);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('blur', away);
      window.desktop.recordKeys(false);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one recording at a time
  }, [waiting]);

  const words = fold(query.trim());
  const shown = LISTED.filter((c) => fold(c.label).includes(words));
  const away = clients.filter((c) => c.state !== 'online').map((c) => c.name);
  const older = online
    .filter((c) => c.machine?.settings.shortcuts === undefined)
    .map((c) => c.name);
  return (
    <div className="flex flex-col gap-4">
      <label className="field flex items-center gap-2">
        <Search
          size={14}
          strokeWidth={1.75}
          className="text-muted-foreground"
        />
        <input
          className="min-w-0 flex-1 bg-transparent outline-none"
          placeholder="Search commands"
          aria-label="Search commands"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      </label>
      {GROUPS.map((group) => {
        const rows = shown.filter((c) => groupOf(c.id) === group);
        if (!rows.length) return null;
        return (
          <section key={group} className="flex flex-col gap-1.5">
            <h3 className="px-1 text-xs text-muted-foreground">{group}</h3>
            <ul className="card" aria-label={group}>
              {rows.map(({ id, label }) => {
                const changed = Object.hasOwn(own, id);
                const now = waiting === id;
                const bad = now && refused;
                return (
                  <li
                    key={id}
                    className="flex flex-col border-t px-3.5 py-[7px] first:border-t-0"
                  >
                    <div className="flex min-h-[24px] items-center gap-2.5">
                      <span className="min-w-0 flex-1 truncate">
                        <Marked text={label.replace(/…$/, '')} words={words} />
                      </span>
                      {changed && !now && (
                        <>
                          <span
                            className="size-1.5 rounded-full bg-info"
                            aria-label="Changed"
                          />
                          <Button
                            small
                            kind="quiet"
                            disabled={!canChange}
                            onClick={() => {
                              const keys = { ...own };
                              delete keys[id];
                              void save(keys);
                            }}
                          >
                            Reset
                          </Button>
                        </>
                      )}
                      <button
                        type="button"
                        aria-label={`Keys of ${label.replace(/…$/, '')}`}
                        disabled={!canChange}
                        data-waiting={now || undefined}
                        className={`keys-button ${bad ? 'border-destructive text-destructive-text' : ''}`}
                        onClick={() => {
                          stop();
                          setWaiting(id);
                        }}
                      >
                        {bad
                          ? keysText(refused.keys)
                          : now
                            ? 'Press the keys'
                            : (keysText(all[id]) ?? (
                                <span className="text-muted-foreground">
                                  None
                                </span>
                              ))}
                      </button>
                    </div>
                    {now && !bad && (
                      <span className="text-xs text-muted-foreground">
                        {silent
                          ? 'Nothing arrived. The system may use these keys.'
                          : 'esc leaves it as it was, ⌫ takes the key away'}
                      </span>
                    )}
                    {bad && (
                      <div className="flex items-center gap-2.5 pt-1">
                        <span
                          role="alert"
                          className="flex-1 text-xs text-destructive-text"
                        >
                          {refused.problem}
                        </span>
                        {refused.usedBy && (
                          <Button
                            small
                            kind="second"
                            onClick={() => {
                              const { keys, usedBy } = refused;
                              stop();
                              void give(id, keys, { [usedBy!]: null });
                            }}
                          >
                            Use it here
                          </Button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
      {!shown.length && (
        <p className="px-1 text-muted-foreground">No command is called so.</p>
      )}
      <p className="px-1 text-xs text-muted-foreground">
        {!canChange
          ? 'No machine answers, so they cannot be changed now. They still work.'
          : `Saved at once${clients.length > 1 ? ', on every machine' : ''}.`}
        {canChange &&
          away.length > 0 &&
          ` ${listOf(away)} ${away.length > 1 ? 'get it when they are' : 'gets it when it is'} back.`}
        {older.length > 0 &&
          ` Update Agent Kit on ${listOf(older)} to keep the shortcuts there too.`}
      </p>
    </div>
  );
}

/** In the head of the section. */
export function ResetAll({ clients }: { clients: Client[] }) {
  const attempt = useAttempt();
  const newest = newestShortcuts(clients);
  if (!newest || !Object.keys(newest.keys).length) return null;
  return (
    <Button
      small
      kind="quiet"
      onClick={() => {
        const next = { at: Math.max(Date.now(), newest.at + 1), keys: {} };
        for (const client of clients)
          void attempt(client.set({ shortcuts: next }));
      }}
    >
      <RotateCcw size={14} strokeWidth={1.75} />
      Reset all
    </Button>
  );
}
