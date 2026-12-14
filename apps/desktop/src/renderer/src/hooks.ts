import { useToast } from '@agent-kit/ui';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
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
