import { useCallback, useState, useSyncExternalStore } from 'react';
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
