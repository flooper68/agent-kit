import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  type BrowserContext,
  type CDPSession,
  chromium,
  expect,
  type Locator,
  type Page,
  type TestInfo,
} from '@playwright/test';

import {
  type Box,
  CAPTURE_SCALE,
  type FilmPointer,
  type FilmRecording,
  type FilmSection,
  FPS,
  PAGE_SIZE,
  RECORDING_VERSION,
  type Zoom,
} from './film-recording.js';
import type { FilmLook } from './film-settings.js';

const RECORDING = process.env.E2E_RECORD === '1';
const APP_BUSY = '[aria-busy="true"], [data-slot="skeleton"]';

/** A caption longer than this does not fit the film's caption label on one line. */
const MAX_CAPTION_LENGTH = 70;

/** The pauses of a take, in milliseconds. A film or a shot changes the ones it names. */
export interface FilmPace {
  /** Before a shot's first action, so the cut into the shot does not start on a moving pointer. */
  readonly lead: number;
  /** How long a shot's loaded state stays before the shot ends; the film holds its last frame longer when it needs to. */
  readonly hold: number;
  /** Between the pointer arriving on a control and pressing it. */
  readonly beforePress: number;
  /** After a press or a key, before the next action. */
  readonly afterPress: number;
  /** Between typed characters: readable, and short enough not to drag. */
  readonly typeDelay: number;
}

const DEFAULT_PACE: FilmPace = {
  lead: 350,
  hold: 1_600,
  beforePress: 280,
  afterPress: 450,
  typeDelay: 45,
};

/** Extra test time a recorded take gets for its pauses and for encoding its frames. */
const RECORDING_BUDGET_MS = 240_000;

/**
 * Keeps frames coming while the page is still: the screencast sends a frame only when the picture changes and can drop
 * the last one of a burst, which would leave a stale picture in the take until the pointer next moves. A two-pixel dot
 * in the corner flips between two near-identical colours ten times a second; it cannot be seen.
 */
const KEEP_FRAMES_COMING = `
  window.addEventListener('DOMContentLoaded', () => {
    const dot = document.createElement('div')
    dot.style.cssText = 'position:fixed;right:0;bottom:0;width:2px;height:2px;z-index:2147483647;pointer-events:none'
    document.documentElement.appendChild(dot)
    let on = false
    setInterval(() => { on = !on; dot.style.background = on ? '#fefefe' : '#fdfdfd' }, 100)
  })
`;

/** What a film opens and closes with, and how its take is recorded. */
export interface FilmStart {
  /** The feature's name, large on the opening screen. */
  readonly title: string;
  /** One line under the title: what the feature lets someone do. */
  readonly info: string;
  /** The sentence spoken over the opening screen in a narrated cut. */
  readonly say?: string;
  /** The line on the closing screen. */
  readonly closing: string;
  /** The sentence spoken over the closing screen in a narrated cut. */
  readonly closingSay?: string;
  /** Installs the mocks on the take's page before it loads anything. */
  readonly setup: (page: Page) => Promise<void>;
  /** The moment the take's browser believes it is, so dates on the page do not depend on the day of recording. */
  readonly now?: string;
  /**
   * The first page, loaded off camera, with `ready`. Leave both out to start on an empty page with the camera already
   * running: the first shot then opens the first page with {@link Film.open}, and its load is part of the film.
   */
  readonly url?: string;
  /** What shows that the first page has loaded. */
  readonly ready?: (page: Page) => Locator;
  /** The site relative addresses open on; the Playwright project URL when left out. */
  readonly baseURL?: string;
  /** The size of the recorded page in CSS pixels; 1280×720 when left out. The film fits its card to it. */
  readonly page?: { readonly width: number; readonly height: number };
  /** The colour scheme, locale and time zone the page is shown in; light, `en-US` and UTC when left out. */
  readonly colorScheme?: 'light' | 'dark';
  readonly locale?: string;
  readonly timezone?: string;
  /** Whether the page is asked to reduce motion; a film shows the motion unless this is on. */
  readonly reducedMotion?: boolean;
  /**
   * What counts as still loading on this site, as a selector: a shot waits until none of it is in view. The application's
   * loading indicators when left out; null for a site that has none.
   */
  readonly busy?: string | null;
  /** The take's pauses, where they differ from the usual ones. */
  readonly pace?: Partial<FilmPace>;
  /** How the film looks, moves and sounds, where it differs from the usual film; the first take's is the film's. */
  readonly look?: FilmLook;
}

/** The part of the page a shot's camera moves in on. */
export type ShotZoom =
  | Locator
  | Box
  /** The framing of the shot before, for a second shot inside the same dialog or card. */
  | 'same'
  /** A control or a box with the room to leave around it, in frame pixels, and the furthest to move in. */
  | {
      readonly on: Locator | Box;
      readonly margin?: number;
      readonly max?: number;
    };

/** One shot as the script states it. */
export interface ShotScript {
  /** What the viewer does or sees, in the screen's own words; shown under the picture. */
  readonly caption: string;
  /** The sentence spoken over the shot in a narrated cut. */
  readonly say?: string;
  /**
   * The part of the page the camera moves in on once the shot's loaded state shows. A shot without it shows the whole
   * page. {@link Film.zoom} moves the camera again inside the shot.
   */
  readonly zoom?: ShotZoom;
  /** What the shot does; the second argument of {@link Film.shot} when given there. */
  readonly action?: () => Promise<void>;
  /**
   * What shows the shot's result; the third argument of {@link Film.shot} when given there. A function is asked after
   * the action, for something on a page the action opened. It may return a promise instead of a locator, for a result
   * no locator can wait for: a state that shows while the page is already navigating away, which the action has
   * confirmed itself.
   */
  readonly ready?: Locator | ((page: Page) => Locator | Promise<void>);
  /**
   * False when the shot's subject is a loading state: it then waits for `ready` alone, not for loading to end.
   */
  readonly idle?: boolean;
  /** Runs on camera once the result shows, before the shot holds: a second step, or a camera move with `film.zoom`. */
  readonly then?: () => Promise<void>;
  /** This shot's own pauses, and the least it lasts in the film. */
  readonly pace?: Partial<FilmPace>;
  readonly minSeconds?: number;
  /** False to hide the drawn pointer for the shot: a document or a diagram nobody points at. */
  readonly pointer?: boolean;
}

/** A film being recorded, started by {@link startFilm}. */
export interface Film {
  /** The page being recorded: build locators from it. It changes while a tab opened by {@link Film.popup} is shown. */
  readonly page: Page;
  /** Starts a section: its title screen shows the name and one line of information before its shots. */
  readonly section: (title: string, info: string, say?: string) => void;
  /**
   * Records one shot: runs the action, waits until `ready` shows and nothing is loading, then holds the result. The
   * action and `ready` are the second and third argument or part of the script.
   */
  readonly shot: (
    script: ShotScript,
    action?: () => Promise<void>,
    ready?: Locator
  ) => Promise<void>;
  /** Moves the pointer to the control and clicks it. */
  readonly click: (target: Locator) => Promise<void>;
  /** Moves the pointer onto the control and leaves it there. */
  readonly hover: (target: Locator) => Promise<void>;
  /** Clicks the field and types the text at a readable speed; `clear` empties the field first. */
  readonly type: (
    target: Locator,
    text: string,
    options?: { delay?: number; clear?: boolean }
  ) => Promise<void>;
  /** Presses a key or a combination, such as `Escape`, `[` or `Meta+K`; the film shows it as a key cap. */
  readonly press: (key: string) => Promise<void>;
  /**
   * Scrolls smoothly: by this many pixels, or until the control is in the middle of the page. `within` is the
   * scrolling container, which the pointer moves onto first; the page under the pointer scrolls when left out.
   */
  readonly scroll: (
    target: number | Locator,
    options?: { within?: Locator }
  ) => Promise<void>;
  /** Presses on one control, moves to the other and lets go. */
  readonly drag: (from: Locator, to: Locator) => Promise<void>;
  /** Opens a select and picks the option with this name. */
  readonly select: (field: Locator, option: string) => Promise<void>;
  /**
   * Opens an address on camera: the load, its loading state and the page arriving are part of the shot. Wait for what
   * the shot shows with its `ready`.
   */
  readonly open: (url: string) => Promise<void>;
  /**
   * Shows a local document as the recorded page: a file (HTML or an image), or HTML markup. For an email rendered to a
   * file or a diagram.
   */
  readonly show: (source: string) => Promise<void>;
  /**
   * Runs an action that opens a new tab and moves the recording to that tab, which becomes {@link Film.page}.
   * {@link Film.closePopup} closes it and returns to the page before.
   */
  readonly popup: (action: () => Promise<void>) => Promise<Page>;
  readonly closePopup: () => Promise<void>;
  /** Moves the camera in on a part of the page from this moment of the shot, or back out to the whole page. */
  readonly zoom: (target: Exclude<ShotZoom, 'same'>) => Promise<void>;
  readonly zoomOut: () => void;
  /**
   * Runs an action off camera inside a shot: the film leaves the stretch out. With `afterInput` the stretch starts
   * right after the last click or key press, so what it set off (a page load, a loading screen, the page behind a
   * closing dialog) is left out with it.
   */
  readonly cut: (
    action: () => Promise<void>,
    options?: { afterInput?: boolean }
  ) => Promise<void>;
  /** Waits on camera until something shows that arrives by itself, such as a status that changes. */
  readonly wait: (target: Locator) => Promise<void>;
  /** Waits on camera for this many milliseconds, when what the shot shows is the time passing. */
  readonly pause: (ms: number) => Promise<void>;
  /** Stops the take and writes `take.mp4` and `film.json` to the test's output folder. */
  readonly finish: () => Promise<void>;
}

const waitUntilLoaded = async (
  page: Page,
  ready: Locator,
  busy: string | null
) => {
  await expect(ready).toBeVisible();

  if (busy !== null) {
    await expect(page.locator(busy).locator('visible=true')).toHaveCount(0);
  }
};

const easeInOut = (progress: number) =>
  progress < 0.5 ? 2 * progress * progress : 1 - (-2 * progress + 2) ** 2 / 2;

/** Where the camera was at the end of a shot: its last move inside the shot, or the framing it opened with. */
const sameZoom = (
  previous: FilmSection['shots'][number] | undefined
): Zoom | null => {
  const lastCue = previous?.cues.at(-1);

  return lastCue ? lastCue.zoom : (previous?.zoom ?? null);
};

const isLocator = (target: Locator | Box): target is Locator =>
  'boundingBox' in target;

/** The box a zoom names, which has to be wholly on screen to be filmed, with the margin and limit it sets itself. */
const zoomOf = async (
  zoom: Exclude<ShotZoom, 'same'>,
  caption: string,
  page: { readonly width: number; readonly height: number }
): Promise<Zoom> => {
  const { on, margin, max } =
    'on' in zoom ? zoom : { on: zoom, margin: undefined, max: undefined };

  if (isLocator(on)) {
    await expect(on).toBeVisible();
    // A dialog or a menu still rising into place would be framed where it was, not where it comes to rest
    await on.evaluate((element) =>
      Promise.all(
        element
          .getAnimations({ subtree: true })
          .filter(
            (animation) =>
              animation.effect?.getComputedTiming().iterations !== Infinity
          )
          .map((animation) => animation.finished.catch(() => undefined))
      )
    );
  }

  const box = isLocator(on) ? await on.boundingBox() : on;

  if (
    !box ||
    box.y < 0 ||
    box.x < 0 ||
    box.y + box.height > page.height ||
    box.x + box.width > page.width
  ) {
    throw new Error(
      `The shot "${caption}" zooms on something that is not wholly on screen, so the camera would move in on a cut-off picture. Scroll it into view inside the shot's action with film.scroll. Something taller or wider than the page cannot be zoomed on whole: zoom on the part of it the sentence is about, or pass a box in page pixels.`
    );
  }

  return {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    ...(margin === undefined ? {} : { margin }),
    ...(max === undefined ? {} : { max }),
  };
};

/** Where a control stands right now, without waiting for it; null while it is not on the page. */
const boxNow = (target: Locator): Promise<Box | null> =>
  target
    .evaluateAll((elements) => {
      const box = elements[0]?.getBoundingClientRect();

      return box && box.width > 0 && box.height > 0
        ? { x: box.x, y: box.y, width: box.width, height: box.height }
        : null;
    })
    .catch(() => null);

const sameBox = (a: Box | null, b: Box) =>
  a !== null &&
  Math.abs(a.x - b.x) < 2 &&
  Math.abs(a.y - b.y) < 2 &&
  Math.abs(a.width - b.width) < 2 &&
  Math.abs(a.height - b.height) < 2;

/** The earliest noted moment from which the zoomed part stood where the shot's result shows it; `ready` when none. */
const stillFrom = (
  seen: readonly { readonly t: number; readonly box: Box | null }[],
  zoom: Box,
  ready: number
) => {
  let from = ready;

  for (const sample of [...seen].reverse()) {
    if (!sameBox(sample.box, zoom)) {
      break;
    }

    from = sample.t;
  }

  return from;
};

const centreOf = async (
  target: Locator
): Promise<readonly [number, number]> => {
  await target.scrollIntoViewIfNeeded();
  const box = await target.boundingBox();

  if (!box) {
    throw new Error(
      'The pointer has nowhere to go: the control has no box on the page, so it is hidden or detached. Wait for it to show before the action that uses it.'
    );
  }

  return [box.x + box.width / 2, box.y + box.height / 2];
};

/**
 * Turns the frames the screencast sent, each stamped with the moment the browser drew it (or its arrival, when the
 * frame does not say), into a take at a constant frame rate: every output frame shows the newest picture drawn by its
 * time. Both stamps are wall-clock seconds, the clock the shot and pointer times are read from.
 */
const encodeTake = (
  folder: string,
  frames: readonly { readonly file: string; readonly at: number }[],
  end: number,
  page: { readonly width: number; readonly height: number }
) => {
  const first = frames[0];

  if (!first) {
    throw new Error(
      'The take has no frames: the screencast sent none before the take ended. Check that the page loaded and that E2E_RECORD=1 is set.'
    );
  }

  const count = Math.max(1, Math.round((end - first.at) * FPS));
  const lines: string[] = [];
  let index = 0;

  for (let frame = 0; frame < count; frame += 1) {
    const time = first.at + frame / FPS;

    while (
      index + 1 < frames.length &&
      (frames[index + 1]?.at ?? Infinity) <= time
    ) {
      index += 1;
    }

    lines.push(
      `file 'frames/${frames[index]?.file ?? first.file}'`,
      `duration ${(1 / FPS).toFixed(6)}`
    );
  }

  writeFileSync(`${folder}/frames.txt`, lines.join('\n') + '\n');
  const width = page.width * CAPTURE_SCALE;
  const height = page.height * CAPTURE_SCALE;
  execFileSync(
    'ffmpeg',
    [
      ...[
        '-loglevel',
        'error',
        '-y',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        'frames.txt',
      ],
      ...[
        '-vf',
        `scale=${width}:${height}:in_range=pc:out_range=tv,fps=${FPS},format=yuv420p`,
      ],
      ...[
        '-c:v',
        'libx264',
        '-crf',
        '12',
        '-preset',
        'fast',
        '-movflags',
        '+faststart',
        'take.mp4',
      ],
    ],
    { cwd: folder }
  );
  rmSync(`${folder}/frames`, { recursive: true, force: true });
  rmSync(`${folder}/frames.txt`, { force: true });
};

/**
 * Records a take for a film in a browser of its own: the page at {@link CAPTURE_SCALE} times its size, with the
 * pointer's path, the keys pressed and every shot's times written beside it for the renderer (`bun run film:render`),
 * which adds the title screens, the stage, the camera, the pointer and the sound.
 *
 * The first page loads off camera when the start names it, and on camera in the first shot otherwise. The take can
 * open any site, follow a link into a new tab and show a local document.
 *
 * Records only under `E2E_RECORD`; otherwise the shots run as a plain test without pauses, which is the rehearsal.
 * Every pointer action goes through the film (`click`, `hover`, `type`, `press`, `scroll`, `drag`, `select`), because
 * the renderer draws the pointer from what they log.
 */
export const startFilm = async (
  testInfo: TestInfo,
  start: FilmStart
): Promise<Film> => {
  if ((start.url === undefined) !== (start.ready === undefined)) {
    throw new Error(
      'A film starts either on a loaded page, with both url and ready, or on an empty page with neither, where the first shot opens the first page with film.open. Give both or leave both out.'
    );
  }

  const folder = testInfo.outputPath();
  const size = start.page ?? PAGE_SIZE;

  if (size.width % 2 !== 0 || size.height % 2 !== 0) {
    throw new Error(
      `The page size ${size.width}×${size.height} has an odd side, which the take's video cannot be encoded at. Use even numbers, such as ${size.width + (size.width % 2)}×${size.height + (size.height % 2)}.`
    );
  }
  const busy = start.busy === undefined ? APP_BUSY : start.busy;
  const pace: FilmPace = { ...DEFAULT_PACE, ...start.pace };
  const browser = await chromium.launch({
    channel: process.env.FILM_BROWSER,
    args: RECORDING ? [`--force-device-scale-factor=${CAPTURE_SCALE}`] : [],
  });
  const context: BrowserContext = await browser.newContext({
    viewport: size,
    baseURL: start.baseURL ?? testInfo.project.use.baseURL,
    colorScheme: start.colorScheme ?? 'light',
    locale: start.locale ?? 'en-US',
    timezoneId: start.timezone ?? 'UTC',
    reducedMotion: start.reducedMotion ? 'reduce' : 'no-preference',
  });
  const first = await context.newPage();
  /** The page being recorded, and the pages it will return to when the tabs opened over them close. */
  let page = first;
  const below: Page[] = [];
  // A take that fails leaves no browser behind: the test's own fixtures do not know about this one
  const closeOnFailure = async <Result>(work: () => Promise<Result>) => {
    try {
      return await work();
    } catch (error) {
      await browser.close();

      throw error;
    }
  };

  await closeOnFailure(async () => {
    if (start.now) {
      await first.clock.setFixedTime(start.now);
      // The fixed clock leaves `performance.now()` counting from the start of the take, not from each page's load as a
      // browser does, so a page loaded later in the take would believe it had been loading all along
      await context.addInitScript(() => {
        const sinceTakeStart = performance.now.bind(performance);
        const loadedAt = sinceTakeStart();
        performance.now = () => sinceTakeStart() - loadedAt;
      });
    }

    await start.setup(first);
  });

  if (RECORDING) {
    testInfo.setTimeout(testInfo.timeout + RECORDING_BUDGET_MS);
    await context.addInitScript(KEEP_FRAMES_COMING);
  }

  await closeOnFailure(async () => {
    if (start.url !== undefined && start.ready) {
      await first.goto(start.url);
      await waitUntilLoaded(first, start.ready(first), busy);
    } else {
      // An empty white page for the camera to start on; the first shot opens the first page
      await first.goto(
        'data:text/html,<!doctype html><html><body style="background:%23fff"></body></html>'
      );
    }
  });

  const frames: { file: string; at: number }[] = [];
  const writes: Promise<void>[] = [];
  const sections: FilmSection[] = [];
  const keys: { t: number; key: string }[] = [];
  const pointer: FilmPointer = {
    start: [size.width / 2, size.height / 2],
    moves: [],
    presses: [],
  };
  let position: readonly [number, number] = pointer.start;
  let startedAt = Date.now();
  /** The camera moves and the cuts of the shot being recorded; null between shots. */
  let shooting: {
    caption: string;
    cues: { t: number; zoom: Zoom | null }[];
    cuts: { from: number; to: number }[];
    /** Notes where the part the shot zooms on stands right now; called before every input of the shot. */
    noteZoom: () => Promise<void>;
  } | null = null;
  let documents = 0;
  const seconds = () => Math.round(Date.now() - startedAt) / 1000;
  const pause = async (ms: number) => {
    if (RECORDING) {
      await page.waitForTimeout(ms);
    }
  };

  const sessions = new Map<Page, CDPSession>();
  /** Points the camera at a page: its frames, and no other page's, go into the take from here on. */
  const record = async (target: Page) => {
    if (!RECORDING) {
      return;
    }

    const before = frames.length;
    let session = sessions.get(target);

    if (!session) {
      session = await context.newCDPSession(target);
      const cdp = session;
      sessions.set(target, cdp);
      cdp.on('Page.screencastFrame', (event) => {
        void cdp
          .send('Page.screencastFrameAck', { sessionId: event.sessionId })
          .catch(() => undefined);

        if (target !== page) {
          return;
        }

        const file = `${String(frames.length).padStart(6, '0')}.jpg`;
        const arrived = Date.now() / 1000;
        // The moment the browser drew the frame, when it says so: arrival comes later by an uneven delay, which shows
        // as a stutter in anything that moves steadily, such as a scroll
        const drawn = event.metadata.timestamp;
        const at =
          drawn !== undefined && drawn <= arrived && arrived - drawn < 1
            ? drawn
            : arrived;
        frames.push({ file, at: Math.max(at, frames.at(-1)?.at ?? 0) });
        writes.push(
          writeFile(
            `${folder}/frames/${file}`,
            Buffer.from(event.data, 'base64')
          )
        );
      });
    }

    await session.send('Page.startScreencast', {
      format: 'jpeg',
      quality: 92,
      everyNthFrame: 1,
    });
    await expect
      .poll(() => frames.length, {
        message: 'the screencast sends a frame of the page now being recorded',
      })
      .toBeGreaterThan(before);
  };
  const stopRecording = async (target: Page) => {
    await sessions
      .get(target)
      ?.send('Page.stopScreencast')
      .catch(() => undefined);
  };

  if (RECORDING) {
    mkdirSync(`${folder}/frames`, { recursive: true });
    await closeOnFailure(() => record(first));
    startedAt = Math.round((frames[0]?.at ?? Date.now() / 1000) * 1000);
  }

  await page.mouse.move(position[0], position[1]);

  const moveTo = async (target: Locator) => {
    await shooting?.noteZoom();
    const [x, y] = await centreOf(target);

    if (!RECORDING) {
      await page.mouse.move(x, y);
      position = [x, y];

      return;
    }

    const [fromX, fromY] = position;
    const duration = Math.max(
      380,
      Math.min(820, 260 + Math.hypot(x - fromX, y - fromY) * 0.85)
    );
    const t0 = seconds();
    const began = Date.now();

    for (;;) {
      const progress = Math.min(1, (Date.now() - began) / duration);
      const eased = easeInOut(progress);
      await page.mouse.move(
        fromX + (x - fromX) * eased,
        fromY + (y - fromY) * eased
      );

      if (progress >= 1) {
        break;
      }

      await page.waitForTimeout(12);
    }

    pointer.moves.push({
      t0,
      t1: t0 + duration / 1000,
      x0: fromX,
      y0: fromY,
      x1: x,
      y1: y,
    });
    position = [x, y];
  };

  const press = async () => {
    await pause(pace.beforePress);
    pointer.presses.push({ t: seconds(), x: position[0], y: position[1] });
    await page.mouse.down();
    await pause(90);
  };

  const click = async (target: Locator) => {
    await moveTo(target);
    await press();
    await page.mouse.up();
    await pause(pace.afterPress);
    await shooting?.noteZoom();
  };

  const pressKey = async (key: string) => {
    await shooting?.noteZoom();
    keys.push({ t: seconds(), key });
    await page.keyboard.press(key);
    await pause(pace.afterPress);
    await shooting?.noteZoom();
  };

  const wheel = async (pixels: number) => {
    const direction = pixels > 0 ? 1 : -1;

    for (let left = Math.abs(pixels); left > 0; left -= 15) {
      await page.mouse.wheel(0, direction * Math.min(15, left));
      await pause(16);
    }
  };

  /**
   * Scrolls what is under the pointer by this many pixels in one eased glide, drawn by the page on its own frames, and
   * answers how far it went. Wheel events instead arrive in steps the page animates one by one, which films as a
   * stutter.
   */
  const glide = async (pixels: number) => {
    const duration = RECORDING
      ? Math.max(500, Math.min(1_600, 350 + Math.abs(pixels) * 1.1))
      : 0;
    const moved = await page.evaluate(
      ({ x, y, by, ms }) =>
        new Promise<number>((done) => {
          const scrolls = (element: Element) =>
            /auto|scroll|overlay/.test(getComputedStyle(element).overflowY) &&
            element.scrollHeight > element.clientHeight + 1 &&
            (by > 0
              ? element.scrollTop + element.clientHeight <
                element.scrollHeight - 1
              : element.scrollTop > 0);
          let under = document.elementFromPoint(x, y);

          while (under && !scrolls(under)) {
            under = under.parentElement;
          }

          const scroller = under ?? document.scrollingElement;

          if (!scroller) {
            done(0);

            return;
          }

          const from = scroller.scrollTop;
          const to = Math.max(
            0,
            Math.min(scroller.scrollHeight - scroller.clientHeight, from + by)
          );
          const place = (top: number) => {
            scroller.scrollTo({ top, behavior: 'instant' });
          };
          let settled = false;
          const settle = () => {
            if (!settled) {
              settled = true;
              place(to);
              done(to - from);
            }
          };

          if (ms === 0 || to === from) {
            settle();

            return;
          }

          let began: number | null = null;
          const step = (now: number) => {
            began ??= now;
            const progress = Math.min(1, (now - began) / ms);

            if (settled) {
              return;
            }

            if (progress >= 1) {
              settle();

              return;
            }

            // Ease in and out along a sine: no jolt at either end
            place(
              from + (to - from) * (0.5 - Math.cos(Math.PI * progress) / 2)
            );
            requestAnimationFrame(step);
          };
          requestAnimationFrame(step);
          // A page that stops drawing frames still ends where the scroll was going
          setTimeout(settle, ms + 1_000);
        }),
      { x: position[0], y: position[1], by: pixels, ms: duration }
    );
    // The pointer has not moved, but what is under it has: the page learns what it now hovers
    await page.mouse.move(position[0], position[1]);
    await pause(120);

    return moved;
  };

  /** Scrolls by this many pixels: in a glide, or with the wheel where nothing under the pointer scrolls by itself. */
  const scrollBy = async (pixels: number) => {
    if (pixels !== 0 && (await glide(pixels)) === 0) {
      await wheel(pixels);
    }

    await shooting?.noteZoom();
  };

  const inShot = (what: string) => {
    if (!shooting) {
      throw new Error(
        `${what} belongs to a shot: call it inside the shot's action or its \`then\`, so the film knows which shot it changes.`
      );
    }

    return shooting;
  };

  const section = (title: string, info: string, say?: string) => {
    sections.push({ title, info, say: say ?? null, shots: [] });
  };

  const shot = async (
    script: ShotScript,
    givenAction?: () => Promise<void>,
    givenReady?: Locator
  ) => {
    const current = sections.at(-1);
    const action = givenAction ?? script.action;
    const ready = givenReady ?? script.ready;

    if (!current) {
      throw new Error(
        `The shot "${script.caption}" has no section: a film's shots sit under section title screens. Call film.section(title, info) before the first shot.`
      );
    }

    if (!action || !ready) {
      throw new Error(
        `The shot "${script.caption}" has no ${action ? 'ready' : 'action'}: a shot runs an action and waits for what shows its result. Give both, as the second and third argument or in the script.`
      );
    }

    if (script.caption.length > MAX_CAPTION_LENGTH) {
      throw new Error(
        `The caption "${script.caption}" has ${script.caption.length} characters. Longer than ${MAX_CAPTION_LENGTH} it does not fit the film's caption label. Say the shot in fewer words.`
      );
    }

    const shotPace = { ...pace, ...script.pace };
    await pause(shotPace.lead);
    const shotStart = seconds();
    const zoomOn =
      script.zoom === undefined || script.zoom === 'same'
        ? null
        : 'on' in script.zoom
          ? script.zoom.on
          : script.zoom;
    /** Where the zoomed part stood at each input of the shot: the camera may move in once it stands still. */
    const zoomSeen: { t: number; box: Box | null }[] = [];
    const noteZoom = async () => {
      if (zoomOn) {
        zoomSeen.push({
          t: seconds(),
          box: isLocator(zoomOn) ? await boxNow(zoomOn) : zoomOn,
        });
      }
    };
    shooting = { caption: script.caption, cues: [], cuts: [], noteZoom };

    try {
      await noteZoom();
      await action();
      const result = typeof ready === 'function' ? ready(page) : ready;

      if (result instanceof Promise) {
        await result;
      } else {
        await waitUntilLoaded(
          page,
          result,
          script.idle === false ? null : busy
        );
      }

      const shotReady = seconds();
      const zoom =
        script.zoom === undefined
          ? null
          : script.zoom === 'same'
            ? sameZoom(current.shots.at(-1))
            : await zoomOf(script.zoom, script.caption, size);
      // A box in page pixels says nothing about whether what it frames has settled: the camera waits for `ready`
      const zoomFrom =
        zoom && zoomOn && isLocator(zoomOn)
          ? stillFrom(zoomSeen, zoom, shotReady)
          : null;

      await script.then?.();
      await pause(shotPace.hold);
      current.shots.push({
        caption: script.caption,
        say: script.say ?? null,
        start: shotStart,
        ready: shotReady,
        end: seconds(),
        zoom,
        zoomFrom,
        cues: shooting.cues,
        cuts: shooting.cuts,
        pointer: script.pointer ?? true,
        minSeconds: script.minSeconds ?? null,
      });
      if (!RECORDING) {
        const name = String(
          sections.reduce((count, section) => count + section.shots.length, 0)
        ).padStart(3, '0');
        await page.screenshot({ path: testInfo.outputPath(name + '.png') });
      }
    } finally {
      shooting = null;
    }
  };

  const finish = async () => {
    const end = Date.now() / 1000;

    try {
      if (RECORDING) {
        await stopRecording(page);
        await Promise.all(writes);
      }
    } finally {
      await browser.close();
    }

    if (!RECORDING) {
      return;
    }

    encodeTake(folder, frames, end, size);
    const recording: FilmRecording = {
      version: RECORDING_VERSION,
      title: start.title,
      info: start.info,
      say: start.say ?? null,
      closing: start.closing,
      closingSay: start.closingSay ?? null,
      video: 'take.mp4',
      seconds: end - startedAt / 1000,
      page: size,
      sections,
      pointer,
      keys,
      look: start.look ?? {},
    };
    await writeFile(`${folder}/film.json`, JSON.stringify(recording, null, 2));
  };

  /** Makes a page the one being recorded, with the pointer where the film last drew it. */
  const switchTo = async (target: Page) => {
    await stopRecording(page);
    page = target;
    await target.bringToFront();
    await target.mouse.move(position[0], position[1]);
    await record(target);
  };

  return {
    get page() {
      return page;
    },
    section,
    shot: (script, action, ready) =>
      closeOnFailure(() => shot(script, action, ready)),
    click,
    hover: moveTo,
    type: async (target, text, options = {}) => {
      await click(target);

      if (options.clear) {
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.press('Backspace');
      }

      await page.keyboard.type(text, {
        delay: RECORDING ? (options.delay ?? pace.typeDelay) : 0,
      });
      await pause(350);
      await shooting?.noteZoom();
    },
    press: pressKey,
    scroll: async (target, options = {}) => {
      if (options.within) {
        await moveTo(options.within);
      }

      if (typeof target === 'number') {
        await scrollBy(target);

        return;
      }

      const box = await target.boundingBox();

      if (box) {
        await scrollBy(Math.round(box.y + box.height / 2 - size.height / 2));
      }

      // What neither the glide nor the wheel could reach, because the pointer was over something else, is brought
      // into view at once
      await target.scrollIntoViewIfNeeded();
    },
    drag: async (from, to) => {
      await moveTo(from);
      await press();
      await moveTo(to);
      await pause(120);
      await page.mouse.up();
      await pause(pace.afterPress);
    },
    select: async (field, option) => {
      await click(field);
      await click(page.getByRole('option', { name: option, exact: true }));
    },
    open: async (url) => {
      // Returns once the address has answered: the load that follows is what the shot films
      await page.goto(url, { waitUntil: 'commit' });
    },
    show: async (source) => {
      let file = resolve(source);

      if (!existsSync(file)) {
        if (!source.trimStart().startsWith('<')) {
          throw new Error(
            `The document ${file} does not exist. film.show takes the path of a file, or HTML markup starting with "<".`
          );
        }

        documents += 1;
        file = `${folder}/document-${documents}.html`;
        mkdirSync(folder, { recursive: true });
        writeFileSync(file, source);
      }

      await page.goto(pathToFileURL(file).href);
    },
    popup: async (action) => {
      const opening = context
        .waitForEvent('page', { timeout: 15_000 })
        .catch(() => null);
      await action();
      const opened = await opening;

      if (!opened) {
        throw new Error(
          'The action given to film.popup opened no new tab within 15 seconds. Use it for a link or button that opens one; a link that stays in the tab is a plain film.click.'
        );
      }

      await opened.waitForLoadState('domcontentloaded');
      below.push(page);
      await switchTo(opened);

      return opened;
    },
    closePopup: async () => {
      const back = below.pop();

      if (!back) {
        throw new Error(
          'There is no tab to close: film.closePopup returns from a tab that film.popup opened, and none is open.'
        );
      }

      const closing = page;
      await switchTo(back);
      await closing.close();
    },
    zoom: async (target) => {
      const current = inShot('film.zoom');
      current.cues.push({
        t: seconds(),
        zoom: await zoomOf(target, current.caption, size),
      });
    },
    zoomOut: () => {
      inShot('film.zoomOut').cues.push({ t: seconds(), zoom: null });
    },
    cut: async (action, options = {}) => {
      const current = inShot('film.cut');
      const now = seconds();
      const input = Math.max(
        pointer.presses.at(-1)?.t ?? -Infinity,
        keys.at(-1)?.t ?? -Infinity
      );
      // A moment after the click or the key, so the input itself is still seen
      const from =
        options.afterInput && now - input < 2
          ? Math.min(now, input + 0.15)
          : now;
      await action();
      current.cuts.push({ from, to: seconds() });
    },
    wait: async (target) => {
      await expect(target).toBeVisible();
    },
    pause,
    finish,
  };
};
