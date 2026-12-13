import { execFileSync, spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from '@playwright/test';

import { createFilmPage } from './film-page.js';
import {
  type FilmRecording,
  FilmRecordingSchema,
  FPS,
} from './film-recording.js';
import {
  type FilmLook,
  FilmLookSchema,
  type FilmSettings,
  resolveFilmSettings,
} from './film-settings.js';
import { createFilmSound } from './film-sound.js';
import {
  createFilmTimeline,
  type FilmTimeline,
  FRAME,
} from './film-timeline.js';

// Renders a film from recorded takes: title screens, the page on the stage, camera, pointer, captions, keys, voice and
// music.
//   bun run film:render <film.json>… --out <film.mp4> [--narration <folder>] [--music <file> | --no-music]
//     [--settings <file.json>] [--stills <folder>] [--draft]
// The film's settings are the defaults, changed by the first take's `look`, then by the --settings file, then by the
// music flags. Writes the film, its sections and shots with their times (<film>.md), a contact sheet
// (<film>.sheet.jpg) and the check's result (<film>.check.json); exits 1 when a check fails. --stills also writes a
// picture of every shot at rest. --draft draws every other frame at a lower quality and skips the checks, for looking
// at the pacing. Needs ffmpeg and Playwright Chromium.

/** How many times the screen's width on the stage a take's frames are cut at, so a zoomed-in picture stays sharp. */
const CLIP_SCALE = 2;

/** Two consecutive frames further apart than this, in mean grey levels, inside a hold are a visible flicker. */
const HOLD_FLICKER = 0.05;

/**
 * The same for a caption, which holds while the page above it may be moving: a loading mark or a status at work makes
 * the encoder round the still label a fraction of a grey level differently from frame to frame, far below anything
 * visible. A caption that really changed or jumped measures in whole levels.
 */
const CAPTION_FLICKER = 0.15;

/** Silence longer than this between two spoken sentences reads as the narration having stopped. */
const MAX_SILENCE_SECONDS = 6;

/** The start of the caption label, which every caption is long enough to cover, checked for flicker while a shot holds. */
const CAPTION_REGION = { x: 40, y: 1010, width: 60, height: 44 };

/** The track every film plays under its picture, unless `--music` names another or `--no-music` turns it off. */
import { createScore } from './score.js';

/** One measured stretch of the film in which nothing should move. */
interface HoldResult {
  readonly name: string;
  readonly from: number;
  readonly to: number;
  readonly worst: number;
  readonly passed: boolean;
}

const run = (command: string, args: readonly string[], cwd?: string) =>
  execFileSync(command, [...args], {
    cwd,
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 1 << 28,
  }).toString();

const errorStream = (command: string, args: readonly string[]) =>
  spawnSync(command, [...args], { encoding: 'utf8', maxBuffer: 1 << 28 })
    .stderr;

const probeSeconds = (file: string) =>
  Number(
    run('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      file,
    ])
  );

const formatTime = (seconds: number) => {
  const whole = Math.floor(seconds);

  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};

const readRecordings = (files: readonly string[]) =>
  files.map((file) => ({
    folder: dirname(resolve(file)),
    recording: FilmRecordingSchema.parse(
      JSON.parse(readFileSync(file, 'utf8'))
    ),
  }));

/** Every id a sentence can have in these takes, in the order the film speaks them. */
const sentenceIds = (recordings: readonly FilmRecording[]) => {
  const sections = recordings.flatMap((recording) => recording.sections);

  return [
    'opening',
    ...sections.flatMap((section, index) => [
      `section-${index + 1}`,
      ...section.shots.map((_, shot) => `s${index + 1}-${shot + 1}`),
    ]),
    'closing',
  ];
};

const readVoiceSeconds = (narration: string | null, ids: readonly string[]) => {
  const lengths = new Map<string, number>();

  if (narration === null) {
    return lengths;
  }

  if (
    !existsSync(narration) ||
    !ids.some((id) => existsSync(join(narration, `${id}.wav`)))
  ) {
    throw new Error(
      `The narration folder ${narration} holds no voice file for this film: the renderer looks for <id>.wav, such as ${ids[0] ?? 'opening'}.wav. Check the folder's path and that the files are WAV and named by id, or leave --narration out for a film without a voice.`
    );
  }

  for (const id of ids) {
    const file = join(narration, `${id}.wav`);

    if (existsSync(file)) {
      lengths.set(id, probeSeconds(file));
    }
  }

  return lengths;
};

const cutFrames = (
  timeline: FilmTimeline,
  takes: readonly {
    readonly folder: string;
    readonly recording: FilmRecording;
  }[],
  work: string
) => {
  const frames: Record<string, { folder: string; count: number }> = {};

  for (const shot of timeline.shots) {
    const take = takes[shot.take];

    if (!take) {
      throw new Error(
        `Shot ${shot.id} names take ${shot.take}, which was not passed to the renderer.`
      );
    }

    const folder = join(work, 'clips', shot.id);
    mkdirSync(folder, { recursive: true });
    const width =
      Math.round(
        ((timeline.screens[shot.take]?.width ?? FRAME.width) * CLIP_SCALE) / 2
      ) * 2;

    // A shot's clips land in one folder, numbered on from each other, so the film plays them end to end
    for (const clip of shot.clips) {
      const length = Math.max(clip.to - clip.from, 1 / FPS).toFixed(4);
      run('ffmpeg', [
        ...['-loglevel', 'error', '-y', '-ss', String(clip.from), '-t', length],
        ...['-i', join(take.folder, take.recording.video)],
        ...['-vf', `fps=${FPS},scale=${width}:-2:flags=lanczos`, '-q:v', '2'],
        ...[
          '-start_number',
          String(readdirSync(folder).length + 1),
          join(folder, '%04d.jpg'),
        ],
      ]);
    }

    frames[shot.id] = { folder, count: readdirSync(folder).length };
  }

  return frames;
};

const drawFrames = async (
  html: string,
  seconds: number,
  work: string,
  step: number
) => {
  const folder = join(work, 'frames');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(work, 'film.html'), html);
  const browser = await chromium.launch({
    channel: process.env.FILM_BROWSER,
    args: ['--allow-file-access-from-files'],
  });
  const errors: string[] = [];
  const count = Math.round(seconds * FPS);

  try {
    const page = await browser.newPage({ viewport: FRAME });
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`file://${join(work, 'film.html')}`);
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    const overflowing: unknown = await page.evaluate(
      'window.cardsThatOverflow()'
    );

    if (Array.isArray(overflowing) && overflowing.length > 0) {
      throw new Error(
        `The ${overflowing.join(' and the ')} does not fit the frame: its text or pictures run past the edge. Shorten the titles and lines, use fewer sections, or turn the closing screen's pictures off with the closingStills setting.`
      );
    }

    for (let frame = 0; frame < count; frame += step) {
      await page.evaluate('window.renderAt(' + frame / FPS + ')');
      await page.screenshot({
        path: join(folder, `${String(frame / step).padStart(6, '0')}.jpg`),
        type: 'jpeg',
        quality: step > 1 ? 80 : 96,
      });
    }
  } finally {
    await browser.close();
  }

  if (errors.length > 0) {
    throw new Error(
      `The film's page reported errors while drawing: ${errors.join('; ')}. The frames may be wrong; fix the cause and render again.`
    );
  }

  return folder;
};

/** Keyframes only where something starts to move: one inside a hold makes still type jump. */
const keyframeTimes = (timeline: FilmTimeline) => {
  const starts = [
    ...timeline.shots.map((shot) => shot.start),
    ...timeline.cards.flatMap((card) => [card.veilFrom, card.start, card.end]),
    ...timeline.camera
      .filter((step) => step.kind === 'move')
      .map((step) => step.at),
  ].sort((a, b) => a - b);
  const kept: number[] = [];

  for (const time of starts) {
    if (kept.length === 0 || time - (kept.at(-1) ?? 0) >= 1.5) {
      kept.push(time);
    }
  }

  return kept
    .map((time) => ((Math.round(time * FPS) - 0.25) / FPS).toFixed(4))
    .join(',');
};

const encode = (
  frames: string,
  sound: string | null,
  timeline: FilmTimeline,
  out: string,
  step: number
) => {
  const inputs = [
    ...[
      '-loglevel',
      'error',
      '-y',
      '-framerate',
      String(FPS / step),
      '-i',
      join(frames, '%06d.jpg'),
    ],
    ...(sound === null
      ? []
      : ['-i', sound, '-c:a', 'aac', '-b:a', '256k', '-shortest']),
  ];

  if (step > 1) {
    run('ffmpeg', [
      ...inputs,
      ...[
        '-c:v',
        'libx264',
        '-preset',
        'veryfast',
        '-crf',
        '26',
        '-vf',
        'scale=1280:-2',
        '-pix_fmt',
        'yuv420p',
      ],
      ...['-movflags', '+faststart', out],
    ]);

    return;
  }

  run('ffmpeg', [
    ...inputs,
    ...[
      '-c:v',
      'libx264',
      '-preset',
      'slow',
      '-crf',
      '12',
      '-vf',
      'scale=in_range=pc:out_range=tv',
      '-pix_fmt',
      'yuv420p',
      '-color_range',
      'tv',
    ],
    ...[
      '-x264-params',
      'keyint=9999:min-keyint=9999:scenecut=0',
      '-force_key_frames',
      keyframeTimes(timeline),
    ],
    ...[
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-movflags',
      '+faststart',
      out,
    ],
  ]);
};

const measureHold = (
  film: string,
  name: string,
  from: number,
  to: number,
  region: typeof CAPTION_REGION,
  limit: number
): HoldResult => {
  const crop = `crop=${region.width}:${region.height}:${region.x}:${region.y}`;
  const report = errorStream('ffmpeg', [
    ...[
      '-hide_banner',
      '-nostats',
      '-ss',
      from.toFixed(3),
      '-t',
      (to - from).toFixed(3),
      '-i',
      film,
    ],
    ...[
      '-vf',
      `${crop},tblend=all_mode=difference,signalstats,metadata=print:key=lavfi.signalstats.YAVG`,
    ],
    ...['-an', '-f', 'null', '-'],
  ]);
  const values = [...report.matchAll(/YAVG=([\d.eE+-]+)/g)]
    .map((match) => Number(match[1]))
    .slice(1);

  if (values.length === 0) {
    throw new Error(
      `The check could not measure the ${name} between ${from.toFixed(1)} and ${to.toFixed(1)} s: ffmpeg returned no frame differences. Check that ffmpeg has the tblend and signalstats filters and render again.`
    );
  }

  const worst = Math.max(0, ...values);

  return { name, from, to, worst, passed: worst < limit };
};

/** Stretches in which the picture must not move: each title screen at rest, and each shot's caption once it holds. */
const checkHolds = (film: string, timeline: FilmTimeline) => {
  const whole = { x: 0, y: 0, width: FRAME.width, height: FRAME.height };
  const cards = timeline.cards
    .filter((card) => card.end - card.start > 1.2)
    .map((card) =>
      measureHold(
        film,
        `${card.kind} screen`,
        card.start + 0.5,
        card.end - 0.4,
        whole,
        HOLD_FLICKER
      )
    );
  const captions = timeline.shots.flatMap((shot) => {
    const { moveSeconds } = timeline.settings.camera;
    const moves = timeline.camera.filter(
      (step) =>
        step.kind === 'move' &&
        step.at + moveSeconds > shot.start &&
        step.at < shot.restUntil
    );
    const from = Math.max(
      shot.start + 0.6,
      ...moves.map((step) => step.at + moveSeconds + 0.2)
    );
    const to = shot.restUntil - 0.3;

    return to - from > 0.6
      ? [
          measureHold(
            film,
            `caption of ${shot.id}`,
            from,
            to,
            CAPTION_REGION,
            CAPTION_FLICKER
          ),
        ]
      : [];
  });

  return [...cards, ...(timeline.settings.captions ? captions : [])];
};

const checkSound = (film: string, timeline: FilmTimeline) => {
  const loudness = errorStream('ffmpeg', [
    '-hide_banner',
    '-nostats',
    '-i',
    film,
    '-af',
    'ebur128',
    '-f',
    'null',
    '-',
  ]);
  const integrated = [...loudness.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1);
  const gaps = timeline.voice
    .slice(1)
    .map(
      (sentence, index) =>
        sentence.at -
        ((timeline.voice[index]?.at ?? 0) +
          (timeline.voice[index]?.seconds ?? 0))
    );

  return {
    lufs: integrated ? Number(integrated[1]) : null,
    longestSilence: Math.max(0, ...gaps),
  };
};

const writeStepList = (
  timeline: FilmTimeline,
  recordings: readonly FilmRecording[],
  out: string
) => {
  const lines = recordings
    .flatMap((recording) => recording.sections)
    .flatMap((section, index) => {
      const shots = timeline.shots.filter((shot) => shot.section === index + 1);
      const card = timeline.cards.find(
        (candidate) =>
          candidate.kind === 'section' && candidate.number === index + 1
      );

      return [
        `**${index + 1}. ${section.title}** \`${formatTime(card?.start ?? shots[0]?.start ?? 0)}\``,
        '',
        ...shots.map(
          (shot, position) =>
            `${position + 1}. \`${formatTime(shot.start)}\` ${shot.caption}`
        ),
        '',
      ];
    });
  writeFileSync(out, lines.join('\n'));
};

/** A picture of every shot at rest, named by its id, for a pull request description or a document. */
const writeStills = (film: string, timeline: FilmTimeline, folder: string) => {
  mkdirSync(folder, { recursive: true });

  for (const shot of timeline.shots) {
    run('ffmpeg', [
      ...[
        '-loglevel',
        'error',
        '-y',
        '-ss',
        (shot.restUntil - 0.2).toFixed(3),
        '-i',
        film,
      ],
      ...['-frames:v', '1', join(folder, `${shot.id}.png`)],
    ]);
  }
};

/** The settings a --settings file holds: a JSON object naming only what it changes. */
const readLook = (file: string | undefined): FilmLook => {
  if (!file) {
    return {};
  }

  if (!existsSync(file)) {
    throw new Error(
      `The settings file ${file} does not exist. Check the path given to --settings.`
    );
  }

  const look = FilmLookSchema.strict().safeParse(
    JSON.parse(readFileSync(file, 'utf8'))
  );

  if (!look.success) {
    throw new Error(
      `The settings file ${file} is not a film's settings: ${look.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ')}. See apps/web/media/film/film-settings.ts and docs/guides/how-to-record-walkthrough-videos.md.`
    );
  }

  return look.data;
};

/** A file a setting names, which has to exist before a long render starts. */
const settingFile = (setting: string, file: string) => {
  const path = resolve(file);

  if (!existsSync(path)) {
    throw new Error(
      `The ${setting} ${path} does not exist. Check the path, which is read from the folder the renderer runs in.`
    );
  }

  return path;
};

const musicOf = ({ sound }: FilmSettings, work: string) =>
  sound.music === null
    ? null
    : sound.music === 'default'
      ? createScore(work)
      : settingFile('music track', sound.music);

const logoOf = ({ wordmark }: FilmSettings) =>
  wordmark === null
    ? null
    : readFileSync(settingFile('wordmark', wordmark), 'utf8');

const writeSheet = (
  film: string,
  timeline: FilmTimeline,
  out: string,
  work: string
) => {
  const times = [
    ...timeline.cards.map((card) => (card.start + card.end) / 2),
    ...timeline.shots.flatMap((shot) => [
      shot.start + 0.4,
      shot.restUntil - 0.15,
    ]),
  ].sort((a, b) => a - b);
  const folder = join(work, 'sheet');
  mkdirSync(folder, { recursive: true });
  times.forEach((time, index) => {
    run('ffmpeg', [
      ...[
        '-loglevel',
        'error',
        '-y',
        '-ss',
        time.toFixed(3),
        '-i',
        film,
        '-frames:v',
        '1',
        '-vf',
        'scale=640:-2',
      ],
      join(folder, `${String(index).padStart(4, '0')}.jpg`),
    ]);
  });
  const columns = 4;
  run('ffmpeg', [
    ...[
      '-loglevel',
      'error',
      '-y',
      '-framerate',
      '1',
      '-i',
      join(folder, '%04d.jpg'),
    ],
    ...[
      '-vf',
      `tile=${columns}x${Math.ceil(times.length / columns)}`,
      '-frames:v',
      '1',
      out,
    ],
  ]);
};

const main = async () => {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      out: { type: 'string' },
      narration: { type: 'string' },
      music: { type: 'string' },
      'no-music': { type: 'boolean' },
      settings: { type: 'string' },
      stills: { type: 'string' },
      draft: { type: 'boolean' },
    },
  });

  if (positionals.length === 0 || !values.out) {
    throw new Error(
      'Usage: bun run film:render <film.json>… --out <film.mp4> [--narration <folder>] [--music <file> | --no-music] [--settings <file.json>] [--stills <folder>] [--draft]. Pass the film.json of each recorded take, in the order their sections play.'
    );
  }

  const out = resolve(values.out);
  const narration = values.narration ? resolve(values.narration) : null;
  const takes = readRecordings(positionals);
  const recordings = takes.map((take) => take.recording);
  const settings = resolveFilmSettings(
    recordings[0]?.look ?? {},
    readLook(values.settings),
    values['no-music']
      ? { sound: { music: null } }
      : values.music
        ? { sound: { music: values.music } }
        : {}
  );
  const logo = logoOf(settings);
  const step = values.draft ? 2 : 1;
  const ids = sentenceIds(recordings);
  const timeline = createFilmTimeline({
    recordings,
    voiceSeconds: readVoiceSeconds(narration, ids),
    settings,
  });
  const work = mkdtempSync(join(tmpdir(), 'agent-kit-film-'));

  try {
    const music = musicOf(settings, work);
    const html = createFilmPage({
      timeline,
      frames: cutFrames(timeline, takes, work),
      logo,
    });
    const frames = await drawFrames(html, timeline.seconds, work, step);
    const sound = createFilmSound({
      seconds: timeline.seconds,
      voice: timeline.voice,
      narration,
      music,
      folder: work,
      settings: settings.sound,
    });
    mkdirSync(dirname(out), { recursive: true });
    encode(frames, sound, timeline, out, step);

    const base = out.replace(/\.mp4$/, '');
    writeStepList(timeline, recordings, `${base}.md`);

    if (values.stills) {
      writeStills(out, timeline, resolve(values.stills));
    }

    if (values.draft) {
      process.stdout.write(
        JSON.stringify(
          { film: out, seconds: timeline.seconds, draft: true },
          null,
          2
        ) + '\n'
      );

      return;
    }

    writeSheet(out, timeline, `${base}.sheet.jpg`, work);
    const holds = checkHolds(out, timeline);
    const soundCheck = sound === null ? null : checkSound(out, timeline);
    const unspoken = timeline.script.filter(
      (sentence) => !timeline.voice.some((placed) => placed.id === sentence.id)
    );
    const target = timeline.voice.length
      ? settings.sound.loudness
      : settings.sound.loudnessMusicOnly;
    const failures = [
      ...holds
        .filter((hold) => !hold.passed)
        .map((hold) => `${hold.name} flickers (${hold.worst.toFixed(3)})`),
      ...(soundCheck && soundCheck.lufs === null
        ? ['loudness could not be measured']
        : []),
      ...(soundCheck &&
      soundCheck.lufs !== null &&
      Math.abs(soundCheck.lufs - target) > 1.5
        ? [`loudness is ${soundCheck.lufs} LUFS, not about ${target}`]
        : []),
      ...(soundCheck && soundCheck.longestSilence > MAX_SILENCE_SECONDS
        ? [
            `${soundCheck.longestSilence.toFixed(1)} s pass between two sentences`,
          ]
        : []),
      ...(timeline.voice.length > 0 && unspoken.length > 0
        ? [
            `no voice file for ${unspoken.map((sentence) => sentence.id).join(', ')}`,
          ]
        : []),
    ];
    const result = {
      film: out,
      seconds: timeline.seconds,
      narrated: timeline.voice.length > 0,
      music: music !== null,
      sentences: timeline.script,
      shots: timeline.shots.map(({ id, caption, start, end }) => ({
        id,
        caption,
        start,
        end,
      })),
      holds,
      sound: soundCheck,
      failures,
      passed: failures.length === 0,
    };
    writeFileSync(`${base}.check.json`, JSON.stringify(result, null, 2));
    process.stdout.write(
      JSON.stringify(
        {
          film: out,
          seconds: timeline.seconds,
          narrated: result.narrated,
          music: result.music,
          failures,
        },
        null,
        2
      ) + '\n'
    );

    if (failures.length > 0) {
      process.exitCode = 1;
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

await main();
