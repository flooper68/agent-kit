import {
  type FilmPointer,
  type FilmRecording,
  type FilmShot,
  FPS,
  PAGE_SIZE,
  type Zoom,
} from './film-recording.js';
import type { FilmSettings } from './film-settings.js';

/** The film's frame, in pixels. */
export const FRAME = { width: 1920, height: 1080 };

/** The part of the frame a recorded page may fill: a large card with the stage showing around it and under it. */
const SCREEN_AREA = {
  x: 115,
  y: 44,
  width: 1690,
  height: (1690 * PAGE_SIZE.height) / PAGE_SIZE.width,
};

/** A rectangle in frame pixels. */
export interface FrameBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Where a recorded page of this size sits on the stage: as large as the card's area allows, centred in it. */
export const screenFor = (page: {
  readonly width: number;
  readonly height: number;
}): FrameBox => {
  const scale = Math.min(
    SCREEN_AREA.width / page.width,
    SCREEN_AREA.height / page.height
  );
  const width = page.width * scale;
  const height = page.height * scale;

  return {
    x: SCREEN_AREA.x + (SCREEN_AREA.width - width) / 2,
    y: SCREEN_AREA.y + (SCREEN_AREA.height - height) / 2,
    width,
    height,
  };
};

/** Where a page of the usual size sits on the stage. */
export const SCREEN = screenFor(PAGE_SIZE);

/** Seconds the stage colour takes to cover the picture before a title screen. */
const VEIL_IN = 0.45;

/** Seconds the stage colour takes to clear after a title screen. */
export const VEIL_OUT = 0.52;

/** The least two camera moves inside one shot stay apart, on top of the move itself. */
const BETWEEN_MOVES = 0.3;

/**
 * How long before a camera move ends the next shot may start, when the move began under the shot before: the pointer
 * needs longer than this to reach and press anything, so the move is over by the first press.
 */
const MOVE_TAIL = 0.6;

/** How near the picture's edge, in frame pixels, the pointer may act and still count as inside a framing. */
const EDGE = 110;

/** How long after the pointer last acted outside a framing the camera waits before moving in on it. */
const AFTER_OUTSIDE = 0.25;

/** The camera's framing: the frame-pixel point at the centre of the picture and how much it is magnified. */
interface CameraPose {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/** A change of framing: a cut under a title screen, or an eased move of the settings' `moveSeconds` starting at `at`. */
interface CameraStep {
  readonly kind: 'cut' | 'move';
  readonly at: number;
  readonly pose: CameraPose;
}

/** A title screen: the opening with the list of sections, a section's own, or the closing. */
interface TimelineCard {
  readonly kind: 'opening' | 'section' | 'closing';
  readonly number: number | null;
  readonly title: string;
  readonly info: string;
  readonly sections: readonly string[];
  /** When the stage colour starts to cover the picture before the card. */
  readonly veilFrom: number;
  readonly start: number;
  readonly end: number;
}

/** A shot on the film's clock: which stretch of which take plays, and under which caption. */
interface TimelineShot {
  readonly id: string;
  readonly take: number;
  readonly caption: string;
  readonly section: number;
  readonly start: number;
  readonly end: number;
  /**
   * Until when the shot's picture is at rest: its end, or the moment the camera starts to pull back under its last
   * seconds for the shot after it.
   */
  readonly restUntil: number;
  /**
   * The stretches of the take the shot plays one after another, in the take's seconds: one, or several when the shot
   * has cuts. The last frame is held when the shot lasts longer.
   */
  readonly clips: readonly { readonly from: number; readonly to: number }[];
  /** Whether the shot cross-fades in from the shot before it: no title screen stands between them. */
  readonly fadeIn: boolean;
  /** Whether the drawn pointer shows during the shot. */
  readonly pointer: boolean;
}

/** A spoken sentence placed on the film's clock. */
export interface TimelineVoice {
  readonly id: string;
  readonly at: number;
  readonly seconds: number;
}

/** A film laid out in time: what the renderer draws on every frame and what the sound mix places. */
export interface FilmTimeline {
  readonly seconds: number;
  readonly cards: readonly TimelineCard[];
  readonly shots: readonly TimelineShot[];
  readonly camera: readonly CameraStep[];
  readonly voice: readonly TimelineVoice[];
  readonly pointers: readonly FilmPointer[];
  /** For each take, the keys pressed with their times in the take, the size of its page and where it sits on stage. */
  readonly keys: readonly (readonly {
    readonly t: number;
    readonly key: string;
  }[])[];
  readonly pages: readonly {
    readonly width: number;
    readonly height: number;
  }[];
  readonly screens: readonly FrameBox[];
  /** The settings the film is drawn, timed and mixed with. */
  readonly settings: FilmSettings;
  /** Every sentence the script has, with the file name its voice goes in, whether or not that file exists. */
  readonly script: readonly { readonly id: string; readonly say: string }[];
}

/** What a timeline is made from. */
interface FilmTimelineProps {
  /** The takes, in the order their sections play; the first one gives the film its opening and closing. */
  readonly recordings: readonly FilmRecording[];
  /** Length in seconds of each voice file by id (`opening`, `section-1`, `s1-1`, `closing`); empty for a silent cut. */
  readonly voiceSeconds: ReadonlyMap<string, number>;
  /** How the film looks, moves and sounds. */
  readonly settings: FilmSettings;
}

const WHOLE: CameraPose = { x: FRAME.width / 2, y: FRAME.height / 2, scale: 1 };

const snap = (seconds: number) => Math.round(seconds * FPS) / FPS;

const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** The framing that shows a part of the page with room around it, never looking past the frame's own edges. */
const poseFor = (
  zoom: Zoom,
  page: { readonly width: number },
  screen: FrameBox,
  settings: FilmSettings
): CameraPose => {
  const ratio = screen.width / page.width;
  const width = zoom.width * ratio;
  const height = zoom.height * ratio;
  const margin = zoom.margin ?? settings.camera.margin;
  const scale = clamp(
    Math.min(
      (FRAME.width - 2 * margin) / width,
      (FRAME.height - 2 * margin) / height
    ),
    1,
    zoom.max ?? settings.camera.maxZoom
  );
  const halfWidth = FRAME.width / 2 / scale;
  const halfHeight = FRAME.height / 2 / scale;

  return {
    x: clamp(
      screen.x + (zoom.x + zoom.width / 2) * ratio,
      halfWidth,
      FRAME.width - halfWidth
    ),
    y: clamp(
      screen.y + (zoom.y + zoom.height / 2) * ratio,
      halfHeight,
      FRAME.height - halfHeight
    ),
    scale,
  };
};

const sameScreen = (a: FrameBox | undefined, b: FrameBox) =>
  a !== undefined && a.x === b.x && a.y === b.y && a.width === b.width;

const samePose = (a: CameraPose, b: CameraPose) =>
  a.x === b.x && a.y === b.y && a.scale === b.scale;

/**
 * The last moment between two times of a take at which the pointer pressed or came to rest outside what a framing
 * shows; null when it stayed inside.
 */
const lastOutside = (
  pointer: FilmPointer,
  pose: CameraPose,
  page: { readonly width: number },
  screen: FrameBox,
  from: number,
  to: number
): number | null => {
  const ratio = screen.width / page.width;
  // A control at the very edge of the picture, with its tooltip or menu past it, counts as outside
  const outside = (x: number, y: number) =>
    Math.abs(screen.x + x * ratio - pose.x) >
      (FRAME.width / 2 - EDGE) / pose.scale ||
    Math.abs(screen.y + y * ratio - pose.y) >
      (FRAME.height / 2 - EDGE) / pose.scale;
  const times = [
    ...pointer.presses
      .filter((press) => outside(press.x, press.y))
      .map((press) => press.t),
    ...pointer.moves
      .filter((move) => outside(move.x1, move.y1))
      .map((move) => move.t1),
  ].filter((time) => time >= from && time <= to);

  return times.length > 0 ? Math.max(...times) : null;
};

/** The stretches of the take a shot plays: its whole stretch with its cuts taken out. */
const clipsOf = (shot: FilmShot) => {
  const clips: { from: number; to: number }[] = [];
  let from = shot.start;

  for (const cut of [...shot.cuts].sort((a, b) => a.from - b.from)) {
    const cutFrom = clamp(cut.from, from, shot.end);
    const cutTo = clamp(cut.to, cutFrom, shot.end);

    if (cutFrom > from) {
      clips.push({ from, to: cutFrom });
    }

    from = cutTo;
  }

  if (shot.end > from || clips.length === 0) {
    clips.push({ from, to: Math.max(from, shot.end) });
  }

  return clips;
};

/** How far into a shot's clips a moment of the take lies, in seconds; a moment inside a cut counts as the cut's start. */
const offsetIn = (
  clips: readonly { readonly from: number; readonly to: number }[],
  takeTime: number
) => {
  let offset = 0;

  for (const clip of clips) {
    if (takeTime <= clip.from) {
      break;
    }

    offset += Math.min(takeTime, clip.to) - clip.from;
  }

  return offset;
};

/**
 * Lays a film out in time: the opening screen with the list of sections, then each section's title screen and shots,
 * then the closing screen, each of the three only when the settings keep it. A shot lasts as long as its clips, its
 * spoken sentence or its caption needs, whichever is longest, and long enough for the camera to arrive and rest after
 * every move; its last frame is held for the difference. The camera moves in on a zoomed shot as soon as the zoomed
 * part stands still, and pulls back under the end of the shot before the one that needs the whole page.
 */
export const createFilmTimeline = ({
  recordings,
  voiceSeconds,
  settings,
}: FilmTimelineProps): FilmTimeline => {
  const first = recordings[0];

  if (!first) {
    throw new Error(
      'The film has no take: the renderer got no film.json. Pass the film.json a recorded take wrote to its output folder.'
    );
  }

  const { camera: cameraSettings, timing } = settings;
  const screens = recordings.map((recording) => screenFor(recording.page));
  const sections = recordings.flatMap((recording, take) =>
    recording.sections.map((section) => ({ section, take }))
  );
  const cards: TimelineCard[] = [];
  const shots: TimelineShot[] = [];
  const camera: CameraStep[] = [{ kind: 'cut', at: 0, pose: WHOLE }];
  const voice: TimelineVoice[] = [];
  const script: { id: string; say: string }[] = [];
  const voiceOf = (id: string) => voiceSeconds.get(id) ?? 0;
  const say = (id: string, text: string | null, at: number) => {
    if (text) {
      script.push({ id, say: text });
    }

    if (voiceSeconds.has(id)) {
      voice.push({ id, at, seconds: voiceOf(id) });
    }
  };
  const readingSeconds = (text: string) =>
    Math.max(
      timing.minShotSeconds,
      text.length * timing.readSecondsPerCharacter
    );
  const titles = sections.map(({ section }) => section.title);
  let clock = 0;
  let zoomed = false;
  let current = WHOLE;
  /** Whether a title screen stands right before the next shot, which then starts under the clearing stage colour. */
  let afterCard = false;
  let lastMoveAt = -Infinity;
  /** When the last shot laid out has nothing more to show or say. */
  let busyUntil = 0;

  if (settings.opening) {
    const openingEnd = snap(
      Math.max(
        3.2 + 0.7 * titles.length,
        0.4 + voiceOf('opening') + timing.breath
      )
    );
    cards.push({
      kind: 'opening',
      number: null,
      title: first.title,
      info: first.info,
      sections: titles,
      veilFrom: 0,
      start: 0,
      end: openingEnd,
    });
    say('opening', first.say, 0.4);
    clock = openingEnd;
    afterCard = true;
  }

  sections.forEach(({ section, take }, index) => {
    const number = index + 1;
    const screen = screens[take] ?? SCREEN;
    const page = recordings[take]?.page ?? PAGE_SIZE;

    if (settings.sectionCards) {
      const cardId = `section-${number}`;
      const cardStart =
        clock === 0 || afterCard ? clock : snap(clock + VEIL_IN);
      const cardEnd = snap(
        cardStart +
          Math.max(
            timing.sectionCardSeconds,
            0.15 + voiceOf(cardId) + timing.breath
          )
      );
      cards.push({
        kind: 'section',
        number,
        title: section.title,
        info: section.info,
        sections: [],
        veilFrom: clock,
        start: cardStart,
        end: cardEnd,
      });
      say(cardId, section.say, cardStart + 0.15);
      camera.push({ kind: 'cut', at: cardStart, pose: WHOLE });
      current = WHOLE;
      zoomed = false;
      clock = cardEnd;
      afterCard = true;
    }

    section.shots.forEach((shot, shotIndex) => {
      const id = `s${number}-${shotIndex + 1}`;
      const clips = clipsOf(shot);
      const clip = clips.reduce(
        (total, part) => total + part.to - part.from,
        0
      );
      const takePointer = recordings[take]?.pointer ?? first.pointer;
      const pose = shot.zoom
        ? poseFor(shot.zoom, page, screen, settings)
        : WHOLE;
      /**
       * When the camera moves in on a zoomed shot, in the take's seconds: once the zoomed part stands still and the
       * pointer has finished whatever it does outside the framing, and no later than the shot is ready.
       */
      const outsidePose = lastOutside(
        takePointer,
        pose,
        page,
        screen,
        shot.start,
        shot.ready
      );
      const zoomAt = Math.min(
        shot.ready,
        Math.max(
          shot.zoomFrom ?? shot.ready,
          outsidePose === null ? -Infinity : outsidePose + AFTER_OUTSIDE
        )
      );
      /**
       * A camera that is moved in pulls back under the end of the shot before, so this shot's first press is not made
       * while the picture still moves or outside what it shows: when the shot shows the whole page, or when the pointer
       * acts outside the old framing before the camera moves to the new one. Not covered, and accepted: a page that
       * changes off camera (a cut) under the old framing before a shot with a zoom of its own, which the timeline
       * cannot see; the process document says how a spec frames that.
       */
      const pullBack =
        zoomed &&
        !afterCard &&
        !samePose(pose, current) &&
        (!shot.zoom ||
          lastOutside(
            takePointer,
            current,
            page,
            screen,
            shot.start,
            zoomAt
          ) !== null);
      const before = shots.at(-1);

      if (pullBack && before) {
        const moveAt = snap(
          Math.max(
            busyUntil,
            lastMoveAt + cameraSettings.moveSeconds + BETWEEN_MOVES
          )
        );
        camera.push({ kind: 'move', at: moveAt, pose: WHOLE });
        current = WHOLE;
        zoomed = false;
        lastMoveAt = moveAt;
        clock = Math.max(
          clock,
          snap(moveAt + cameraSettings.moveSeconds - MOVE_TAIL)
        );
        shots[shots.length - 1] = { ...before, end: clock, restUntil: moveAt };
      }

      const start = clock;
      const previous = shots.at(-1);
      const voiceAt = start + (afterCard ? 0.4 : 0.15);
      let needed = Math.max(
        clip,
        shot.minSeconds ?? 0,
        voiceSeconds.has(id)
          ? voiceAt - start + voiceOf(id) + timing.breath
          : readingSeconds(shot.caption)
      );
      /** When the shot has nothing more to show or say, so the camera may leave it. */
      let busy =
        start +
        Math.max(
          clip,
          voiceSeconds.has(id) ? voiceAt - start + voiceOf(id) : 0
        );
      const moveTo = (pose: CameraPose, at: number, rest: number) => {
        const moveAt = snap(
          Math.max(at, lastMoveAt + cameraSettings.moveSeconds + BETWEEN_MOVES)
        );
        camera.push({ kind: 'move', at: moveAt, pose });
        current = pose;
        lastMoveAt = moveAt;
        needed = Math.max(
          needed,
          moveAt - start + cameraSettings.moveSeconds + rest
        );
        busy = Math.max(busy, moveAt + cameraSettings.moveSeconds + rest);
      };

      if (shot.zoom && samePose(pose, current)) {
        zoomed = true;
      } else if (shot.zoom) {
        moveTo(
          pose,
          start + Math.max(afterCard ? VEIL_OUT : 0, offsetIn(clips, zoomAt)),
          cameraSettings.holdAfterMove
        );
        zoomed = true;
      } else if (zoomed) {
        moveTo(WHOLE, start, 1);
        zoomed = false;
      }

      for (const cue of [...shot.cues].sort((a, b) => a.t - b.t)) {
        const cuePose = cue.zoom
          ? poseFor(cue.zoom, page, screen, settings)
          : WHOLE;

        if (!samePose(cuePose, current)) {
          moveTo(
            cuePose,
            start + offsetIn(clips, cue.t),
            cue.zoom ? cameraSettings.holdAfterMove : 1
          );
          zoomed = cue.zoom !== null;
        }
      }

      const end = snap(start + needed);
      shots.push({
        id,
        take,
        caption: shot.caption,
        section: number,
        start,
        end,
        restUntil: end,
        clips,
        fadeIn:
          previous !== undefined &&
          !afterCard &&
          sameScreen(screens[previous.take], screen),
        pointer: shot.pointer,
      });
      say(id, shot.say, voiceAt);
      clock = end;
      busyUntil = busy;
      afterCard = false;
    });
  });

  if (settings.closing) {
    const closingStart = snap(clock + VEIL_IN);
    const closingEnd = snap(
      closingStart +
        Math.max(timing.closingSeconds, 0.3 + voiceOf('closing') + 1.2)
    );
    cards.push({
      kind: 'closing',
      number: null,
      title: first.closing,
      info: '',
      sections: titles,
      veilFrom: clock,
      start: closingStart,
      end: closingEnd,
    });
    say('closing', first.closingSay, closingStart + 0.3);
    camera.push({ kind: 'cut', at: closingStart, pose: WHOLE });
    clock = closingEnd;
  }

  return {
    seconds: clock,
    cards,
    shots,
    camera,
    voice,
    pointers: recordings.map((recording) => recording.pointer),
    keys: recordings.map((recording) => recording.keys),
    pages: recordings.map((recording) => recording.page),
    screens,
    script,
    settings,
  };
};
