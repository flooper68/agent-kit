import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ArrowDown } from 'lucide-react';
import { UnreadJumpPill } from './slack.tsx';

/**
 * A conversation that stays at its end while it grows, until the person scrolls
 * up. A new number in `follow` starts that again.
 */
/** How near to the top or bottom of what is drawn more is drawn, in px. */
const NEAR = 1000;
/** Room below the last row that stays, in px. */
const LASTING = 48;
/** Room above the person's last message when it is up at the top, in px. */
const ABOVE = 16;
/** Asks the conversation to go to its beginning. */
export const TO_START = 'agent-kit:to-start';

export function Log({
  follow,
  goTo,
  atEnd = true,
  unreadSignature = '',
  unreadExtraAbove = 0,
  unreadExtraBelow = 0,
  onJumpUnreadOutside,
  onReachedBottom,
  onNear,
  onEnd,
  onStart,
  children,
}: {
  follow: number;
  /** The row to show instead of the end, once it is there. */
  goTo?: string;
  /** The last row is drawn: the bottom of what is drawn is the end. */
  atEnd?: boolean;
  /** Changes when unread markers in the conversation change. */
  unreadSignature?: string;
  unreadExtraAbove?: number;
  unreadExtraBelow?: number;
  onJumpUnreadOutside?: (dir: 'up' | 'down') => void;
  /** Called once the user reaches the bottom of the full conversation. */
  onReachedBottom?: () => void;
  /**
   * What is drawn comes near its top or bottom: draw more there. At the end,
   * while it follows, what is far above may go.
   */
  onNear?: (side: 'top' | 'bottom' | 'end') => void;
  /** "Latest": draw the end. */
  onEnd?: () => void;
  /** Draw the beginning. */
  onStart?: () => void;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [away, setAway] = useState(false);
  const [unreadBottomVisible, setUnreadBottomVisible] = useState(false);

  /** At the beginning until what is drawn there has come. */
  const atStart = useRef(false);
  useEffect(() => {
    const toStart = () => {
      following.current = false;
      held.current = null;
      atStart.current = true;
      onStart?.();
      box.current!.scrollTop = 0;
      // Two frames: the beginning is drawn, and then it stays.
      requestAnimationFrame(() =>
        requestAnimationFrame(() => (atStart.current = false))
      );
    };
    window.addEventListener(TO_START, toStart);
    return () => window.removeEventListener(TO_START, toStart);
  }, [onStart]);

  // Below the end there is room: the person's last message can go up to the
  // top, and the answer grows into the room below it, as in other chat apps.
  // The room sits after the content, so its size never changes the content.
  const below = useRef<HTMLDivElement>(null);
  const room = () => {
    const b = box.current;
    const space = below.current;
    if (!b?.clientHeight || !space || !content.current) return;
    const sent = [...content.current.querySelectorAll('[data-sent]')].at(-1);
    const tail = sent
      ? content.current.getBoundingClientRect().bottom -
        sent.getBoundingClientRect().top
      : Infinity;
    const height = `${Math.max(LASTING, b.clientHeight - ABOVE - tail)}px`;
    if (space.style.height !== height) space.style.height = height;
  };

  const toEnd = () => {
    following.current = true;
    setAway(false);
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  };

  useEffect(() => {
    room();
    toEnd();
    const observer = new ResizeObserver(() => {
      room();
      const b = box.current;
      const c = content.current;
      if (b?.clientHeight && c && c.scrollHeight <= b.clientHeight + 8) {
        setAway(false);
      }
      // A hidden conversation has no size and keeps its place.
      if (following.current && b?.clientHeight) toEnd();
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
    if (distance <= 2 && atEnd) {
      following.current = true;
      onReachedBottom?.();
    } else if (scrollTop < last.current) following.current = false;
    last.current = scrollTop;
    const overflows =
      (content.current?.scrollHeight ?? scrollHeight) > clientHeight + 8;
    setAway(overflows && (distance > 100 || !atEnd) && !following.current);
    if (!onNear) return;
    if (following.current) onNear('end');
    else if (scrollTop < NEAR || distance < NEAR) {
      hold();
      if (scrollTop < NEAR) onNear('top');
      else onNear('bottom');
    }
  };

  // Rows added or dropped above move what is seen. Chromium keeps its place
  // only when the page is not at its top, so the place is kept here.
  const held = useRef<{ row: Element; y: number } | null>(null);
  const hold = () => {
    const top = box.current!.getBoundingClientRect().top;
    const row = [...content.current!.children].find(
      (r) => r.getBoundingClientRect().bottom > top
    );
    held.current = row ? { row, y: row.getBoundingClientRect().top } : null;
  };
  useLayoutEffect(() => {
    room();
    if (atStart.current) {
      held.current = null;
      box.current!.scrollTop = 0;
      return;
    }
    const now = held.current;
    held.current = null;
    if (!now || following.current || !now.row.isConnected) return;
    const moved = now.row.getBoundingClientRect().top - now.y;
    if (moved) box.current!.scrollTop += moved;
  });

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
          className="column flex select-text flex-col gap-3 pt-3 text-sm leading-[22px]"
        >
          {children}
        </div>
        <div ref={below} aria-hidden style={{ height: LASTING }} />
      </div>
      <UnreadJumpPill
        scrollerRef={box}
        signature={unreadSignature}
        singular="message"
        plural="messages"
        extraAbove={unreadExtraAbove}
        extraBelow={unreadExtraBelow}
        onJumpOutside={onJumpUnreadOutside}
        onBottomVisible={setUnreadBottomVisible}
      />
      {away && !unreadBottomVisible && (
        <button
          type="button"
          onClick={() => {
            onEnd?.();
            toEnd();
          }}
          className="absolute bottom-3 left-1/2 z-20 inline-flex h-[30px] -translate-x-1/2 items-center gap-1.5 rounded-full bg-popover px-3 shadow-pop"
        >
          <ArrowDown size={14} strokeWidth={1.75} />
          Latest
        </button>
      )}
    </div>
  );
}
