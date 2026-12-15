// The composer, for commands that come from elsewhere.

/** Asks the composer to attach files or a folder. */
export const ATTACH = 'agent-kit:attach';

export const messageField = () =>
  document.querySelector<HTMLElement>('[aria-label="Message"]');
export const attachButton = () =>
  document.querySelector<HTMLButtonElement>('button[aria-label="Attach"]');
