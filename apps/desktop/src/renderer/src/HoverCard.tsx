import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { cn } from '@agent-kit/ui';
import { Check, Circle } from 'lucide-react';
import { Spin } from './ui.tsx';

/** Structured T3-Code-style detail card shown when hovering a sidebar item or chip. */
export interface HoverCardData {
  title: string;
  state?: {
    label: string;
    tone?: 'working' | 'paused' | 'offline' | 'unread' | 'muted';
  };
  body?: string;
  meta: Array<{ icon: ReactNode; text: string }>;
  items?: Array<{
    kind: 'working' | 'done' | 'unread' | 'muted';
    text: string;
    time?: string;
  }>;
  more?: string;
}

interface HoverCardApi {
  show: (el: HTMLElement, data: HoverCardData) => void;
  leave: (el: HTMLElement) => void;
  hide: () => void;
}

const HoverCardContext = createContext<HoverCardApi | null>(null);

const COLD_DELAY_MS = 320;
const WARM_DELAY_MS = 260;
const GAP = 8;
const EDGE = 8;

const within = (at: number, least: number, most: number) =>
  Math.max(least, Math.min(at, most));

export function HoverCardProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<{
    target: HTMLElement;
    data: HoverCardData;
  } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activeTarget = useRef<HTMLElement | null>(null);
  const shownTarget = useRef<HTMLElement | null>(null);
  const goneAt = useRef(-Infinity);

  const hide = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    activeTarget.current = null;
    if (shownTarget.current) {
      shownTarget.current = null;
      goneAt.current = performance.now();
    }
    setShown(null);
  }, []);

  const show = useCallback((el: HTMLElement, data: HoverCardData) => {
    if (document.querySelector('[role="menu"]')) return;
    clearTimeout(timer.current);
    const alreadyShown = shownTarget.current !== null;
    const warm =
      alreadyShown || performance.now() - goneAt.current < WARM_DELAY_MS;
    activeTarget.current = el;
    const commit = () => {
      if (
        activeTarget.current !== el ||
        !el.isConnected ||
        document.querySelector('[role="menu"]')
      ) {
        return;
      }
      shownTarget.current = el;
      setShown({ target: el, data });
    };
    if (warm) {
      commit();
    } else {
      timer.current = setTimeout(commit, COLD_DELAY_MS);
    }
  }, []);

  const leave = useCallback(
    (el: HTMLElement) => {
      if (activeTarget.current !== el) return;
      hide();
    },
    [hide]
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' ||
        e.key === 'ContextMenu' ||
        (e.shiftKey && e.key === 'F10')
      ) {
        hide();
      }
    };
    const onScroll = (e: Event) => {
      const target = activeTarget.current;
      if (target && e.target instanceof Node && e.target.contains(target)) {
        hide();
      }
    };
    document.addEventListener('pointerdown', hide, true);
    document.addEventListener('contextmenu', hide, true);
    document.addEventListener('click', hide, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('scroll', onScroll, true);
    document.documentElement.addEventListener('pointerleave', hide);
    window.addEventListener('blur', hide);
    window.addEventListener('resize', hide);
    const watch = setInterval(() => {
      const target = shownTarget.current;
      if (target && (!target.isConnected || !target.checkVisibility())) {
        hide();
      }
    }, 250);
    return () => {
      clearTimeout(timer.current);
      clearInterval(watch);
      document.removeEventListener('pointerdown', hide, true);
      document.removeEventListener('contextmenu', hide, true);
      document.removeEventListener('click', hide, true);
      document.removeEventListener('keydown', onKey, true);
      document.removeEventListener('scroll', onScroll, true);
      document.documentElement.removeEventListener('pointerleave', hide);
      window.removeEventListener('blur', hide);
      window.removeEventListener('resize', hide);
    };
  }, [hide]);

  useLayoutEffect(() => {
    const own = box.current;
    if (!shown || !own) return;
    const { width, height } = own.getBoundingClientRect();
    const at = shown.target.getBoundingClientRect();
    const { innerWidth, innerHeight } = window;
    const list = shown.target
      .closest('[data-tips-beside]')
      ?.getBoundingClientRect();
    const [x, y] = list
      ? [
          list.right + GAP + width > innerWidth - EDGE && list.left > width
            ? list.left - GAP - width
            : list.right + GAP,
          at.top - 6,
        ]
      : [
          at.left,
          at.bottom + GAP + height > innerHeight - EDGE
            ? at.top - GAP - height
            : at.bottom + GAP,
        ];
    own.style.left = `${within(x, EDGE, innerWidth - EDGE - width)}px`;
    own.style.top = `${within(y, EDGE, innerHeight - EDGE - height)}px`;
  }, [shown]);

  const stateTone = (
    tone: NonNullable<HoverCardData['state']>['tone']
  ): string => {
    switch (tone) {
      case 'working':
        return 'text-info-text';
      case 'paused':
        return 'text-warning-text';
      case 'offline':
        return 'text-muted-foreground';
      case 'unread':
        return 'text-foreground';
      default:
        return 'text-muted-foreground';
    }
  };

  const api = useMemo(() => ({ show, leave, hide }), [show, leave, hide]);

  return (
    <HoverCardContext.Provider value={api}>
      {children}
      {shown && (
        <div
          ref={box}
          role="tooltip"
          data-testid="hover-card"
          className="hover-card"
        >
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <span className="min-w-0 truncate text-[13px] font-semibold text-foreground">
              {shown.data.title}
            </span>
            {shown.data.state && (
              <span
                className={cn(
                  'shrink-0 text-[11px] font-medium',
                  stateTone(shown.data.state.tone)
                )}
              >
                {shown.data.state.label}
              </span>
            )}
          </div>
          {shown.data.body && (
            <p className="mb-2 line-clamp-3 break-words whitespace-pre-wrap text-[12px] leading-[17px] text-muted-foreground">
              {shown.data.body}
            </p>
          )}
          {shown.data.meta.length > 0 && (
            <div className="flex flex-col gap-1 text-[12px] text-muted-foreground">
              {shown.data.meta.map((row, idx) => (
                <div key={idx} className="flex min-w-0 items-center gap-2">
                  <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center opacity-80">
                    {row.icon}
                  </span>
                  <span className="min-w-0 truncate">{row.text}</span>
                </div>
              ))}
            </div>
          )}
          {shown.data.items && shown.data.items.length > 0 && (
            <>
              <div className="my-2 h-px bg-border" />
              <div className="flex flex-col gap-1 text-[12px]">
                {shown.data.items.map((item, idx) => (
                  <div
                    key={idx}
                    className={cn(
                      'flex min-w-0 items-center gap-1.5',
                      item.kind === 'working' || item.kind === 'unread'
                        ? 'font-medium text-foreground'
                        : 'text-muted-foreground'
                    )}
                  >
                    <span className="inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center">
                      {item.kind === 'working' ? (
                        <Spin size={11} />
                      ) : item.kind === 'done' ? (
                        <Check size={11} strokeWidth={2.2} />
                      ) : (
                        <Circle
                          size={6}
                          className={
                            item.kind === 'unread'
                              ? 'fill-info text-info'
                              : 'fill-muted-foreground/60 text-muted-foreground/60'
                          }
                        />
                      )}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{item.text}</span>
                    {item.time && (
                      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                        {item.time}
                      </span>
                    )}
                  </div>
                ))}
                {shown.data.more && (
                  <div className="pt-0.5 text-[11px] text-muted-foreground">
                    {shown.data.more}
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </HoverCardContext.Provider>
  );
}

/** Attach a rich hover detail card to any element (ignores touch). */
export function useHoverCard(getData: () => HoverCardData) {
  const api = useContext(HoverCardContext);
  const dataRef = useRef(getData);
  dataRef.current = getData;
  return {
    onPointerEnter: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch' || !api) return;
      // Ignore synthetic events bubbling from portaled menus/dialogs outside the row DOM.
      if (!(e.target instanceof Node) || !e.currentTarget.contains(e.target)) {
        return;
      }
      if (document.querySelector('[role="menu"]')) return;
      api.show(e.currentTarget, dataRef.current());
    },
    onPointerLeave: (e: ReactPointerEvent<HTMLElement>) => {
      if (!api) return;
      api.leave(e.currentTarget);
    },
  };
}
