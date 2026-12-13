import { describe, expect, it } from 'vitest';

import {
  type FilmRecording,
  type FilmRecordingFile,
  FilmRecordingSchema,
} from './film-recording.js';
import { DEFAULT_FILM_SETTINGS, resolveFilmSettings } from './film-settings.js';
import { createFilmTimeline, screenFor } from './film-timeline.js';

type ShotFile = FilmRecordingFile['sections'][number]['shots'][number];

const CAMERA_MOVE = DEFAULT_FILM_SETTINGS.camera.moveSeconds;

const shot = (
  id: string,
  start: number,
  end: number,
  overrides: Partial<ShotFile> = {}
): ShotFile => ({
  caption: `Caption of ${id}`,
  say: `Sentence of ${id}.`,
  start,
  ready: start + 1,
  end,
  zoom: null,
  ...overrides,
});

/** A take of two sections, as a version 1 file holds it: the second shot zooms in on a menu. */
const file: FilmRecordingFile = {
  title: 'The sidebar rail',
  info: 'The sidebar folds to a rail of icons.',
  say: 'The sidebar rail.',
  closing: 'More room for the page.',
  closingSay: null,
  video: 'take.mp4',
  seconds: 20,
  sections: [
    {
      title: 'Collapse',
      info: 'One button folds it.',
      say: 'One. Collapse.',
      shots: [
        shot('s1-1', 1, 4),
        shot('s1-2', 5, 8, { zoom: { x: 40, y: 80, width: 300, height: 200 } }),
        shot('s1-3', 9, 12),
      ],
    },
    {
      title: 'Expand',
      info: 'One key brings it back.',
      say: null,
      shots: [shot('s2-1', 13, 16)],
    },
  ],
  pointer: { start: [640, 360], moves: [], presses: [] },
};

const recording: FilmRecording = FilmRecordingSchema.parse(file);

/** The same take with its first section's shots replaced. */
const withShots = (...shots: readonly ShotFile[]): FilmRecording =>
  FilmRecordingSchema.parse({
    ...file,
    sections: [
      { title: 'Collapse', info: 'One button folds it.', say: null, shots },
    ],
  });

describe('createFilmTimeline', () => {
  it('opens on the list of sections, gives each section a title screen and ends on the closing line', () => {
    const timeline = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });

    expect(
      timeline.cards.map((card) => [card.kind, card.title, card.sections])
    ).toEqual([
      ['opening', 'The sidebar rail', ['Collapse', 'Expand']],
      ['section', 'Collapse', []],
      ['section', 'Expand', []],
      ['closing', 'More room for the page.', ['Collapse', 'Expand']],
    ]);
    expect(timeline.shots.map((item) => [item.id, item.section])).toEqual([
      ['s1-1', 1],
      ['s1-2', 1],
      ['s1-3', 1],
      ['s2-1', 2],
    ]);
    expect(timeline.seconds).toBe(timeline.cards.at(-1)?.end);
  });

  it('lays the shots end to end after their section screen, each at least as long as its clip', () => {
    const timeline = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const [first, second, third, fourth] = timeline.shots;
    const [, collapse, expand] = timeline.cards;

    expect(first?.start).toBe(collapse?.end);
    expect(second?.start).toBe(first?.end);
    expect(third?.start).toBe(second?.end);
    expect(expand?.veilFrom).toBe(third?.end);
    expect(fourth?.start).toBe(expand?.end);

    for (const item of timeline.shots) {
      const [clip] = item.clips;
      expect(item.end - item.start).toBeGreaterThanOrEqual(
        (clip?.to ?? 0) - (clip?.from ?? 0) - 1e-6
      );
    }
  });

  it('holds a shot for its spoken sentence when the sentence outlasts the clip', () => {
    const silent = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const narrated = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map([['s1-1', 6]]),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const length = (timeline: typeof silent) =>
      (timeline.shots[0]?.end ?? 0) - (timeline.shots[0]?.start ?? 0);

    expect(length(silent)).toBeCloseTo(3, 1);
    expect(length(narrated)).toBeGreaterThan(6);
    expect(narrated.voice).toEqual([
      { id: 's1-1', at: expect.any(Number), seconds: 6 },
    ]);
  });

  it('moves the camera in once a zoomed shot is ready, rests there, and pulls back before the next shot acts', () => {
    const timeline = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const [, zoomed, after] = timeline.shots;
    const moves = timeline.camera.filter((step) => step.kind === 'move');

    expect(moves).toHaveLength(2);
    expect(moves[0]?.at).toBeCloseTo((zoomed?.start ?? 0) + 1, 1);
    expect(moves[0]?.pose.scale).toBeGreaterThan(1);
    expect((zoomed?.end ?? 0) - (moves[0]?.at ?? 0)).toBeGreaterThanOrEqual(
      CAMERA_MOVE + 1.5
    );
    // The pull-back starts under the end of the zoomed shot and has 0.6 s left when the next shot starts
    expect(moves[1]?.pose).toEqual({ x: 960, y: 540, scale: 1 });
    expect((after?.start ?? 0) - (moves[1]?.at ?? 0)).toBeCloseTo(
      CAMERA_MOVE - 0.6,
      1
    );
    expect(zoomed?.end).toBe(after?.start);
    // The zoomed shot is at rest until the pull-back starts, which is where its still is taken
    expect(zoomed?.restUntil).toBe(moves[1]?.at);
    expect(after?.restUntil).toBe(after?.end);
  });

  it('moves in as soon as the zoomed part stands still, once the pointer is done outside the framing', () => {
    const zoom = { x: 40, y: 80, width: 300, height: 200 };
    const moveOf = (pointer: FilmRecordingFile['pointer']) => {
      const timeline = createFilmTimeline({
        recordings: [
          FilmRecordingSchema.parse({
            ...file,
            sections: [
              {
                title: 'Collapse',
                info: 'One button folds it.',
                say: null,
                shots: [shot('s1-1', 1, 9, { ready: 8, zoom, zoomFrom: 2 })],
              },
            ],
            pointer,
          }),
        ],
        voiceSeconds: new Map(),
        settings: DEFAULT_FILM_SETTINGS,
      });

      return (
        (timeline.camera.find((step) => step.kind === 'move')?.at ?? 0) -
        (timeline.shots[0]?.start ?? 0)
      );
    };

    // Nothing outside the framing: the camera goes when the part stands still, a second into the shot
    expect(
      moveOf({
        start: [640, 360],
        moves: [],
        presses: [{ t: 3, x: 100, y: 150 }],
      })
    ).toBeCloseTo(1, 1);
    // A press far outside the framing at 5 s holds the camera until a moment after it
    expect(
      moveOf({
        start: [640, 360],
        moves: [],
        presses: [{ t: 5, x: 1200, y: 650 }],
      })
    ).toBeCloseTo(4.25, 1);
  });

  it('pulls back before a zoomed shot whose pointer first acts outside the framing the camera is in', () => {
    const timeline = createFilmTimeline({
      recordings: [
        FilmRecordingSchema.parse({
          ...file,
          sections: [
            {
              title: 'Collapse',
              info: 'One button folds it.',
              say: null,
              shots: [
                shot('s1-1', 1, 4, {
                  zoom: { x: 40, y: 80, width: 300, height: 200 },
                }),
                shot('s1-2', 5, 9, {
                  ready: 8,
                  zoom: { x: 900, y: 450, width: 300, height: 200 },
                }),
              ],
            },
          ],
          pointer: {
            start: [640, 360],
            moves: [],
            presses: [{ t: 6, x: 1200, y: 650 }],
          },
        }),
      ],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const moves = timeline.camera.filter((step) => step.kind === 'move');

    expect(moves.map((move) => move.pose.scale > 1)).toEqual([
      true,
      false,
      true,
    ]);
    expect(moves[1]?.at).toBeLessThan(timeline.shots[1]?.start ?? 0);
  });

  it('lists every sentence of the script with its file name, spoken or not', () => {
    const timeline = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });

    expect(timeline.script.map((sentence) => sentence.id)).toEqual([
      'opening',
      'section-1',
      's1-1',
      's1-2',
      's1-3',
      's2-1',
    ]);
    expect(timeline.voice).toEqual([]);
  });

  it('reads a version 1 take as one without cuts, cues, keys or a look, on the usual page', () => {
    expect(recording.version).toBe(1);
    expect(recording.page).toEqual({ width: 1280, height: 720 });
    expect(recording.keys).toEqual([]);
    expect(recording.sections[0]?.shots[0]).toMatchObject({
      cues: [],
      cuts: [],
      pointer: true,
      minSeconds: null,
    });
  });

  it("leaves a shot's cuts out of its clips and places a camera cue by the time left after them", () => {
    const box = { x: 40, y: 80, width: 300, height: 200 };
    const timeline = createFilmTimeline({
      recordings: [
        withShots(
          shot('s1-1', 10, 20, {
            cuts: [{ from: 12, to: 16 }],
            cues: [{ t: 17, zoom: box }],
          })
        ),
      ],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const [only] = timeline.shots;
    const [move] = timeline.camera.filter((step) => step.kind === 'move');

    expect(only?.clips).toEqual([
      { from: 10, to: 12 },
      { from: 16, to: 20 },
    ]);
    // Two seconds before the cut and one after it: the cue falls three seconds into the shot
    expect(move?.at).toBeCloseTo((only?.start ?? 0) + 3, 1);
    expect(move?.pose.scale).toBeGreaterThan(1);
    expect((only?.end ?? 0) - (move?.at ?? 0)).toBeGreaterThanOrEqual(
      CAMERA_MOVE + 1.5
    );
  });

  it('keeps two camera moves inside one shot apart, and pulls back on a cue without a zoom', () => {
    const box = { x: 40, y: 80, width: 300, height: 200 };
    const timeline = createFilmTimeline({
      recordings: [
        withShots(
          shot('s1-1', 1, 6, {
            zoom: box,
            cues: [
              { t: 2.2, zoom: { ...box, x: 700 } },
              { t: 5, zoom: null },
            ],
          })
        ),
      ],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const moves = timeline.camera.filter((step) => step.kind === 'move');

    expect(moves).toHaveLength(3);
    expect((moves[1]?.at ?? 0) - (moves[0]?.at ?? 0)).toBeGreaterThanOrEqual(
      CAMERA_MOVE
    );
    expect(moves[2]?.pose).toEqual({ x: 960, y: 540, scale: 1 });
  });

  it("honours a zoom's own margin and limit over the settings", () => {
    const box = { x: 600, y: 300, width: 80, height: 40 };
    const scaleOf = (zoom: ShotFile['zoom']) =>
      createFilmTimeline({
        recordings: [withShots(shot('s1-1', 1, 4, { zoom }))],
        voiceSeconds: new Map(),
        settings: DEFAULT_FILM_SETTINGS,
      }).camera.find((step) => step.kind === 'move')?.pose.scale;

    expect(scaleOf(box)).toBe(DEFAULT_FILM_SETTINGS.camera.maxZoom);
    expect(scaleOf({ ...box, max: 2 })).toBe(2);
  });

  it('lasts at least as long as a shot asks for', () => {
    const timeline = createFilmTimeline({
      recordings: [withShots(shot('s1-1', 1, 3, { minSeconds: 9 }))],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });

    expect(
      (timeline.shots[0]?.end ?? 0) - (timeline.shots[0]?.start ?? 0)
    ).toBe(9);
  });

  it('lays out a plain clip when the settings turn the title screens off, cross-fading between sections', () => {
    const timeline = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map(),
      settings: resolveFilmSettings({
        opening: false,
        sectionCards: false,
        closing: false,
      }),
    });

    expect(timeline.cards).toEqual([]);
    // The camera still starts on the whole page, and a zoomed shot moves in from there
    expect(timeline.camera[0]).toEqual({
      kind: 'cut',
      at: 0,
      pose: { x: 960, y: 540, scale: 1 },
    });
    expect(timeline.camera.filter((step) => step.kind === 'move')).toHaveLength(
      2
    );
    expect(timeline.shots[0]?.start).toBe(0);
    expect(timeline.shots.map((item) => item.fadeIn)).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(timeline.seconds).toBe(timeline.shots.at(-1)?.end);
    expect(timeline.script.map((sentence) => sentence.id)).toEqual([
      's1-1',
      's1-2',
      's1-3',
      's2-1',
    ]);
  });

  it('cuts between shots that a title screen separates', () => {
    const timeline = createFilmTimeline({
      recordings: [recording],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });

    expect(timeline.shots.map((item) => item.fadeIn)).toEqual([
      false,
      true,
      true,
      false,
    ]);
  });

  it("fits a page of another size into the card's area and frames a zoom on it", () => {
    const phone = FilmRecordingSchema.parse({
      ...file,
      page: { width: 390, height: 720 },
    });
    const timeline = createFilmTimeline({
      recordings: [phone],
      voiceSeconds: new Map(),
      settings: DEFAULT_FILM_SETTINGS,
    });
    const screen = timeline.screens[0];

    expect(screen).toEqual(screenFor({ width: 390, height: 720 }));
    expect(screen?.height).toBeCloseTo(950.6, 0);
    expect((screen?.x ?? 0) + (screen?.width ?? 0) / 2).toBeCloseTo(960, 5);
  });

  it('changes only the settings a look names', () => {
    const settings = resolveFilmSettings(
      { camera: { maxZoom: 2 } },
      { label: null, sound: { music: null } }
    );

    expect(settings.camera).toEqual({
      ...DEFAULT_FILM_SETTINGS.camera,
      maxZoom: 2,
    });
    expect(settings.label).toBeNull();
    expect(settings.sound).toEqual({
      ...DEFAULT_FILM_SETTINGS.sound,
      music: null,
    });
    expect(settings.opening).toBe(true);
  });

  it('refuses to lay out a film without a take', () => {
    expect(() =>
      createFilmTimeline({
        recordings: [],
        voiceSeconds: new Map(),
        settings: DEFAULT_FILM_SETTINGS,
      })
    ).toThrow('The film has no take');
  });
});
