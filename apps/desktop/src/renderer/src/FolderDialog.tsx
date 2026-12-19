import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import {
  fold,
  type ElasticMachineSummary,
  type Folders,
} from '@agent-kit/protocol';
import { cn } from '@agent-kit/ui';
import {
  CornerLeftUp,
  Folder,
  FolderPlus,
  RotateCw,
  type LucideIcon,
} from 'lucide-react';
import type { Client } from './client.ts';
import { Button, Dialog, Input, Spin } from './ui.tsx';
import { folderName } from './words.ts';

const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/')) || '/';
const inside = (path: string, name: string) =>
  `${path === '/' ? '' : path}/${name}`;
/** With `~` for the home folder, and a slash at the end. */
const written = ({ path, home }: Folders) =>
  path === '/'
    ? '/'
    : `${path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path}/`;

interface Line {
  icon: LucideIcon;
  text: string;
  /** A folder that can be chosen without going into it. */
  path?: string;
  open: () => void;
}

/**
 * Shows the folders of any machine, so that this Mac and the others work the
 * same. The text is a path: its last part searches, the rest is the place.
 */
export function FolderDialog({
  client,
  elastic,
  from,
  onChoose,
  onClose,
}: {
  client: Client;
  /** When set, browses folders inside a Managed Machine instead of the host. */
  elastic?: ElasticMachineSummary;
  /** Begins beside this folder, or in the home folder. */
  from: string | null;
  onChoose: (path: string) => void;
  onClose: () => void;
}) {
  const elasticRoot =
    (elastic?.defaultCwd || '/workspace').replace(/\/+$/, '') || '/';
  const formatPath = (f: Folders) =>
    elastic
      ? f.path === '/'
        ? '/'
        : `${f.path.replace(/\/+$/, '')}/`
      : written(f);
  const [first] = useState(() => {
    if (elastic) {
      if (from && elasticRoot !== '/' && from.startsWith(`${elasticRoot}/`)) {
        return inside(parentOf(from), '');
      }
      return elasticRoot === '/' ? '/' : `${elasticRoot}/`;
    }
    return from ? inside(parentOf(from), '') : '~/';
  });
  const [wasIdleOnOpen] = useState(() =>
    Boolean(
      elastic &&
        client.elasticInstanceForMachine(elastic.id)?.state !== 'running'
    )
  );
  const [text, setText] = useState(first);
  const [here, setHere] = useState<Folders | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  /** Why a folder was not made. Gone with the next letter. */
  const [refused, setRefused] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const [busy, setBusy] = useState(true);
  /** Null until a person moves it: the first folder that was searched for. */
  const [moved, setMoved] = useState<number | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(text);
  latest.current = text;

  const targetName = elastic ? elastic.name : client.name;
  const atElasticRoot = Boolean(
    elastic && (text === elasticRoot || (here?.home && text === here.home))
  );
  const cut = text.lastIndexOf('/');
  const place = atElasticRoot
    ? text
    : cut < 0
      ? elastic
        ? elasticRoot
        : '~'
      : text.slice(0, cut) || '/';
  const rest = atElasticRoot || text === '~' ? '' : text.slice(cut + 1);

  const go = (next: string) => {
    setText(next);
    setMoved(null);
    setRefused(null);
  };
  const foldersRoute = elastic
    ? `elastic/machines/${encodeURIComponent(elastic.id)}/folders`
    : 'folders';
  const ask = (method: string, path: string, body?: object) =>
    client
      .call<Folders>(method, path, body, elastic ? 60_000 : 15_000)
      .catch((error: Error & { status?: number }) => {
        throw !elastic && error.status === 404
          ? new Error(`Update Agent Kit on ${client.name} to see its folders.`)
          : error;
      });

  // What is typed goes behind the path.
  useEffect(() => input.current?.setSelectionRange(-1, -1), []);
  useEffect(() => {
    let current = true;
    setBusy(true);
    ask('GET', `${foldersRoute}?path=${encodeURIComponent(place)}`)
      .then(
        (found) => {
          if (!current) return;
          // Only written anew the first time, not when a person typed already.
          if (!here && latest.current === first) go(formatPath(found));
          setHere(found);
          setProblem(null);
        },
        (error: Error) => {
          if (!current) return;
          const fallback = elastic ? `${elasticRoot}/` : '~/';
          const fallbackPlace = elastic ? elasticRoot : '~';
          if (!here && latest.current === first && place !== fallbackPlace)
            return go(fallback);
          setProblem(error.message);
        }
      )
      .finally(() => current && setBusy(false));
    return () => {
      current = false;
    };
    // `here` only matters for the first answer.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [place, client, elastic?.id, tries]);

  const nameOf = (path: string) =>
    path === '/'
      ? 'the top'
      : path === here?.home
        ? elastic
          ? folderName(path)
          : 'the home folder'
        : // The folder of all homes is often called home as well.
          here?.home.startsWith(`${path}/`)
          ? path
          : folderName(path);
  const words = fold(rest);
  const begins = (name: string) => fold(name).startsWith(words);
  const names = (here?.folders ?? [])
    .filter((n) => (n.startsWith('.') ? rest.startsWith('.') : true))
    .filter((n) => fold(n).includes(words))
    .sort((a, b) => Number(begins(b)) - Number(begins(a)));

  const make = async () => {
    if (!here) return;
    setBusy(true);
    try {
      const made = await ask('POST', foldersRoute, {
        path: inside(here.path, rest.trim()),
      });
      setHere(made);
      go(formatPath(made));
    } catch (error) {
      setRefused((error as Error).message);
    }
    setBusy(false);
  };
  const canGoUp = Boolean(
    here && here.path !== '/' && !rest && (!elastic || here.path !== here.home)
  );
  const lines: Line[] = problem
    ? [
        {
          icon: RotateCw,
          text: 'Try again',
          open: () => setTries((n) => n + 1),
        },
      ]
    : !here
      ? []
      : [
          ...(canGoUp
            ? [
                {
                  icon: CornerLeftUp,
                  text: `Up to ${nameOf(parentOf(here.path))}`,
                  open: () =>
                    go(formatPath({ ...here, path: parentOf(here.path) })),
                },
              ]
            : []),
          ...names.map((name) => ({
            icon: Folder,
            text: name,
            path: inside(here.path, name),
            open: () =>
              go(formatPath({ ...here, path: inside(here.path, name) })),
          })),
          ...(/[^.\s]/.test(rest) &&
          !busy &&
          !here.folders.includes(rest.trim())
            ? [
                {
                  icon: FolderPlus,
                  text: `Make a new folder “${rest.trim()}”`,
                  open: () => void make(),
                },
              ]
            : []),
        ];
  const active = moved ?? (rest && lines[0]?.path ? 0 : -1);
  const line = lines[active];
  const target = problem
    ? null
    : line
      ? (line.path ?? (rest ? null : here?.path))
      : rest
        ? null
        : here?.path;

  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [active]);

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) {
      e.preventDefault();
      setMoved(Math.max(-1, Math.min(lines.length - 1, active + step)));
    } else if (e.key === 'Enter' && (line || e.metaKey)) {
      e.preventDefault();
      if (e.metaKey) e.currentTarget.form?.requestSubmit();
      // While it loads, the lines are still those of the last folder.
      else if (!busy) line?.open();
    }
  };

  return (
    <Dialog
      wide
      title={`Choose a folder on ${targetName}`}
      onClose={onClose}
      onSubmit={() => {
        if (!target || busy) return;
        onChoose(target);
        onClose();
      }}
      buttons={
        <>
          <Button kind="second" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={!target || busy} className="min-w-0">
            <span className="truncate">
              {target ? `Choose ${nameOf(target)}` : 'Choose'}
            </span>
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <div className="relative">
          <Input
            ref={input}
            autoFocus
            role="combobox"
            aria-label="Folder"
            aria-expanded
            aria-controls="folder-list"
            aria-activedescendant={line && `folder-${active}`}
            aria-invalid={Boolean(problem ?? refused)}
            spellCheck={false}
            value={text}
            className="pr-8 font-mono text-xs"
            onChange={(e) => go(e.target.value)}
            onKeyDown={onKeyDown}
          />
          {busy && (
            <span className="absolute right-2.5 top-2.5 text-muted-foreground">
              <Spin />
            </span>
          )}
        </div>
        <div
          ref={list}
          id="folder-list"
          role="listbox"
          aria-label={`Folders on ${targetName}`}
          className="-mx-1.5 h-[300px] overflow-y-auto px-1.5"
        >
          {busy && !here && elastic && wasIdleOnOpen && (
            <p
              role="status"
              className="flex items-center gap-2 px-2 py-1.5 text-muted-foreground"
            >
              <Spin size={12} /> Waking {elastic.name}…
            </p>
          )}
          {(problem ?? refused) && (
            <p role="alert" className="px-2 py-1.5 text-destructive-text">
              {problem ?? refused}
            </p>
          )}
          {lines.map(({ icon: Icon, text: name, path, open }, i) => (
            <button
              key={path ?? name}
              type="button"
              id={`folder-${i}`}
              role="option"
              tabIndex={-1}
              aria-selected={i === active}
              className="menu-line"
              // The cursor stays in the path.
              onMouseDown={(e) => e.preventDefault()}
              // The second click of a double click would open what came next.
              onClick={(e) => !busy && !(path && e.detail > 1) && open()}
            >
              <Icon
                size={15}
                strokeWidth={1.75}
                className="text-muted-foreground"
              />
              <span
                className={cn('truncate', !path && 'text-muted-foreground')}
              >
                {name}
              </span>
            </button>
          ))}
          {here && !problem && !busy && !here.folders.length && !rest && (
            <p className="px-2 py-1.5 text-muted-foreground">
              There are no folders in here.
            </p>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Type to search, or write a path. A new name makes a folder.
        </p>
      </div>
    </Dialog>
  );
}
