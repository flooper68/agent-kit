import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { MarkdownParts } from '@agent-kit/ui';
import { ImageOff, WifiOff } from 'lucide-react';
import type { ToOpen } from '../../shared.ts';
import type { Client } from './client.ts';
import { mediaOf, type Shown } from './media.ts';
import { pathInCode, pathOfLink, wholePath } from './paths.ts';
import { useLoaded, usePreview, useSmall } from './Preview.tsx';
import { Button, Spin } from './ui.tsx';
import { folderName, shortPath } from './words.ts';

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
  const preview = usePreview();
  const media = mediaOf(path);
  return (
    <a
      href="#file"
      className="file-link"
      data-tip={shortPath(wholePath(folder, path))}
      data-tip-more={
        client.local || media ? undefined : `Opens a copy from ${client.name}`
      }
      data-tips-above
      aria-busy={late}
      onClick={(e) => {
        e.preventDefault();
        if (media) return preview([namedBy(place, path)]);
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

const namedBy = ({ client, thread, folder }: Place, path: string): Shown => ({
  name: folderName(path),
  client,
  at: { thread, folder, path },
});

/** A larger one is only a link. */
const LARGEST_SMALL = 25_000_000;
/** How far outside the visible part pictures are read already. */
const NEAR = '600px';

/** Small in the text of a reply, and large with a click. */
function Picture({ path, alt }: { path: string; alt: string }) {
  const shown = namedBy(useContext(PlaceContext)!, path);
  const place = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(false);
  const [drawn, setDrawn] = useState<boolean>();
  const { url, why, again } = useLoaded(near ? shown : null, LARGEST_SMALL);
  const small = useSmall(shown);
  useEffect(() => {
    const observer = new IntersectionObserver(
      (seen) => seen.some((s) => s.isIntersecting) && setNear(true),
      { rootMargin: NEAR }
    );
    observer.observe(place.current!);
    return () => observer.disconnect();
  }, []);
  if (why?.large) return <FileLink path={path}>{alt || shown.name}</FileLink>;
  if (why || drawn === false) {
    const Icon = why?.again ? WifiOff : ImageOff;
    return (
      <span className="picture-place">
        <Icon size={20} strokeWidth={1.75} />
        <span>{why?.text ?? `${shown.name} cannot be shown here.`}</span>
        {why?.again && (
          <Button kind="second" small onClick={again}>
            Try again
          </Button>
        )}
      </span>
    );
  }
  if (!url) return <span ref={place} className="picture-place" />;
  return (
    <button
      type="button"
      className="small-shot"
      // Keeps its place until the size is known.
      data-waits={drawn ? undefined : ''}
      aria-label={alt || shown.name}
      {...small}
    >
      <img
        src={url}
        alt={alt || shown.name}
        onLoad={() => setDrawn(true)}
        onError={() => setDrawn(false)}
      />
    </button>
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
    ) : href ? (
      <a href={href} data-tip={title}>
        {inside}
      </a>
    ) : (
      // Empty when the address was not safe: plain text, as it leads nowhere.
      <span data-tip={title}>{inside}</span>
    );
  },
  picture: function Image({ src = '', alt = '' }) {
    const path = useContext(PlaceContext) && pathOfLink(src);
    const inLink = useContext(InLink);
    if (path && !inLink)
      return mediaOf(path) === 'image' ? (
        <Picture path={path} alt={alt} />
      ) : (
        <FileLink path={path}>{alt || folderName(path)}</FileLink>
      );
    // The app loads nothing from outside, so nobody learns what is read here.
    const text = alt || src;
    return src && !inLink ? <a href={src}>{text}</a> : <>{text}</>;
  },
  code: function Code({ children }) {
    const place = useContext(PlaceContext);
    const inLink = useContext(InLink);
    const path = place && !inLink && pathInCode(String(children));
    const code = <code>{children}</code>;
    return path ? <FileLink path={path}>{code}</FileLink> : code;
  },
};
