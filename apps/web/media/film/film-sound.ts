import { execFileSync, spawnSync } from 'node:child_process';

import type { FilmSettings } from './film-settings.js';
import type { TimelineVoice } from './film-timeline.js';

/** Seconds the music takes to fade in at the start and out at the end. */
const MUSIC_FADE_IN = 0.8;
const MUSIC_FADE_OUT = 2;

/** Seconds two passes of the music track overlap when it is looped to the film's length. */
const LOOP_CROSS_FADE = 3;

/** What the sound of a film is mixed from. */
export interface FilmSoundProps {
  /** The film's length in seconds. */
  readonly seconds: number;
  /** The spoken sentences on the film's clock; empty for a cut without narration. */
  readonly voice: readonly TimelineVoice[];
  /** The folder holding one voice file per sentence, `<id>.wav`. */
  readonly narration: string | null;
  /** A music track to loop under the film, or none. */
  readonly music: string | null;
  /** The folder the mix and its intermediate files are written to. */
  readonly folder: string;
  /** How far the music sits under the voice and how loud the film is. */
  readonly settings: FilmSettings['sound'];
}

const ffmpeg = (args: readonly string[]) =>
  execFileSync('ffmpeg', ['-hide_banner', '-nostats', '-y', ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });

const probeSeconds = (file: string) =>
  Number(
    execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'format=duration',
      '-of',
      'csv=p=0',
      file,
    ]).toString()
  );

/** The mean level of a file in decibels, which ffmpeg's `volumedetect` reports on its error stream. */
const meanVolume = (file: string) => {
  const { stderr } = spawnSync(
    'ffmpeg',
    ['-hide_banner', '-i', file, '-af', 'volumedetect', '-f', 'null', '-'],
    {
      encoding: 'utf8',
    }
  );
  const match = /mean_volume: (-?[\d.]+)/.exec(stderr);

  return match ? Number(match[1]) : null;
};

/** The integrated loudness of a file in LUFS, which ffmpeg's `ebur128` reports on its error stream. */
const integratedLoudness = (file: string) => {
  const { stderr } = spawnSync(
    'ffmpeg',
    [
      '-hide_banner',
      '-nostats',
      '-i',
      file,
      '-af',
      'ebur128',
      '-f',
      'null',
      '-',
    ],
    {
      encoding: 'utf8',
    }
  );
  const match = [...stderr.matchAll(/I:\s+(-?[\d.]+) LUFS/g)].at(-1);

  return match ? Number(match[1]) : null;
};

const mixVoice = ({ voice, narration, seconds, folder }: FilmSoundProps) => {
  const inputs = voice.flatMap((sentence) => [
    '-i',
    `${narration}/${sentence.id}.wav`,
  ]);
  const delayed = voice.map(
    (sentence, index) =>
      `[${index}]adelay=${Math.round(sentence.at * 1000)}:all=1[v${index}]`
  );
  const mix = `${voice.map((_, index) => `[v${index}]`).join('')}amix=inputs=${voice.length}:normalize=0,apad,atrim=0:${seconds.toFixed(3)}[out]`;
  ffmpeg([
    ...inputs,
    ...['-filter_complex', [...delayed, mix].join(';'), '-map', '[out]'],
    ...['-ar', '48000', '-ac', '1', `${folder}/voice.wav`],
  ]);
  // The voice's level while speaking: the sentences joined without the silences between them
  const joined = `${voice.map((_, index) => `[${index}]`).join('')}concat=n=${voice.length}:v=0:a=1[out]`;
  ffmpeg([
    ...inputs,
    '-filter_complex',
    joined,
    '-map',
    '[out]',
    `${folder}/voice-dense.wav`,
  ]);
};

const loopMusic = ({
  music,
  seconds,
  folder,
}: FilmSoundProps & { readonly music: string }) => {
  const passes =
    Math.ceil(seconds / Math.max(1, probeSeconds(music) - LOOP_CROSS_FADE)) + 1;
  const inputs = Array.from({ length: passes }, () => ['-i', music]).flat();
  const chain = ['[0]anull[m0]'];

  for (let pass = 1; pass < passes; pass += 1) {
    chain.push(
      `[m${pass - 1}][${pass}]acrossfade=d=${LOOP_CROSS_FADE}:c1=tri:c2=tri[m${pass}]`
    );
  }

  const fadeOutAt = Math.max(0, seconds - MUSIC_FADE_OUT).toFixed(3);
  chain.push(
    `[m${passes - 1}]atrim=0:${seconds.toFixed(3)},afade=t=in:d=${MUSIC_FADE_IN},afade=t=out:st=${fadeOutAt}:d=${MUSIC_FADE_OUT}[out]`
  );
  ffmpeg([
    ...inputs,
    '-filter_complex',
    chain.join(';'),
    '-map',
    '[out]',
    '-ar',
    '48000',
    '-ac',
    '2',
    `${folder}/music.wav`,
  ]);
};

/**
 * Mixes a film's sound: one voice file per sentence placed on the film's clock, a music track looped under it at one
 * constant level, and the whole brought to broadcast loudness under a limiter. Either layer may be missing; with
 * neither there is no sound and the film is silent. Returns the mix's path, or null for a silent film.
 */
export const createFilmSound = (props: FilmSoundProps): string | null => {
  const { voice, narration, music, folder, settings } = props;
  const spoken = voice.length > 0 && narration !== null;
  const out = `${folder}/mix.wav`;

  if (!spoken && music === null) {
    return null;
  }

  if (spoken) {
    mixVoice(props);
  }

  if (music !== null) {
    loopMusic({ ...props, music });
  }

  const raw = `${folder}/mix-raw.wav`;

  if (spoken && music !== null) {
    const voiceLevel = meanVolume(`${folder}/voice-dense.wav`) ?? -20;
    const musicLevel = meanVolume(`${folder}/music.wav`) ?? -20;
    const gain = (voiceLevel - settings.musicUnderVoice - musicLevel).toFixed(
      2
    );
    ffmpeg([
      ...['-i', `${folder}/voice.wav`, '-i', `${folder}/music.wav`],
      ...[
        '-filter_complex',
        `[0]pan=stereo|c0=c0|c1=c0[v];[1]volume=${gain}dB[m];[v][m]amix=inputs=2:normalize=0[out]`,
      ],
      ...['-map', '[out]', '-ar', '48000', raw],
    ]);
  } else {
    ffmpeg([
      '-i',
      spoken ? `${folder}/voice.wav` : `${folder}/music.wav`,
      '-ar',
      '48000',
      '-ac',
      '2',
      raw,
    ]);
  }

  // One measured gain to the target, then a limiter: a single loudnorm pass misses by a decibel or two on a short film
  const target = spoken ? settings.loudness : settings.loudnessMusicOnly;
  const gain = (target - (integratedLoudness(raw) ?? target)).toFixed(2);
  ffmpeg([
    '-i',
    raw,
    '-af',
    `volume=${gain}dB,alimiter=limit=0.891:level=false`,
    '-ar',
    '48000',
    out,
  ]);

  return out;
};
