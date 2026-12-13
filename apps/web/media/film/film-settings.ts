import { z } from 'zod';

/**
 * How a film looks, moves and sounds. Every value has a default, the film the tooling made before it had settings; a
 * take's `look`, a `--settings` file and the renderer's flags each change only what they name.
 */
export const FilmSettingsSchema = z.object({
  /** The small word above the title on the opening screen, or null for none. */
  label: z.string().nullable(),
  /** The wordmark on the closing screen: an SVG file or null for no mark. */
  wordmark: z.string().nullable(),
  /** Whether the film opens on its title screen with the list of sections. */
  opening: z.boolean(),
  /** Whether each section starts on a title screen of its own. */
  sectionCards: z.boolean(),
  /** Whether the film ends on its closing screen. */
  closing: z.boolean(),
  /** Whether the closing screen shows a picture of each section. */
  closingStills: z.boolean(),
  /** Whether the caption label, the drawn pointer with its click circle, and the pressed keys show. */
  captions: z.boolean(),
  pointer: z.boolean(),
  keys: z.boolean(),
  /** The stage's colours: its middle, the top and bottom of its gradient, and everything written on it. */
  stage: z.object({
    wall: z.string(),
    top: z.string(),
    bottom: z.string(),
    ink: z.string(),
  }),
  camera: z.object({
    /** Seconds a camera move takes; shorter reads as a jolt. */
    moveSeconds: z.number().positive(),
    /** The furthest the camera moves in, unless a shot's zoom names its own. */
    maxZoom: z.number().min(1),
    /** Frame pixels kept free around a zoomed-in part of the page, unless a shot's zoom names its own. */
    margin: z.number().min(0),
    /** Seconds a framing stays after the camera arrives, so what it shows can be read. */
    holdAfterMove: z.number().min(0),
    /** Seconds one shot cross-fades into the next. */
    crossFade: z.number().min(0),
  }),
  timing: z.object({
    /** Seconds a caption needs on screen for each of its characters, with a floor, when no voice sets the pace. */
    readSecondsPerCharacter: z.number().min(0),
    minShotSeconds: z.number().min(0),
    /** Silence left after a spoken sentence before the picture moves on. */
    breath: z.number().min(0),
    /** The least a section's title screen and the closing screen stay. */
    sectionCardSeconds: z.number().positive(),
    closingSeconds: z.number().positive(),
  }),
  sound: z.object({
    /** The music under the film: a file, `'default'` for the generated score, or null for none. */
    music: z.string().nullable(),
    /** How far under the voice the music sits, in decibels. */
    musicUnderVoice: z.number(),
    /** Loudness of a film with a voice, and of one with music alone, in LUFS. */
    loudness: z.number(),
    loudnessMusicOnly: z.number(),
  }),
});

export type FilmSettings = z.infer<typeof FilmSettingsSchema>;

/** Settings that name only what they change. */
export const FilmLookSchema = FilmSettingsSchema.extend({
  stage: FilmSettingsSchema.shape.stage.partial(),
  camera: FilmSettingsSchema.shape.camera.partial(),
  timing: FilmSettingsSchema.shape.timing.partial(),
  sound: FilmSettingsSchema.shape.sound.partial(),
}).partial();

export type FilmLook = z.infer<typeof FilmLookSchema>;

export const DEFAULT_FILM_SETTINGS: FilmSettings = {
  label: 'Walkthrough',
  wordmark: null,
  opening: true,
  sectionCards: true,
  closing: true,
  closingStills: true,
  captions: true,
  pointer: true,
  keys: true,
  stage: { wall: '#E4F0EC', top: '#F3F9F6', bottom: '#CBE4DC', ink: '#103C36' },
  camera: {
    moveSeconds: 2,
    maxZoom: 1.45,
    margin: 90,
    holdAfterMove: 1.8,
    crossFade: 0.3,
  },
  timing: {
    readSecondsPerCharacter: 0.055,
    minShotSeconds: 2.6,
    breath: 0.5,
    sectionCardSeconds: 2,
    closingSeconds: 3,
  },
  sound: {
    music: 'default',
    musicUnderVoice: 11,
    loudness: -16,
    loudnessMusicOnly: -22,
  },
};

/** A group of settings with the values a look names, an undefined one leaving the setting as it is. */
const changed = <Group extends object>(
  group: Group,
  look: Partial<Group> | undefined
): Group => {
  const next = { ...group };

  for (const key in group) {
    const value = look?.[key];

    if (value !== undefined) {
      next[key] = value;
    }
  }

  return next;
};

/** The settings a film is rendered with: the defaults, changed by each look in turn, the later one winning. */
export const resolveFilmSettings = (
  ...looks: readonly FilmLook[]
): FilmSettings =>
  looks.reduce<FilmSettings>(
    (settings, look) => ({
      label: look.label === undefined ? settings.label : look.label,
      wordmark: look.wordmark === undefined ? settings.wordmark : look.wordmark,
      opening: look.opening ?? settings.opening,
      sectionCards: look.sectionCards ?? settings.sectionCards,
      closing: look.closing ?? settings.closing,
      closingStills: look.closingStills ?? settings.closingStills,
      captions: look.captions ?? settings.captions,
      pointer: look.pointer ?? settings.pointer,
      keys: look.keys ?? settings.keys,
      stage: changed(settings.stage, look.stage),
      camera: changed(settings.camera, look.camera),
      timing: changed(settings.timing, look.timing),
      sound: changed(settings.sound, look.sound),
    }),
    DEFAULT_FILM_SETTINGS
  );
