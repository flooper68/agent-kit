import { z } from 'zod';

import { FilmLookSchema } from './film-settings.js';

/** Size of the recorded page in CSS pixels unless a take names its own; captured at {@link CAPTURE_SCALE} times this. */
export const PAGE_SIZE = { width: 1280, height: 720 };

/** How many device pixels a take records per CSS pixel, so the film can zoom into the page without blur. */
export const CAPTURE_SCALE = 3;

/** Frames per second of a take and of the film cut from it. */
export const FPS = 30;

/** The version of `film.json` this tooling writes. A file without one is version 1, which it still reads. */
export const RECORDING_VERSION = 2;

/** A rectangle on the recorded page, in CSS pixels. */
const BoxSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

/**
 * The part of the page the camera moves in on, with the room to leave around it and the furthest to move in when the
 * shot sets them itself.
 */
const ZoomSchema = BoxSchema.extend({
  margin: z.number().optional(),
  max: z.number().optional(),
});

/**
 * One shot of a film: a stretch of the take, from `start` to `end` in seconds, shown under one caption. `ready` is
 * when its loaded state showed; `zoom` is the part of the page the camera moves in on, from `zoomFrom` at the earliest. `cues` move the
 * camera again inside the shot, `cuts` are stretches of the take the film leaves out.
 */
const ShotSchema = z.object({
  caption: z.string(),
  say: z.string().nullable(),
  start: z.number(),
  ready: z.number(),
  end: z.number(),
  zoom: ZoomSchema.nullable(),
  /**
   * The earliest moment of the shot from which the zoomed part stood where it ends up, so the camera may move in before
   * the shot is ready; null when the take did not note it, and the camera then waits for `ready`.
   */
  zoomFrom: z.number().nullable().default(null),
  cues: z
    .array(z.object({ t: z.number(), zoom: ZoomSchema.nullable() }))
    .default([]),
  cuts: z.array(z.object({ from: z.number(), to: z.number() })).default([]),
  /** Whether the drawn pointer shows during the shot; off for a document or a diagram nobody is pointing at. */
  pointer: z.boolean().default(true),
  /** The least the shot lasts in the film, when it should stay longer than its clip, sentence and caption need. */
  minSeconds: z.number().nullable().default(null),
});

/** A section of a film: its title screen and the shots that follow it. */
const SectionSchema = z.object({
  title: z.string(),
  info: z.string(),
  say: z.string().nullable(),
  shots: z.array(ShotSchema),
});

/** The pointer's path during a take, which the film draws on every frame: eased moves and the moments it pressed. */
const PointerSchema = z.object({
  start: z.tuple([z.number(), z.number()]),
  moves: z.array(
    z.object({
      t0: z.number(),
      t1: z.number(),
      x0: z.number(),
      y0: z.number(),
      x1: z.number(),
      y1: z.number(),
    })
  ),
  presses: z.array(z.object({ t: z.number(), x: z.number(), y: z.number() })),
});

/**
 * What a recorded take hands to the renderer, written as `film.json` next to its `take.mp4`: the film's title screen,
 * its sections and shots with their times in the take, the pointer's path, the keys pressed, the size of the recorded
 * page and the look the spec asked for.
 */
export const FilmRecordingSchema = z.object({
  version: z.number().default(1),
  title: z.string(),
  info: z.string(),
  say: z.string().nullable(),
  closing: z.string(),
  closingSay: z.string().nullable(),
  video: z.string(),
  seconds: z.number(),
  page: z.object({ width: z.number(), height: z.number() }).default(PAGE_SIZE),
  sections: z.array(SectionSchema),
  pointer: PointerSchema,
  keys: z.array(z.object({ t: z.number(), key: z.string() })).default([]),
  look: FilmLookSchema.default({}),
});

export type Box = z.infer<typeof BoxSchema>;
export type Zoom = z.infer<typeof ZoomSchema>;
export type FilmShot = z.infer<typeof ShotSchema>;
export type FilmSection = z.infer<typeof SectionSchema>;
export type FilmPointer = z.infer<typeof PointerSchema>;
export type FilmRecording = z.infer<typeof FilmRecordingSchema>;
/** A recording as a file may hold it, a version 1 file included: everything newer is optional. */
export type FilmRecordingFile = z.input<typeof FilmRecordingSchema>;
