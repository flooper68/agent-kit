import { useToast } from '@agent-kit/ui';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent,
} from 'react';
import type { Signal } from './client.ts';

/** Draws the component again whenever the signal changes. */
export const useSignal = (signal: Signal) =>
  useSyncExternalStore(signal.subscribe, signal.read);

export const readStored = <T>(key: string, initial: T): T => {
  try {
    const text = localStorage.getItem(key);
    return text === null ? initial : (JSON.parse(text) as T);
  } catch {
    return initial;
  }
};

/** State that is still there after the app was closed. Null removes it. */
export function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState(() => readStored(key, initial));
  const store = useCallback(
    (next: T) => {
      setValue(next);
      if (next === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(next));
    },
    [key]
  );
  return [value, store] as const;
}

/** Where an answer is kept that a person has not sent yet. */
export const answerKey = (requestId: string) => `answer:${requestId}`;

/** The time, again and again while `running`. */
export function useNow(running: boolean, every = 1000) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), every);
    return () => clearInterval(timer);
  }, [running, every]);
  return now;
}

/** Runs something and shows why it did not work. */
export function useAttempt() {
  const { addToast } = useToast();
  return useCallback(
    async (action: Promise<unknown>) => {
      try {
        await action;
        return true;
      } catch (error) {
        addToast({
          message: (error as Error).message,
          variant: 'error',
          duration: 8000,
        });
        return false;
      }
    },
    [addToast]
  );
}

const NARROW = globalThis.matchMedia?.('(max-width: 759px)');

/** The window has only room for the parts below each other. */
export const useNarrow = () =>
  useSyncExternalStore(
    (listener) => {
      NARROW.addEventListener('change', listener);
      return () => NARROW.removeEventListener('change', listener);
    },
    () => NARROW.matches
  );

/**
 * Gives the focus back when a panel closes: to what had it before, if that is
 * still there and seen, else to the message, else to the chosen thread.
 */
export function useReturnFocus() {
  const [before] = useState(() => document.activeElement as HTMLElement | null);
  return (e: Event) => {
    e.preventDefault();
    // After the panel has gone; another one may have taken its place.
    setTimeout(() => {
      const on = document.activeElement;
      if (document.querySelector('[role="dialog"]')) return;
      if (on && on !== document.body) return;
      give();
    });
  };
  function give() {
    const seen = (el: HTMLElement | null | undefined) =>
      el && el.isConnected && el !== document.body && el.getClientRects().length
        ? el
        : null;
    (
      seen(before) ??
      seen(document.querySelector<HTMLElement>('[aria-label="Message"]')) ??
      seen(document.querySelector<HTMLElement>('nav [aria-current="page"]'))
    )?.focus();
  }
}

/**
 * Files in the composer: one stop for Tab. ← and → go from button to button,
 * ⌫ and Delete remove the file with the focus, and the next one gets it.
 */
export function useOneStop() {
  const box = useRef<HTMLDivElement>(null);
  const removed = useRef<number | null>(null);
  const stops = () => [
    ...(box.current?.querySelectorAll<HTMLButtonElement>(
      'button:not([disabled])'
    ) ?? []),
  ];
  useLayoutEffect(() => {
    const all = stops();
    if (removed.current !== null) {
      const to = all[Math.min(removed.current, all.length - 1)];
      removed.current = null;
      (
        to ?? document.querySelector<HTMLElement>('[aria-label="Message"]')
      )?.focus();
    }
    const on = all.find((b) => b === document.activeElement) ?? all[0];
    for (const b of all) b.tabIndex = b === on ? 0 : -1;
  });
  const onKeyDown = (e: KeyboardEvent) => {
    const all = stops();
    const at = all.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const by = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
    if (by) {
      e.preventDefault();
      const to = all[at + by];
      if (!to) return;
      for (const b of all) b.tabIndex = b === to ? 0 : -1;
      to.focus();
      return;
    }
    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
    const item = all[at]!.closest('.attached > div > *');
    const remove = item?.querySelector<HTMLButtonElement>(
      'button[aria-label^="Remove "]'
    );
    if (!remove) return;
    e.preventDefault();
    // The first button of what comes after it takes its place.
    removed.current = all.indexOf(
      [
        ...item!.querySelectorAll<HTMLButtonElement>('button:not([disabled])'),
      ][0]!
    );
    if (removed.current === -1) removed.current = at;
    remove.click();
  };
  return { ref: box, onKeyDown };
}
