/**
 * When the window last had the focus before this visit: kept when it loses
 * the focus, read when it gets it again.
 */
const KEY = 'last-looked';

const stored = () => Number(globalThis.localStorage?.getItem(KEY)) || null;

export const looked = { at: stored() };

if (typeof window !== 'undefined') {
  const keep = () => localStorage.setItem(KEY, String(Date.now()));
  window.addEventListener('blur', keep);
  window.addEventListener('beforeunload', keep);
  window.addEventListener('focus', () => void (looked.at = stored()));
}
