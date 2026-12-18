import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

export interface Suggestion {
  key: string;
  group?: string;
  view: ReactNode;
  take: () => void;
}

/**
 * The list above the message while a command or a mention is typed. The text
 * field keeps the focus and passes its keys here first.
 */
export function useSuggestions(list: Suggestion[]) {
  const id = useId();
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
  const optionId = (index: number) => `${id}-opt-${index}`;
  const activeId =
    list.length > 0 && chosen >= 0 ? optionId(chosen) : undefined;
  return { id, list, chosen, setAt, onKey, optionId, activeId };
}

export function Suggestions({
  id,
  label,
  className,
  list,
  chosen,
  setAt,
  optionId,
}: {
  label: string;
  className: string;
} & Omit<ReturnType<typeof useSuggestions>, 'onKey' | 'activeId'>) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    box.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' });
  }, [chosen]);
  if (!list.length) return null;

  const sections: {
    group?: string;
    items: { item: Suggestion; index: number }[];
  }[] = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i]!;
    const last = sections.at(-1);
    if (!last || last.group !== item.group) {
      sections.push({ group: item.group, items: [{ item, index: i }] });
    } else {
      last.items.push({ item, index: i });
    }
  }

  const renderOption = (item: Suggestion, index: number) => (
    <button
      key={item.key}
      id={optionId(index)}
      type="button"
      role="option"
      tabIndex={-1}
      aria-selected={index === chosen}
      className="menu-line"
      onPointerMove={() => setAt(index)}
      // Keeps the focus in the message.
      onPointerDown={(e) => e.preventDefault()}
      onClick={item.take}
    >
      {item.view}
    </button>
  );

  return (
    <div
      id={id}
      ref={box}
      role="listbox"
      aria-label={label}
      className={`menu-box bottom-[calc(100%+8px)] left-0 max-h-[250px] overflow-y-auto ${className}`}
    >
      {sections.map((section, sectionIdx) => {
        if (!section.group) {
          return section.items.map(({ item, index }) =>
            renderOption(item, index)
          );
        }
        const headingId = `${id}-grp-${sectionIdx}`;
        return (
          <div key={headingId} role="group" aria-labelledby={headingId}>
            <div
              id={headingId}
              className="px-2.5 pb-1 pt-1.5 text-[11px] font-medium text-muted-foreground first:pt-1"
            >
              {section.group}
            </div>
            {section.items.map(({ item, index }) => renderOption(item, index))}
          </div>
        );
      })}
    </div>
  );
}
