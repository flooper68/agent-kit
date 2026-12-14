import { useEffect, useLayoutEffect, useRef, useState } from 'react';

// The one tooltip of the app. An element asks for it with attributes, so it
// needs no wrapper and nothing changes its place:
//
//   data-tip       the words
//   data-tip-keys  the keys that do the same, in grey
//   data-tip-more  a second line, in grey
//   data-tip-cut   only when something in it is cut off. Parts of it that can
//                  be are marked with data-cut.
//
// In a list with data-tips-beside it stands beside the list, and covers no row.
// In one with data-tips-above it stands above.

/** Reading over a window should not make it blink. */
const LATE_MS = 400;
/** Who has just read one wants the next at once. */
const WARM_MS = 300;
const GAP = 6;
const EDGE = 8;

/** Shortened with an ellipsis, or wrapped out of sight. */
function isCut(part: Element) {
  if (part.scrollWidth > part.clientWidth) return true;
  const own = part.getBoundingClientRect();
  const box = part.parentElement!.getBoundingClientRect();
  return own.top >= box.bottom || own.bottom <= box.top;
}

interface Tip {
  text: string;
  keys: string | null;
  more: string | null;
}

/** What it says now. Null when it has nothing to say. */
function read(target: Element): Tip | null {
  const text = target.getAttribute('data-tip');
  if (!text || !target.checkVisibility()) return null;
  if (
    target.hasAttribute('data-tip-cut') &&
    ![target, ...target.querySelectorAll('[data-cut]')].some(isCut)
  )
    return null;
  return {
    text,
    keys: target.getAttribute('data-tip-keys'),
    more: target.getAttribute('data-tip-more'),
  };
}

/** The innermost thing there that has something to say. */
function askedBy(target: EventTarget | null) {
  let found = target instanceof Element ? target.closest('[data-tip]') : null;
  while (found && !read(found))
    found = found.parentElement?.closest('[data-tip]') ?? null;
  return found;
}

const within = (at: number, least: number, most: number) =>
  Math.max(least, Math.min(at, most));

export function Tips() {
  const [shown, setShown] = useState<{ target: Element; tip: Tip } | null>(
    null
  );
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    /** What the pointer is on. After a click it waits until it leaves. */
    let over: Element | null = null;
    let open: Element | null = null;
    /** It came under a pointer that rests, so it waits until that moves. */
    let arrived: Element | null = null;
    let at = { x: -1, y: -1 };
    const rests = (e: PointerEvent) => e.clientX === at.x && e.clientY === at.y;
    let goneAt = -Infinity;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const hide = () => {
      clearTimeout(timer);
      if (!open) return;
      open = null;
      goneAt = performance.now();
      setShown(null);
    };
    const show = (target: Element) => {
      const tip = read(target);
      if (!tip) return hide();
      open = target;
      setShown((before) =>
        before?.target === target &&
        JSON.stringify(before.tip) === JSON.stringify(tip)
          ? before
          : { target, tip }
      );
    };
    const begin = (target: Element) => {
      const warm = performance.now() - goneAt < WARM_MS;
      timer = setTimeout(() => show(target), warm ? 0 : LATE_MS);
    };
    const onOver = (e: PointerEvent) => {
      const target = e.pointerType === 'touch' ? null : askedBy(e.target);
      if (target === over) return;
      hide();
      over = target;
      arrived = rests(e) ? target : null;
      if (target && !arrived) begin(target);
    };
    const onMove = (e: PointerEvent) => {
      if (rests(e)) return;
      at = { x: e.clientX, y: e.clientY };
      if (arrived) begin(arrived);
      arrived = null;
    };
    const onFocus = (e: FocusEvent) => {
      const target = askedBy(e.target);
      hide();
      if (target && (e.target as Element).matches(':focus-visible'))
        show(target);
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    const onScroll = (e: Event) =>
      open && (e.target as Node).contains(open) && hide();
    const onLeave = () => {
      over = arrived = null;
      hide();
    };
    const events = {
      pointerover: onOver,
      pointermove: onMove,
      pointerdown: hide,
      click: hide,
      contextmenu: hide,
      focusin: onFocus,
      focusout: hide,
      keydown: onKey,
      scroll: onScroll,
    } as Record<string, (e: never) => void>;
    const listen = (
      how: 'addEventListener' | 'removeEventListener',
      [name, handle]: [string, (e: never) => void]
    ) => document[how](name, handle as EventListener, true);
    for (const event of Object.entries(events))
      listen('addEventListener', event);
    document.documentElement.addEventListener('pointerleave', onLeave);
    window.addEventListener('blur', onLeave);
    window.addEventListener('resize', hide);
    // What it is about may change or go away under a pointer that rests.
    const follow = setInterval(() => open && show(open), 250);
    return () => {
      hide();
      clearInterval(follow);
      for (const event of Object.entries(events))
        listen('removeEventListener', event);
      document.documentElement.removeEventListener('pointerleave', onLeave);
      window.removeEventListener('blur', onLeave);
      window.removeEventListener('resize', hide);
    };
  }, []);

  useLayoutEffect(() => {
    const own = box.current;
    if (!shown || !own) return;
    const { width, height } = own.getBoundingClientRect();
    const at = shown.target.getBoundingClientRect();
    const { innerWidth, innerHeight } = window;
    const list = shown.target
      .closest('[data-tips-beside], [role="menu"]')
      ?.getBoundingClientRect();
    const below = at.bottom + GAP;
    const [x, y] = list
      ? [
          list.right + GAP + width > innerWidth - EDGE && list.left > width
            ? list.left - GAP - width
            : list.right + GAP,
          (at.top + at.bottom - height) / 2,
        ]
      : [
          (at.left + at.right - width) / 2,
          shown.target.closest('[data-tips-above]') ||
          below + height > innerHeight - EDGE
            ? at.top - GAP - height
            : below,
        ];
    own.style.left = `${within(x, EDGE, innerWidth - EDGE - width)}px`;
    own.style.top = `${within(y, EDGE, innerHeight - EDGE - height)}px`;
  }, [shown]);

  if (!shown) return null;
  const { text, keys, more } = shown.tip;
  return (
    // The same words are the name of what it is about.
    <div ref={box} aria-hidden data-testid="tip" className="tip">
      <span className="min-w-0">
        <span className="line-clamp-[8]">{text}</span>
        {more && <span className="block text-muted-foreground">{more}</span>}
      </span>
      {keys && <kbd>{keys}</kbd>}
    </div>
  );
}
