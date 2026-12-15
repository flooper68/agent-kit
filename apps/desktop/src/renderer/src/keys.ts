import {
  keysOfAll,
  keysText,
  type CommandId,
  type Shortcuts,
} from '../../commands.ts';

// The keys of the commands as they are now: the person's, else the defaults.
let current = keysOfAll();

export function setOwnKeys(own: Shortcuts['keys'] = {}) {
  current = keysOfAll(own);
}

/** The keys of a command, as a person reads them. */
export const keysOf = (id: CommandId) => keysText(current[id]);
