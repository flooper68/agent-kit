import { useRef, useState, type DragEvent } from 'react';

// Dragging rows of the sidebar to a new place, with the drag events of the
// browser. A row has a zone: the zones say where it may go. A blue line shows
// where it lands, and Esc ends it without a change.

/** Where a row lands: before or after the row `key`, or first under the heading of a zone. */
export interface Spot {
  zone: string;
  key: string | null;
  after: boolean;
}

export interface Dragged {
  zone: string;
  key: string;
}

/** Only our own rows, not files or text from elsewhere. */
const TYPE = 'application/x-agent-kit-row';

export function useDrag({
  accepts,
  onDrop,
}: {
  /** Whether a row of zone `from` may go into zone `to`. */
  accepts: (from: Dragged, to: string) => boolean;
  onDrop: (dragged: Dragged, spot: Spot) => void;
}) {
  const [dragged, setDragged] = useState<Dragged | null>(null);
  const [over, setOver] = useState<Spot | null>(null);
  // The events come faster than React draws.
  const now = useRef<Dragged | null>(null);
  const end = () => {
    now.current = null;
    setDragged(null);
    setOver(null);
  };
  const point = (spot: Spot) =>
    setOver((was) =>
      was &&
      was.zone === spot.zone &&
      was.key === spot.key &&
      was.after === spot.after
        ? was
        : spot
    );

  /** On a row that can be dragged. */
  const source = (zone: string, key: string, can = true) =>
    can
      ? {
          draggable: true,
          'data-dragged':
            dragged?.zone === zone && dragged.key === key ? true : undefined,
          onDragStart: (e: DragEvent) => {
            // A row inside a row that can be dragged too: only the inner one.
            e.stopPropagation();
            e.dataTransfer.setData(TYPE, key);
            e.dataTransfer.effectAllowed = 'move';
            now.current = { zone, key };
            setDragged({ zone, key });
          },
          onDragEnd: end,
        }
      : {};

  /**
   * On a place where a row can land. With `key` null it is the heading of a
   * zone: the row lands first there.
   */
  const target = (zone: string, key: string | null) => {
    // On the row that is dragged it would land where it is.
    const spot =
      over?.zone === zone && over.key === key && dragged?.key !== key
        ? over
        : null;
    return {
      'data-drop': spot ? (spot.after ? 'after' : 'before') : undefined,
      onDragOver: (e: DragEvent<HTMLElement>) => {
        const from = now.current;
        if (!from || !accepts(from, zone)) return;
        e.preventDefault();
        e.stopPropagation();
        e.dataTransfer.dropEffect = 'move';
        const box = e.currentTarget.getBoundingClientRect();
        point({
          zone,
          key,
          // Under a heading the line shows below it.
          after: key === null || e.clientY > box.top + box.height / 2,
        });
      },
      onDrop: (e: DragEvent) => {
        const from = now.current;
        if (!from || !accepts(from, zone)) return;
        e.preventDefault();
        e.stopPropagation();
        const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const spot = {
          zone,
          key,
          after: key === null || e.clientY > box.top + box.height / 2,
        };
        end();
        if (!(spot.key === from.key && spot.zone === from.zone))
          onDrop(from, spot);
      },
    };
  };

  /** Around all zones: elsewhere the row lands nowhere, and the line goes. */
  const area = {
    onDragOver: () => setOver(null),
    onDragLeave: (e: DragEvent<HTMLElement>) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null))
        setOver(null);
    },
  };

  return { dragged, source, target, area };
}

export type Drag = ReturnType<typeof useDrag>;
