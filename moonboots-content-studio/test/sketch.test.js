// Sketch reels: scenes from the footage library, cut to a voice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { validateSketch, sketchTimeline, renderSketch } from '../server/sketch.js';
import { FOOTAGE, MUSIC, availableFootage, clipPath, musicPath } from '../server/footage.js';
import { ffmpegAvailable } from '../server/video.js';

const SCENES = [
  { clip: 'cone-bag', heading: 'The cone bag.', say: 'You packed forty cones on Friday. There are eleven.' },
  { clip: 'weather-app', heading: 'The weather app.', say: 'The app said light cloud. The app has never stood on this pitch.' },
];

test('every clip and music bed in the library is described, and is on disk', () => {
  assert.ok(Object.keys(FOOTAGE).length >= 3);
  for (const [id, about] of Object.entries(FOOTAGE)) {
    assert.match(id, /^[a-z-]+$/);
    assert.ok(about.length > 20, `${id} needs a description Marcus can write from`);
    assert.ok(existsSync(clipPath(id)), `assets/footage/${id}.mp4 is missing`);
  }
  for (const id of Object.keys(MUSIC)) assert.ok(existsSync(musicPath(id)), `assets/music/${id}.mp3 is missing`);
  assert.deepEqual(availableFootage().map(c => c.id), Object.keys(FOOTAGE));
  assert.equal(clipPath('../../etc/passwd'), null);
});

test('a sketch needs 2 to 4 scenes from the library, short words and nothing the brand forbids', () => {
  const spec = validateSketch({ title: ' Sunday,  8:45am ', scenes: SCENES });
  assert.equal(spec.kind, 'sketch');
  assert.equal(spec.title, 'Sunday, 8:45am');
  assert.equal(spec.signoff.line, "Grassroots football. We wouldn't swap it.");
  assert.equal(spec.signoff.say, spec.signoff.line);
  assert.ok(MUSIC[spec.music]);
  assert.throws(() => validateSketch({ scenes: SCENES.slice(0, 1) }), /2 to 4 scenes/);
  assert.throws(() => validateSketch({ scenes: [SCENES[0], { ...SCENES[1], clip: 'drone-shot' }] }), /Unknown clip "drone-shot"/);
  assert.throws(() => validateSketch({ scenes: [SCENES[0], { ...SCENES[0] }] }), /each clip once/);
  assert.throws(() => validateSketch({ scenes: [SCENES[0], { ...SCENES[1], heading: 'x'.repeat(35) }] }), /heading/);
  assert.throws(() => validateSketch({ scenes: [SCENES[0], { ...SCENES[1], say: 'x'.repeat(171) }] }), /spoken line/);
  assert.throws(() => validateSketch({ scenes: [SCENES[0], { ...SCENES[1], say: 'See https://touchline.xyz for more.' }] }), /Links and hashtags/);
  assert.throws(() => validateSketch({ scenes: [SCENES[0], { ...SCENES[1], say: 'We are the only app that gets it.' }] }), /Not allowed in a video/);
});

test('each scene runs until the next line is spoken; a short clip is slowed a little, never looped', () => {
  const plan = sketchTimeline([{ start: 0, end: 3.4 }, { start: 3.9, end: 8.1 }, { start: 8.3, end: 16 }, { start: 16.4, end: 19 }]);
  assert.equal(plan.scenes.length, 3);
  assert.equal(plan.scenes[0].start, 0);
  assert.ok(Math.abs(plan.scenes[0].duration - 3.95) < 1e-9, 'cut just before the second line is heard');
  assert.equal(plan.scenes[0].speed, 1);
  assert.ok(plan.scenes[2].duration > 8 && plan.scenes[2].speed === 1.5, 'a long line slows its clip, up to a limit');
  assert.ok(Math.abs(plan.end.start - (plan.scenes[2].start + plan.scenes[2].duration)) < 1e-9);
  assert.ok(plan.end.duration >= 2.8 && Math.abs(plan.total - (plan.end.start + plan.end.duration)) < 1e-9);
});

test('a sketch renders to a 9:16 MP4 with sound; with no voice it is refused, not made silent', async t => {
  if (!(await ffmpegAvailable())) return t.skip('ffmpeg not installed');
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', '5', '-f', 'mp3', '-'], { maxBuffer: 1e7 });
  if (made.status !== 0) return t.skip('ffmpeg cannot make MP3 here');
  let said = null;
  const speakImpl = async segments => {
    said = segments;
    return { audio: made.stdout, times: [{ start: 0, end: 1.6 }, { start: 1.9, end: 3.4 }, { start: 3.7, end: 4.8 }], durationSec: 4.8 };
  };
  const clip = await renderSketch({ title: 'Sunday, 8:45am', scenes: SCENES }, { voiceReady: true, speakImpl });
  assert.deepEqual(said, [SCENES[0].say, SCENES[1].say, "Grassroots football. We wouldn't swap it."]);
  assert.equal(clip.buffer.subarray(4, 8).toString(), 'ftyp');
  assert.deepEqual([clip.width, clip.height, clip.voiced], [1080, 1920, true]);
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: clip.buffer });
  if (probe.status === 0) assert.deepEqual(probe.stdout.toString().trim().split(/\s+/).sort(), ['audio', 'video']);

  await assert.rejects(renderSketch({ scenes: SCENES }, { voiceReady: false, speakImpl }), e => e.status === 503 && /needs a voice/.test(e.message));
  await assert.rejects(renderSketch({ scenes: SCENES }, { voiceReady: true, speakImpl: async () => { throw new Error('ElevenLabs is down'); } }), e => e.status === 503 && /ElevenLabs is down/.test(e.message));
});

test('the voice sits far above the music and the background sound, whatever loudness they arrive at', async () => {
  const { VOICE_LUFS, MUSIC_LUFS, AMBIENT_LUFS, voiceFilter, quietFilter } = await import('../server/sketch.js');
  const { gainFor, readLufs } = await import('../server/loudness.js');
  assert.ok(VOICE_LUFS - MUSIC_LUFS >= 18, 'music at least 18 LU under the voice');
  assert.ok(MUSIC_LUFS > AMBIENT_LUFS, 'background sound under the music');
  // A quiet voice is turned up, loud music turned down, by a plain volume change
  assert.equal(gainFor(-34.7, VOICE_LUFS), 18.7);
  assert.equal(gainFor(-13.6, MUSIC_LUFS), -22.4);
  assert.equal(gainFor(null, VOICE_LUFS, 6), 6, 'a sound that cannot be measured gets a safe default');
  assert.equal(readLufs('Summary:\n  Integrated loudness:\n    I:         -17.4 LUFS\n'), -17.4);
  assert.equal(readLufs('nothing here'), null);
  // loudnorm left a hole in the sound of a posted reel: it must not come back
  assert.doesNotMatch(voiceFilter(18.7) + quietFilter(-22.4), /loudnorm/);
  assert.match(voiceFilter(18.7), /^volume=18.7dB/);
});

test('stray web code in a script is never spoken or shown', async () => {
  const { validateSketch } = await import('../server/sketch.js');
  const { plainWords } = await import('../server/voiceover.js');
  assert.equal(plainWords('It weighs about a small car.</br>'), 'It weighs about a small car.');
  const spec = validateSketch({ title: 'Three things', scenes: [
    { clip: 'goalposts', heading: 'The goal.<br>', say: 'Heavy.</br>' },
    { clip: 'kit-bag', heading: 'The bag.', say: 'One sock.' },
  ] });
  assert.equal(spec.scenes[0].say, 'Heavy.');
  assert.equal(spec.scenes[0].heading, 'The goal.');
});

test('music varies between sketches, and one sketch always gets the same', async () => {
  const { pickMusic } = await import('../server/sketch.js');
  const beds = ['a', 'b', 'c', 'd'];
  const picks = Array.from({ length: 40 }, (_, i) => pickMusic(`Sketch number ${i}`, beds));
  assert.equal(new Set(picks).size, 4, 'every bed gets used');
  assert.equal(pickMusic('The cone bag.', beds), pickMusic('The cone bag.', beds));
});
