import { useEffect, useRef, useState, type ReactNode } from 'react';

export interface Suggestion {
  key: string;
  /** Shown as a heading when it differs from the one before. */
  group?: string;
  view: ReactNode;
  take: () => void;
}

/**
 * The list above the message while a command or a mention is typed. The text
 * field keeps the focus and passes its keys here first.
 */
export function useSuggestions(list: Suggestion[]) {
  const [at, setAt] = useState(0);
  const first = list[0]?.key;
  useEffect(() => setAt(0), [first, list.length]);
  const chosen = Math.min(at, list.length - 1);

  const onKey = (key: string) => {
    if (!list.length) return false;
    if (key === 'ArrowDown') setAt((chosen + 1) % list.length);
    else if (key === 'ArrowUp') setAt((chosen - 1 + list.length) % list.length);
    else if (key === 'Enter' || key === 'Tab') list[chosen]!.take();
    else return false;
    return true;
  };
  return { list, chosen, setAt, onKey };
}

export function Suggestions({
  label,
  className,
  list,
  chosen,
  setAt,
}: {
  label: string;
  className: string;
} & Omit<ReturnType<typeof useSuggestions>, 'onKey'>) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  if (!list.length) return null;
  return (
    <div
      ref={box}
      role="listbox"
      aria-label={label}
      className={`menu-box bottom-[calc(100%+8px)] left-0 max-h-[250px] overflow-y-auto ${className}`}
    >
      {list.map(({ key, group, view, take }, i) => (
        <div key={key}>
          {group && group !== list[i - 1]?.group && (
            <p className="px-2 pb-1 pt-1.5 text-xs text-muted-foreground">
              {group}
            </p>
          )}
          <button
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={i === chosen}
            className="menu-line"
            onPointerMove={() => setAt(i)}
            // Keeps the focus in the message.
            onPointerDown={(e) => e.preventDefault()}
            onClick={take}
          >
            {view}
          </button>
        </div>
      ))}
    </div>
  );
}
