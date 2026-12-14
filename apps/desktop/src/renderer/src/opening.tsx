import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MarkdownParts } from '@agent-kit/ui';
import type { ToOpen } from '../../shared.ts';
import type { Client } from './client.ts';
import { pathInCode, pathOfLink, wholePath } from './paths.ts';
import { Spin } from './ui.tsx';
import { shortPath } from './words.ts';

// Files that a conversation names are links, and a click opens them.

/** The thread around the links, and where it says what did not work. */
export interface Place {
  client: Client;
  thread: string;
  folder: string;
  onProblem: (text: string) => void;
}
export const PlaceContext = createContext<Place | null>(null);

/** A short wait needs no sign. */
const LATE_MS = 300;

/** Opens one thing, once at a time. `late` when a person should see a wait. */
export function useOpening(onProblem: (text: string) => void) {
  const busy = useRef(false);
  const [late, setLate] = useState(false);
  const open = async (what: ToOpen) => {
    if (busy.current) return;
    busy.current = true;
    const timer = setTimeout(() => setLate(true), LATE_MS);
    const problem = await window.desktop.openFile(what);
    clearTimeout(timer);
    busy.current = false;
    setLate(false);
    if (problem) onProblem(problem);
  };
  return { late, open };
}

/** A link in a link cannot be. */
const InLink = createContext(false);

export function FileLink({
  path,
  children,
}: {
  path: string;
  children: ReactNode;
}) {
  const place = useContext(PlaceContext)!;
  const { client, thread, folder } = place;
  const { late, open } = useOpening(place.onProblem);
  return (
    <a
      href="#file"
      className="file-link"
      data-tip={shortPath(wholePath(folder, path))}
      data-tip-more={
        client.local ? undefined : `Opens a copy from ${client.name}`
      }
      data-tips-above
      aria-busy={late}
      onClick={(e) => {
        e.preventDefault();
        void open({
          connection: client.connection.id,
          machine: client.name,
          thread,
          folder,
          path,
        });
      }}
    >
      {children}
      {late && (
        <span className="ml-[5px] inline-block align-[-1px]">
          <Spin size={11} />
        </span>
      )}
    </a>
  );
}

/** For the replies of a thread. Without one around them nothing is a file. */
export const FILES: MarkdownParts = {
  keeps: (target) => pathOfLink(target) !== null,
  link: function Link({ href = '', title, children }) {
    const path = useContext(PlaceContext) && pathOfLink(href);
    const inside = <InLink.Provider value>{children}</InLink.Provider>;
    return path ? (
      <FileLink path={path}>{inside}</FileLink>
    ) : (
      // Empty when the address was not safe. That would load the window again.
      <a href={href || undefined} data-tip={title}>
        {inside}
      </a>
    );
  },
  code: function Code({ children }) {
    const place = useContext(PlaceContext);
    const inLink = useContext(InLink);
    const path = place && !inLink && pathInCode(String(children));
    const code = <code>{children}</code>;
    return path ? <FileLink path={path}>{code}</FileLink> : code;
  },
};
