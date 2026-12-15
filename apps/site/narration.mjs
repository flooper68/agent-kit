// MP4 media handlers identify video ("vide") and audio ("soun") tracks.
// Require the latter without making FFmpeg a dependency of the site build.
export function checkNarration(name, bytes, captions, transcript) {
  let audio = false;
  for (
    let at = bytes.indexOf('hdlr');
    at !== -1;
    at = bytes.indexOf('hdlr', at + 4)
  ) {
    if (bytes.toString('ascii', at + 12, at + 16) === 'soun') {
      audio = true;
      break;
    }
  }
  if (!audio) throw new Error(`${name} has no audio track`);
  const normalize = (s) => s.replace(/\s+/g, ' ').trim();
  const lines = transcript
    .split(/\r?\n/)
    .filter((line) => /^\d+:\d+\s+/.test(line));
  const script = normalize(
    lines.map((line) => line.replace(/^\d+:\d+\s+/, '')).join(' ')
  );
  const [header, ...cues] = captions.trim().split(/\r?\n\r?\n/);
  if (header !== 'WEBVTT' || !cues.length || !script)
    throw new Error(`${name} needs captions and a timed transcript`);
  const timestamp = (time) =>
    /^(?:\d{2,}:)?[0-5]\d:[0-5]\d\.\d{3}$/.test(time)
      ? time
          .split(':')
          .reduce((seconds, part) => seconds * 60 + Number(part), 0)
      : NaN;
  let end = 0;
  const spoken = cues.map((cue) => {
    const [range, ...body] = cue.split(/\r?\n/);
    const bounds = range.split(' --> ').map(timestamp);
    const [a, b] = bounds;
    if (
      bounds.length !== 2 ||
      !(a >= end && b > a) ||
      !normalize(body.join(' '))
    )
      throw new Error(`Invalid cue for ${name}: ${range}`);
    end = b;
    return body.join(' ');
  });
  if (normalize(spoken.join(' ')) !== script)
    throw new Error(`${name} captions and transcript disagree`);
}
