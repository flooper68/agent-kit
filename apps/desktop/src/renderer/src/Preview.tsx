import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { Dialog as Base } from '@agent-kit/ui';
import { ChevronLeft, ChevronRight, ImageOff, WifiOff, X } from 'lucide-react';
import { useAttempt } from './hooks.ts';
import { load, mediaOf, whyNot, type Shown, type Why } from './media.ts';
import { Button, IconButton, Spin } from './ui.tsx';

// One picture or video, large over the whole window.

type Show = (list: Shown[], at?: number) => void;
const PreviewContext = createContext<Show>(() => {});
export const usePreview = () => useContext(PreviewContext);

/** What the small pictures show, to find those beside the one that was clicked. */
const shownBy = new WeakMap<Element, Shown>();

/**
 * For the button of a small picture. A click shows it large, and the arrows go
 * to the others inside the same `data-pictures`.
 */
export function useSmall(shown: Shown | null) {
  const show = usePreview();
  return {
    'data-picture': shown ? '' : undefined,
    ref: (element: HTMLButtonElement | null) => {
      if (element && shown) shownBy.set(element, shown);
    },
    onClick: (e: { currentTarget: HTMLButtonElement }) => {
      const own = e.currentTarget;
      const around = own.closest('[data-pictures]');
      const all = [...(around?.querySelectorAll('[data-picture]') ?? [own])];
      show(
        all.flatMap((element) => shownBy.get(element) ?? []),
        all.indexOf(own)
      );
    },
  };
}

export function Previews({ children }: { children: ReactNode }) {
  const [open, setOpen] = useState<{ list: Shown[]; at: number } | null>(null);
  const show = useCallback<Show>((list, at = 0) => setOpen({ list, at }), []);
  return (
    <PreviewContext.Provider value={show}>
      {children}
      {open && <Preview {...open} onClose={() => setOpen(null)} />}
    </PreviewContext.Provider>
  );
}

function Preview({
  list,
  at: first,
  onClose,
}: {
  list: Shown[];
  at: number;
  onClose: () => void;
}) {
  const [at, setAt] = useState(first);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const before = useRef(document.activeElement);
  const attempt = useAttempt();
  const shown = list[at]!;
  const { client, name } = shown;
  const go = (by: number) => {
    if (list[at + by]) setAt(at + by);
  };
  const openOwn = () =>
    void attempt(
      window.desktop
        .openFile({
          connection: client.connection.id,
          machine: client.name,
          ...('file' in shown.at ? { ...shown.at, name } : shown.at),
        })
        .then((problem) => {
          if (problem) throw new Error(problem);
        })
    );
  const onKeyDown = (e: KeyboardEvent) => {
    const target = e.target as Element;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      // The video itself uses them to go back and forth.
      if (list.length < 2) return;
      e.preventDefault();
      go(e.key === 'ArrowLeft' ? -1 : 1);
    }
    if (e.key === ' ' && !target.closest('button, video')) {
      const video = box.current?.querySelector('video');
      if (!video) return;
      e.preventDefault();
      if (video.paused) void video.play();
      else video.pause();
    }
  };
  return (
    <Base open onOpenChange={(open) => !open && onClose()}>
      <Base.Content
        ref={box}
        position="left"
        size="full"
        showOverlay={false}
        className="dark preview border-0 bg-[rgb(10_10_10/0.95)] p-0"
        onKeyDown={onKeyDown}
        // Not its first button, so that the keys mean the picture.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          box.current?.focus();
        }}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          (before.current as HTMLElement | null)?.focus();
        }}
      >
        <header className="drag">
          <Base.Title className="min-w-0 truncate text-[13px] font-medium leading-[18px]">
            {name}
          </Base.Title>
          {/* An attached one came from here. */}
          {'path' in shown.at && !client.local && (
            <span className="shrink-0">on {client.name}</span>
          )}
          <span className="flex-1" />
          {list.length > 1 && (
            <span className="mr-2 tabular-nums">
              {at + 1} of {list.length}
            </span>
          )}
          {!failed && (
            <Button kind="quiet" small onClick={openOwn}>
              Open
            </Button>
          )}
          <IconButton icon={X} label="Close" keys="Esc" onClick={onClose} />
        </header>
        <Large
          key={at}
          shown={shown}
          onFailed={setFailed}
          onOpen={openOwn}
          onClose={onClose}
        />
        {at > 0 && (
          <button
            type="button"
            className="turn left-4"
            aria-label="Previous"
            data-tip="Previous"
            data-tip-keys="←"
            onClick={() => go(-1)}
          >
            <ChevronLeft size={18} strokeWidth={1.75} />
          </button>
        )}
        {at < list.length - 1 && (
          <button
            type="button"
            className="turn right-4"
            aria-label="Next"
            data-tip="Next"
            data-tip-keys="→"
            onClick={() => go(1)}
          >
            <ChevronRight size={18} strokeWidth={1.75} />
          </button>
        )}
      </Base.Content>
    </Base>
  );
}

/** An address in memory, given back when nobody shows it any more. */
export function useLoaded(shown: Shown | null, limit?: number) {
  const [tries, setTries] = useState(0);
  const [state, setState] = useState<{ url?: string; why?: Why }>({});
  // The same file, although the object is new with each drawing.
  const key = shown && JSON.stringify([shown.client.connection.id, shown.at]);
  const latest = useRef(shown);
  latest.current = shown;
  useEffect(() => {
    const wanted = latest.current;
    if (!key || !wanted) return;
    let gone = false;
    let url: string | undefined;
    setState({});
    load(wanted, limit).then(
      (blob) => {
        if (gone) return;
        url = URL.createObjectURL(blob);
        setState({ url });
      },
      (error: unknown) => {
        if (!gone) setState({ why: whyNot(wanted, error) });
      }
    );
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [key, limit, tries]);
  return useMemo(
    () => ({ ...state, again: () => setTries((n) => n + 1) }),
    [state]
  );
}

function Large({
  shown,
  onFailed,
  onOpen,
  onClose,
}: {
  shown: Shown;
  onFailed: (failed: boolean) => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const { url, why, again } = useLoaded(shown);
  const [unknown, setUnknown] = useState(false);
  /** Its real size, when that is larger than the place for it. */
  const [real, setReal] = useState(false);
  const [larger, setLarger] = useState(false);
  const video = mediaOf(shown.name) === 'video';
  const failed = Boolean(why) || unknown;
  useEffect(() => onFailed(failed), [failed, onFailed]);
  const measure = (image: HTMLImageElement) =>
    setLarger(image.naturalWidth > image.clientWidth + 1);
  const picture = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const onResize = () => picture.current && !real && measure(picture.current);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [real]);

  if (failed) {
    const Icon = why?.again ? WifiOff : ImageOff;
    // A large one on this computer can still be opened.
    const own = unknown || (shown.client.local && why?.large);
    return (
      <div className="place" onClick={onClose}>
        <div
          role="alert"
          className="flex flex-col items-center gap-3 text-sm leading-[22px]"
          onClick={(e) => e.stopPropagation()}
        >
          <Icon
            size={24}
            strokeWidth={1.75}
            className="text-muted-foreground"
          />
          <p>
            {why?.text ??
              `This ${video ? 'video cannot be played' : 'picture cannot be shown'} here.`}
          </p>
          {why?.again && (
            <Button kind="second" small onClick={again}>
              Try again
            </Button>
          )}
          {own && (
            <Button kind="second" small onClick={onOpen}>
              Open
            </Button>
          )}
        </div>
      </div>
    );
  }
  return (
    <div
      className="place"
      data-real={real || undefined}
      onClick={(e) => e.target === e.currentTarget && onClose()}
    >
      {!url ? (
        <span role="status" aria-label="Loading">
          <Spin size={24} />
        </span>
      ) : video ? (
        <video src={url} controls onError={() => setUnknown(true)} />
      ) : (
        <button
          type="button"
          disabled={!larger && !real}
          aria-label={real ? 'Show all of it' : 'Show in real size'}
          onClick={() => setReal(!real)}
        >
          <img
            ref={picture}
            src={url}
            alt={shown.name}
            onLoad={(e) => !real && measure(e.currentTarget)}
            onError={() => setUnknown(true)}
          />
        </button>
      )}
    </div>
  );
}
