import {
  useEffect,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type RefObject,
} from 'react';

// The keys of the list of threads: one stop for Tab. ↑ and ↓ go from row to
// row, → to the buttons of a row, and ← back.

const inRow = (row: Element | undefined | null, what: string) =>
  row?.querySelector<HTMLElement>(what);

export function useRows(list: RefObject<HTMLElement>) {
  const rowsOf = () => [
    ...(list.current?.querySelectorAll<HTMLElement>('.row') ?? []),
  ];
  const rowOf = (key: string) =>
    rowsOf().find(({ dataset }) => dataset.key === key);

  /** Where Tab comes in: the row that has the focus, the open one, the first. */
  const markStop = () => {
    const rows = rowsOf();
    const stop =
      rows.find((row) => row.contains(document.activeElement)) ??
      rows.find((row) => 'selected' in row.dataset) ??
      rows[0];
    for (const row of rows)
      inRow(row, '.row-open')!.tabIndex = row === stop ? 0 : -1;
  };
  useLayoutEffect(markStop);

  /** What the focus follows, when its row goes away or to another place. */
  const held = useRef<{ key: string; next?: string; at: string } | null>(null);
  const follow = () => {
    if (!held.current) return;
    const on = document.activeElement!;
    // A person went elsewhere. A dialog and a menu are part of it.
    if (on !== document.body) {
      if (!list.current!.contains(on) && !on.closest('[role]'))
        held.current = null;
      return;
    }
    const { key, next, at } = held.current;
    const row = rowOf(key);
    // The button that was pressed may have another name now.
    const to =
      inRow(row, at) ??
      inRow(row ?? (next ? rowOf(next) : undefined), '.row-open');
    to?.focus();
  };
  useEffect(follow);
  const moves = (key: string, how: 'stays' | 'leaves') => {
    const row = rowOf(key);
    held.current = null;
    if (!row?.querySelector(':focus-visible')) return;
    const rows = rowsOf();
    const i = rows.indexOf(row);
    const buttons = [...row.querySelectorAll('.row-buttons button')];
    const button = buttons.indexOf(document.activeElement!);
    const next = rows[i + 1] ?? rows[i - 1];
    held.current = {
      key: how === 'stays' ? key : '',
      next: next?.dataset.key,
      at:
        button < 0
          ? '.row-open'
          : `.row-buttons button:nth-of-type(${button + 1})`,
    };
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    const target = e.target as HTMLElement;
    const row = target.closest<HTMLElement>('.row');
    // A dialog or a menu of the row is drawn elsewhere.
    if (!row || !list.current!.contains(target) || target.matches('input'))
      return;
    const rows = rowsOf();
    const i = rows.indexOf(row);
    const open = inRow(row, '.row-open')!;
    const fold = inRow(row, '.row-fold');
    const steps = [
      open,
      ...row.querySelectorAll<HTMLElement>('.row-buttons button'),
    ];
    const step = steps.indexOf(target);
    const folds = (is: 'true' | 'false') =>
      target === open && fold?.getAttribute('aria-expanded') === is;
    const go = {
      ArrowDown: () => inRow(rows[i + 1], '.row-open')?.focus(),
      ArrowUp: () => inRow(rows[i - 1], '.row-open')?.focus(),
      Home: () => inRow(rows[0], '.row-open')?.focus(),
      End: () => inRow(rows.at(-1), '.row-open')?.focus(),
      ArrowRight: () =>
        folds('false') ? fold!.click() : steps[step + 1]?.focus(),
      ArrowLeft: () =>
        folds('true') ? fold!.click() : steps[Math.max(0, step - 1)]!.focus(),
    }[e.key];
    if (!go) return;
    e.preventDefault();
    go();
  };
  return {
    keys: { onKeyDown, onFocus: markStop, onBlur: markStop },
    moves,
    follow,
  };
}
