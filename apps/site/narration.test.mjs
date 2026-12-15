import assert from 'node:assert/strict';
import test from 'node:test';
import { checkNarration } from './narration.mjs';

const video = Buffer.from('hdlr00000000vide');
const withVoice = Buffer.concat([video, Buffer.from('hdlr00000000soun')]);
const track = 'WEBVTT\n\n00:00:00.100 --> 00:00:01.500\nChoose a\nproject.';
const text = 'Project guide\n\n00:00  Choose a project.';

test('a visual track alone cannot ship', () => {
  assert.throws(() => checkNarration('demo', video, track, text), /no audio/);
});
test('caption wrapping does not change the spoken transcript', () => {
  checkNarration('demo', withVoice, track, text);
  assert.throws(
    () => checkNarration('demo', withVoice, track, text + ' Extra.'),
    /disagree/
  );
});
test('empty or overlapping cues fail the build', () => {
  assert.throws(
    () => checkNarration('demo', withVoice, 'WEBVTT', text),
    /needs captions/
  );
  assert.throws(
    () =>
      checkNarration(
        'demo',
        withVoice,
        track + '\n\n' + track.split('\n\n')[1],
        text
      ),
    /Invalid cue/
  );
});

test('rejects invalid WebVTT timestamps even when the words match', () => {
  for (const range of [
    '0 --> 1',
    '00:00:00.100 --> 00:01:99.000',
    '00:00:00.100 --> 00:00:01.500 --> 00:00:02.500',
  ]) {
    const invalid = track.replace(/^.* --> .*$/m, range);
    assert.throws(
      () => checkNarration('demo', withVoice, invalid, text),
      /Invalid cue/
    );
  }
});
