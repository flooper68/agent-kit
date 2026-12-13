import { execFileSync } from 'node:child_process';
import { join } from 'node:path';

/** An original instrumental bed. Layered electric piano, bass and a brushed beat.
 * Write an exact stereo loop in the renderer's temporary folder. */
export function createScore(folder: string) {
  const rate = 48000,
    beat = 0.625,
    bars = 32;
  const audio = new Float32Array(rate * beat * 4 * bars * 2);
  let seed = 127;
  function play(
    start: number,
    duration: number,
    key: number,
    volume: number,
    pan: number,
    voice: 'keys' | 'bass' | 'hat' | 'kick'
  ) {
    const offset = Math.round(start * beat * rate);
    const frequency = 440 * 2 ** ((key - 69) / 12);
    for (let i = 0; i < duration * rate; i++) {
      const t = i / rate,
        phase = t * 2 * Math.PI * frequency;
      let sample: number;
      if (voice === 'kick')
        sample =
          Math.sin(2 * Math.PI * (49 * t + 1.4 * (1 - Math.exp(-45 * t)))) *
          Math.exp(-14 * t);
      else if (voice === 'hat') {
        seed = Math.imul(seed, 16807) >>> 0;
        sample = (seed / 2147483648 - 1) * Math.exp(-62 * t);
      } else if (voice === 'bass')
        sample =
          (Math.sin(phase) + 0.23 * Math.sin(2 * phase)) * Math.exp(-2.8 * t);
      else
        sample =
          (Math.sin(phase + 0.65 * Math.exp(-4 * t) * Math.sin(2 * phase)) +
            0.18 * Math.sin(phase * 1.003)) *
          Math.exp(-2.4 * t);
      sample *= volume * Math.min(1, t * 150, (duration - t) * 25);
      const k = ((offset + i) * 2) % audio.length;
      audio[k] = (audio[k] ?? 0) + sample * (1 - pan);
      audio[k + 1] = (audio[k + 1] ?? 0) + sample * (1 + pan);
    }
  }
  const chords = [
    [41, 57, 60, 64, 67],
    [45, 55, 60, 64, 71],
    [38, 53, 57, 60, 64],
    [43, 55, 59, 62, 69],
  ];
  const motif = [
    76, 79, 81, 79, 74, 72, 71, 74, 76, 72, 69, 67, 71, 74, 79, 74,
  ];
  for (let bar = 0; bar < bars; bar++) {
    const notes = chords[bar % 4]!;
    const at = bar * 4;
    for (let i = 1; i <= 4; i++)
      play(at + i * 0.022, 2.1, notes[i]!, 0.09, 0.12 * (i - 2), 'keys');
    for (const [j, n] of [1, 3, 2, 4].entries())
      play(
        at + 0.5 + j * 0.75,
        1,
        notes[n]! + 12,
        0.045,
        j % 2 ? -0.35 : 0.35,
        'keys'
      );
    for (const b of [0, 2.5]) play(at + b, 1.3, notes[0]!, 0.17, 0, 'bass');
    if (bar % 8 !== 7) {
      for (const b of [0, 2]) play(at + b, 0.4, 0, 0.13, 0, 'kick');
      for (const b of [0.5, 1.5, 2.5, 3.5])
        play(at + b, 0.12, 0, 0.024, 0.2, 'hat');
    }
    if (bar % 8 >= 2 && bar % 8 <= 5) {
      for (const [i, b] of [0, 1.5, 2, 3.25].entries())
        play(
          at + b,
          1.15,
          motif[((bar % 8) - 2) * 4 + i]!,
          0.055,
          -0.12,
          'keys'
        );
    }
  }
  const file = join(folder, 'score.wav');
  execFileSync(
    'ffmpeg',
    [
      '-loglevel',
      'error',
      '-y',
      '-f',
      'f32le',
      '-ar',
      String(rate),
      '-ac',
      '2',
      '-i',
      'pipe:0',
      file,
    ],
    { input: Buffer.from(audio.buffer) }
  );
  return file;
}
