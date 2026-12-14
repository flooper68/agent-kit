import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowDown } from 'lucide-react';

/**
 * A conversation that stays at its end while it grows, until the person scrolls
 * up. A new number in `follow` starts that again.
 */
export function Log({
  follow,
  goTo,
  children,
}: {
  follow: number;
  /** The row to show instead of the end, once it is there. */
  goTo?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [away, setAway] = useState(false);

  const toEnd = () => {
    following.current = true;
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  };

  useEffect(() => {
    toEnd();
    const observer = new ResizeObserver(() => {
      // A hidden conversation has no size and keeps its place.
      if (following.current && box.current?.clientHeight) toEnd();
    });
    observer.observe(box.current!);
    observer.observe(content.current!);
    return () => observer.disconnect();
  }, [follow]);

  useEffect(() => {
    const row =
      goTo &&
      content.current!.querySelector(`[data-key="${CSS.escape(goTo)}"]`);
    if (!row) return;
    following.current = false;
    row.scrollIntoView({ block: 'center' });
  }, [goTo]);

  // Growing content also moves away from the end; only a move up is the person's.
  const last = useRef(0);
  const onScroll = () => {
    const { scrollTop, scrollHeight, clientHeight } = box.current!;
    if (!clientHeight) return;
    const distance = scrollHeight - scrollTop - clientHeight;
    if (distance <= 2) following.current = true;
    else if (scrollTop < last.current) following.current = false;
    last.current = scrollTop;
    setAway(distance > 100 && !following.current);
  };

  return (
    <div className="relative col-start-1 row-start-2 min-h-0 flex-1">
      <div
        ref={box}
        role="log"
        aria-label="Conversation"
        tabIndex={-1}
        onScroll={onScroll}
        className="log h-full overflow-y-auto overflow-x-hidden"
      >
        <div
          ref={content}
          className="column flex select-text flex-col gap-3 pb-5 pt-3 text-sm leading-[22px]"
        >
          {children}
        </div>
      </div>
      {away && (
        <button
          type="button"
          onClick={toEnd}
          className="absolute bottom-3 left-1/2 inline-flex h-[30px] -translate-x-1/2 items-center gap-1.5 rounded-full bg-popover px-3 shadow-pop"
        >
          <ArrowDown size={14} strokeWidth={1.75} />
          Latest
        </button>
      )}
    </div>
  );
}
