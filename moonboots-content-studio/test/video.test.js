// Short branded videos: the renderer, the video store and video posts through Publer.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import express from 'express';
import sharp from 'sharp';
import { startFakePubler } from './helpers/fake-publer.js';
import { validateSpec, timeline, voicedTimeline, renderClip, ffmpegAvailable, framedScreen, VIDEO_SIZES } from '../server/video.js';
import { speak, segmentTimes, voiceConfigured, DEFAULT_VOICE_ID, SPEECH_MODELS, VOICES, pickVoice } from '../server/voiceover.js';
import { spawnSync } from 'node:child_process';
import { createVideoStore, sendVideo, VIDEO_ID } from '../server/videos.js';

const SCREEN = 'https://touchline.xyz/guide/coach-match-live.webp';
const LINES = ['Match day mode is live.', 'Goals, subs and minutes, logged from the touchline.'];

let fake;
let dataDir;
let store;
let videos;
let service;
let toApiPost;
let made;
const workspace = { id: 'touchline', slug: 'touchline', name: 'Touchline', pillars: [], brand_config: {} };

// A tall stand-in for a phone screenshot
const phoneScreen = () => sharp({ create: { width: 390, height: 844, channels: 3, background: '#1E3A8A' } }).png().toBuffer();

before(async () => {
  fake = await startFakePubler();
  process.env.PUBLER_API_URL = fake.url;
  process.env.PUBLER_POLL_MS = '10';
  dataDir = mkdtempSync(join(tmpdir(), 'content-studio-video-'));
  process.env.DATA_DIR = dataDir;
  delete process.env.RAILWAY_ENVIRONMENT;
  const { createStore } = await import('../server/store.js');
  const posts = await import('../server/posts.js');
  toApiPost = posts.toApiPost;
  store = createStore(null);
  videos = createVideoStore(store);
  made = [];
  service = posts.createPostService({
    store,
    getWorkspaceById: async id => (id === workspace.id ? workspace : null),
    getWorkspaceSecrets: async () => ({ publer_api_key: 'good-key', platform_accounts: { facebook: 'acc_fb', linkedin: 'acc_li' } }),
    makeImage: async () => 'data:image/png;base64,iVBORw0KGgo=',
    makeVideo: async (ws, spec) => {
      made.push(spec);
      return videos.put(ws.id, Buffer.from('rendered again'), { platform: spec.platform });
    },
    videos,
  });
});

after(() => {
  fake?.close();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

test('a video spec needs 2 to 4 short lines and a screen from touchline.xyz', () => {
  assert.deepEqual(validateSpec({ lines: LINES, screenUrl: SCREEN }).lines, LINES);
  assert.equal(validateSpec({ lines: LINES, screenUrl: SCREEN }).cta, 'Your first month of Pro is free.');
  assert.throws(() => validateSpec({ lines: ['Only one'], screenUrl: SCREEN }), /2 to 4 lines/);
  assert.throws(() => validateSpec({ lines: [...LINES, 'a', 'b', 'c'], screenUrl: SCREEN }), /2 to 4 lines/);
  assert.throws(() => validateSpec({ lines: ['x'.repeat(80), 'ok'], screenUrl: SCREEN }), /under 70/);
  assert.throws(() => validateSpec({ lines: LINES, screenUrl: 'https://example.com/a.png' }), /touchline\.xyz/);
  assert.throws(() => validateSpec({ lines: LINES, screenUrl: 'http://touchline.xyz/a.png' }), /touchline\.xyz/);
  assert.throws(() => validateSpec({ lines: LINES, screenUrl: 'not a link' }), /screenUrl/);
  assert.throws(() => validateSpec({ platform: 'x', lines: LINES, screenUrl: SCREEN }), /Videos are for/);
});

test('the timeline gives each line time to be read before the screen and the end card', () => {
  const plan = timeline(3);
  assert.equal(plan.lines.length, 3);
  assert.ok(plan.lines[1] - plan.lines[0] >= 1.2);
  assert.ok(plan.screen > plan.lines[2]);
  assert.ok(plan.end - plan.screen >= 3);
  assert.ok(plan.total >= 9 && plan.total <= 14, `total ${plan.total}s`);
});

test('a clip renders to an MP4 from the lines and a phone screen', async t => {
  if (!(await ffmpegAvailable())) return t.skip('ffmpeg not installed');
  const screen = await phoneScreen();
  let asked = null;
  const clip = await renderClip({ lines: LINES, screenUrl: SCREEN }, { fetchImage: async url => { asked = url; return screen; } });
  assert.equal(asked, SCREEN);
  assert.equal(clip.buffer.subarray(4, 8).toString(), 'ftyp', 'an MP4 file');
  assert.ok(clip.buffer.length > 20000, `${clip.buffer.length} bytes`);
  assert.equal(clip.width, 1080);
  assert.equal(clip.height, 1350);
  assert.equal(clip.durationSec, Math.round(timeline(2).total * 10) / 10);
});

test('the store keeps videos under long random ids and serves byte ranges for Safari', async () => {
  const saved = await videos.put('touchline', Buffer.from('0123456789'), { platform: 'facebook' });
  assert.match(saved.id, VIDEO_ID);
  assert.equal((await videos.meta(saved.id)).workspace_id, 'touchline');
  assert.equal((await videos.read(saved.id)).toString(), '0123456789');
  assert.equal(await videos.read('vid_../../etc/passwd'), null);
  assert.equal(await videos.meta('nope'), null);

  const app = express();
  app.get('/v', async (req, res) => sendVideo(req, res, await videos.read(saved.id)));
  const server = http.createServer(app).listen(0);
  const url = `http://127.0.0.1:${server.address().port}/v`;
  try {
    const whole = await fetch(url);
    assert.equal(whole.status, 200);
    assert.equal(whole.headers.get('accept-ranges'), 'bytes');
    assert.equal(await whole.text(), '0123456789');
    const part = await fetch(url, { headers: { Range: 'bytes=2-5' } });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await part.text(), '2345');
    const tail = await fetch(url, { headers: { Range: 'bytes=-3' } });
    assert.equal(await tail.text(), '789');
    const beyond = await fetch(url, { headers: { Range: 'bytes=20-' } });
    assert.equal(beyond.status, 416);
  } finally {
    server.close();
  }

  await videos.remove(saved.id);
  assert.equal(await videos.read(saved.id), null);
});

test('a post with a video uploads the MP4 and schedules a video post in Publer', async () => {
  const preview = await videos.put('touchline', Buffer.from('fake mp4'), { platform: 'facebook' });
  const uploadsBefore = fake.state.uploads.length;
  const post = await service.createScheduledPost(workspace, {
    platform: 'facebook', content: 'Match day mode is live in Touchline.', videoId: preview.id, generateImage: true, source: 'marcus-cmo',
  });
  assert.equal(post.status, 'scheduled');
  assert.equal(post.video_id, preview.id);
  assert.equal(post.image_ref || post.image || null, null, 'no image card on a video post');
  assert.deepEqual(fake.state.uploads.slice(uploadsBefore), ['video/mp4']);
  const network = fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.facebook;
  assert.equal(network.type, 'video');
  assert.equal(network.media[0].type, 'video');
  assert.equal(network.details, undefined, 'a Facebook video is an ordinary video post');
  assert.equal(toApiPost(post).video, `/api/videos/${preview.id}.mp4`);
});

test('a video preview that has gone is rendered again from its spec', async () => {
  made.length = 0;
  const post = await service.createScheduledPost(workspace, {
    platform: 'facebook', content: 'Rendered again post', videoId: 'vid_000000000000000000000000',
    video: { lines: LINES, screenUrl: SCREEN }, source: 'marcus-cmo',
  });
  assert.equal(made.length, 1);
  assert.equal(made[0].platform, 'facebook');
  assert.deepEqual(made[0].lines, LINES);
  assert.match(post.video_id, VIDEO_ID);
  assert.equal(post.status, 'scheduled');
});

test("a video id from another workspace, or one that has gone without a spec, is refused", async () => {
  const theirs = await videos.put('someone-else', Buffer.from('theirs'), {});
  await assert.rejects(
    service.createScheduledPost(workspace, { platform: 'facebook', content: 'Not my video', videoId: theirs.id }),
    error => error.status === 404,
  );
  await assert.rejects(
    service.createScheduledPost(workspace, { platform: 'facebook', content: 'Gone video', videoId: 'vid_111111111111111111111111' }),
    /not found/,
  );
});

test('imageUrl is kept on the post (https only) instead of a generated card', async () => {
  const post = await service.createScheduledPost(workspace, {
    platform: 'linkedin', content: 'Image link post', imageUrl: 'https://touchline.xyz/blog/match-day-mode.png', generateImage: true,
  });
  assert.equal(post.image, 'https://touchline.xyz/blog/match-day-mode.png');
  assert.equal(post.image_ref || null, null);
  await assert.rejects(
    service.createScheduledPost(workspace, { platform: 'linkedin', content: 'Plain http image', imageUrl: 'http://touchline.xyz/a.png' }),
    /https/,
  );
});

test('phone screenshots go in a phone; wide and tall desktop pages in a browser frame below the text', async () => {
  const image = (width, height) => sharp({ create: { width, height, channels: 3, background: '#223344' } }).png().toBuffer();
  const phone = await framedScreen(await image(780, 1688), 1080);
  assert.equal(phone.portrait, true);
  const wide = await framedScreen(await image(1600, 1000), 1080);
  assert.equal(wide.portrait, false);
  const tall = await framedScreen(await image(1600, 1851), 1080);
  assert.equal(tall.portrait, false, 'the club dashboard is a desktop page');
  assert.ok(tall.height <= Math.round(929 * 0.62) + 42, `cropped to the top of the page (${tall.height}px)`);
});

test('with no account chosen, posts go to the brand page and never default to a personal profile', async () => {
  const { defaultAccount } = await import('../server/publer.js');
  const profile = { id: 'p1', platform: 'linkedin', type: 'in_profile', name: 'John' };
  const page = { id: 'pg1', platform: 'linkedin', type: 'in_page', name: 'Touchline' };
  const other = { id: 'mb1', platform: 'linkedin', type: 'in_page', name: 'moonboots Consultancy' };
  const pick = (accounts, platform, brand = 'Touchline') => defaultAccount(accounts, platform, brand)?.id ?? null;
  assert.equal(pick([profile, page], 'linkedin'), 'pg1', 'the page, even when Publer lists the profile first');
  assert.equal(pick([profile], 'linkedin'), null, 'a personal profile must be chosen on purpose');
  assert.equal(pick([profile, other, page], 'linkedin'), 'pg1', "never another brand's page, even when it is listed first");
  assert.equal(pick([profile, other, page], 'linkedin', 'MoonBoots'), 'mb1');
  assert.equal(pick([other], 'linkedin'), null, "no post rather than another brand's page");
  assert.equal(pick([page], 'linkedin', undefined), 'pg1');
  assert.equal(defaultAccount([page], 'linkedin'), null, 'no brand name, no guess');
  assert.equal(pick([{ id: 'f1', platform: 'facebook', type: 'fb_page', name: 'Touchline.xyz' }], 'facebook'), 'f1');
  assert.equal(pick([{ id: 'x1', platform: 'x', type: 'twitter', name: 'Touchline' }], 'x'), 'x1');
  assert.equal(pick([], 'facebook'), null);
});

// ============ REELS WITH A VOICE ============

const NARRATION = ['Match day mode is live.', 'Log goals, subs and minutes from the touchline.', 'It is all on one screen on your phone.'];

test('narration is optional, and needs one part for each line plus one for the screen', () => {
  assert.equal(validateSpec({ lines: LINES, screenUrl: SCREEN }).narration, null);
  assert.deepEqual(validateSpec({ lines: LINES, screenUrl: SCREEN, narration: NARRATION }).narration, NARRATION);
  assert.throws(() => validateSpec({ lines: LINES, screenUrl: SCREEN, narration: NARRATION.slice(0, 2) }), /Narration needs 3 parts/);
  assert.throws(() => validateSpec({ lines: LINES, screenUrl: SCREEN, narration: [...NARRATION.slice(0, 2), 'See touchline.xyz at https://touchline.xyz'] }), /cannot be spoken/);
  assert.throws(() => validateSpec({ lines: LINES, screenUrl: SCREEN, narration: [...NARRATION.slice(0, 2), 'x'.repeat(221)] }), /under 220/);
  assert.throws(() => validateSpec({ lines: LINES, screenUrl: SCREEN, narration: [...NARRATION.slice(0, 2), 'We are the only app that does this.'] }), /Not allowed on screen/);
});

test('an Instagram clip is the shape of a reel', () => {
  assert.deepEqual(VIDEO_SIZES.instagram, { width: 1080, height: 1920 });
  assert.deepEqual(VIDEO_SIZES.facebook, { width: 1080, height: 1350 });
});

test('the voice is one take, and each part is timed from the characters', async () => {
  const segments = ['Hi there.', 'Bye.'];
  const text = segments.join(' ');
  const alignment = {
    characters: [...text],
    character_start_times_seconds: [...text].map((_, i) => i * 0.1),
    character_end_times_seconds: [...text].map((_, i) => i * 0.1 + 0.1),
  };
  const times = segmentTimes(segments, alignment);
  assert.equal(times[0].start, 0);
  assert.ok(Math.abs(times[0].end - 0.9) < 1e-9);
  assert.ok(Math.abs(times[1].start - 1.0) < 1e-9, 'after the space between the parts');
  assert.ok(Math.abs(times[1].end - 1.4) < 1e-9);
  assert.throws(() => segmentTimes(segments, { character_start_times_seconds: [0], character_end_times_seconds: [0.1] }), /without timings/);

  assert.equal(voiceConfigured({}), false);
  await assert.rejects(speak(segments, { env: {} }), /not set up/);
  let asked = null;
  const fetchImpl = async (url, options) => {
    asked = { url, options };
    return { ok: true, json: async () => ({ audio_base64: Buffer.from('mp3 bytes').toString('base64'), alignment }) };
  };
  const spoken = await speak(segments, { fetchImpl, env: { ELEVENLABS_API_KEY: 'k' }, voice: 'laura' });
  assert.ok(asked.url.includes(`/text-to-speech/${DEFAULT_VOICE_ID}/with-timestamps`));
  assert.equal(asked.options.headers['xi-api-key'], 'k');
  assert.equal(JSON.parse(asked.options.body).text, 'Hi there. Bye.');
  assert.equal(spoken.audio.toString(), 'mp3 bytes');
  assert.equal(spoken.times.length, 2);
  await assert.rejects(
    speak(segments, { env: { ELEVENLABS_API_KEY: 'k' }, fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ detail: { message: 'missing the permission text_to_speech' } }) }) }),
    /missing the permission text_to_speech/,
  );
});

test('a spoken clip is timed to the voice: lines as they are said, then the screen, then the end card', () => {
  const times = [{ start: 0, end: 1.2 }, { start: 1.5, end: 5.3 }, { start: 5.8, end: 9 }, { start: 9.2, end: 11 }];
  const plan = voicedTimeline(times);
  assert.equal(plan.lines.length, 2);
  assert.ok(plan.lines[0] <= 0.2 + 1e-9 && plan.lines[1] > 1.2 && plan.lines[1] <= 1.5);
  assert.ok(plan.screen > plan.lines[1] && plan.screen <= 5.8, 'the screen comes up as its sentence starts');
  assert.ok(plan.end >= plan.screen + 2 && plan.end <= 9.2, 'the end card arrives with the closing line');
  assert.ok(plan.total >= 12, 'the picture outlasts the voice');
});

// Half a second of quiet MP3, standing in for the voice
function quietMp3(seconds) {
  const made = spawnSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=mono', '-t', String(seconds), '-f', 'mp3', '-'], { maxBuffer: 1e7 });
  return made.status === 0 ? made.stdout : null;
}
const streams = buffer => {
  const probe = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', '-i', 'pipe:0'], { input: buffer });
  return probe.status === 0 ? probe.stdout.toString().trim().split(/\s+/).sort() : null;
};

test('with narration and a voice the clip has sound; without a voice it is the silent clip as before', async t => {
  if (!(await ffmpegAvailable())) return t.skip('ffmpeg not installed');
  const audio = quietMp3(4);
  if (!audio) return t.skip('ffmpeg cannot make MP3 here');
  const screen = await phoneScreen();
  const spec = { platform: 'instagram', lines: LINES, narration: NARRATION, screenUrl: SCREEN };
  let said = null;
  const speakImpl = async segments => {
    said = segments;
    return { audio, times: [{ start: 0, end: 0.8 }, { start: 1, end: 1.8 }, { start: 2, end: 2.8 }, { start: 3, end: 3.9 }], durationSec: 3.9 };
  };
  const voiced = await renderClip(spec, { fetchImage: async () => screen, voiceReady: true, speakImpl });
  assert.deepEqual(said, [...NARRATION, 'Your first month of Pro is free.'], 'the closing line is spoken too');
  assert.equal(voiced.voiced, true);
  assert.equal(voiced.height, 1920);
  const found = streams(voiced.buffer);
  if (found) assert.deepEqual(found, ['audio', 'video']);

  const silent = await renderClip(spec, { fetchImage: async () => screen, voiceReady: false, speakImpl: async () => { throw new Error('must not be asked'); } });
  assert.equal(silent.voiced, false);
  assert.equal(silent.durationSec, Math.round(timeline(2).total * 10) / 10);
  const refused = await renderClip(spec, { fetchImage: async () => screen, voiceReady: true, speakImpl: async () => { throw new Error('ElevenLabs is down'); } });
  assert.equal(refused.voiced, false, 'a failed voiceover still gives a silent clip');
  const silentStreams = streams(silent.buffer);
  if (silentStreams) assert.deepEqual(silentStreams, ['video']);
});

test('an Instagram video is sent to Publer as a reel that also shows in the feed', async () => {
  const { schedulePost } = await import('../server/publer.js');
  await schedulePost('good-key', null, { accountId: 'acc_ig', platform: 'instagram', text: 'Half-time notes.', mediaId: 'media_1', mediaType: 'video' });
  const reel = fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.instagram;
  assert.equal(reel.type, 'video');
  assert.deepEqual(reel.details, { type: 'reel', feed: true });
  await schedulePost('good-key', null, { accountId: 'acc_ig', platform: 'instagram', text: 'A card.', mediaId: 'media_2', mediaType: 'photo' });
  assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.instagram.details, undefined, 'a photo is not a reel');
});

test('a reel made for Instagram also posts to Facebook, as a plain video (the Page refused reels)', async () => {
  const { schedulePost } = await import('../server/publer.js');
  await schedulePost('good-key', null, { accountId: 'acc_fb', platform: 'facebook', text: 'Half-time notes.', mediaId: 'media_3', mediaType: 'video', tall: true });
  assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.facebook.type, 'video');
  assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.facebook.details, undefined);

  // Through the post service: the same clip John approved for Instagram, sent to Facebook
  const reel = await videos.put('touchline', Buffer.from('fake reel'), { platform: 'instagram', width: 1080, height: 1920 });
  const mirrored = await service.createScheduledPost(workspace, { platform: 'facebook', content: 'Half-time notes, on Facebook too.', videoId: reel.id, source: 'marcus-cmo' });
  assert.equal(mirrored.status, 'scheduled');
  assert.equal(mirrored.video_id, reel.id, 'the same clip, not a new render');
  assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.facebook.details, undefined);

  const square = await videos.put('touchline', Buffer.from('fake clip'), { platform: 'facebook', width: 1080, height: 1350 });
  await service.createScheduledPost(workspace, { platform: 'facebook', content: 'An ordinary Facebook video about fixtures.', videoId: square.id, source: 'marcus-cmo' });
  assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.facebook.details, undefined);
});

test('a reel can go to TikTok: video only, to the TikTok account Publer has, with TikTok\'s own options', async () => {
  await assert.rejects(service.createScheduledPost(workspace, { platform: 'tiktok', content: 'Words but no video.', source: 'marcus-cmo' }), /needs a video/);
  await assert.rejects(service.createScheduledPost(workspace, { platform: 'snapchat', content: 'x', source: 'marcus-cmo' }), /tiktok/);

  fake.state.accounts.push({ id: 'acc_tt', name: 'Touchline', provider: 'tiktok', type: 'tiktok' });
  const reel = await videos.put('touchline', Buffer.from('fake reel for tiktok'), { platform: 'instagram', width: 1080, height: 1920 });
  const post = await service.createScheduledPost(workspace, { platform: 'tiktok', content: 'Half-time notes, on TikTok. #grassrootsfootball', videoId: reel.id, source: 'marcus-cmo' });
  assert.equal(post.status, 'scheduled');
  const sent = fake.state.scheduleCalls.at(-1).bulk.posts[0];
  assert.equal(sent.accounts[0].id, 'acc_tt');
  assert.equal(sent.networks.tiktok.type, 'video');
  assert.equal(sent.networks.tiktok.media[0].type, 'video');
  assert.deepEqual(sent.networks.tiktok.details, { privacy: 'PUBLIC_TO_EVERYONE', comment: true, duet: true, stitch: true, promotional: false, paid: false });
});

test('the voice is made on the newest speech model, falling back only when a model is refused', async () => {
  const segments = ['Hi there.', 'Bye.'];
  const text = segments.join(' ');
  const alignment = { characters: [...text], character_start_times_seconds: [...text].map((_, i) => i * 0.1), character_end_times_seconds: [...text].map((_, i) => i * 0.1 + 0.1) };
  const good = { ok: true, status: 200, json: async () => ({ audio_base64: Buffer.from('mp3').toString('base64'), alignment }) };
  assert.equal(SPEECH_MODELS[0], 'eleven_v4', 'the model the voice was chosen on comes first');

  let asked = [];
  const first = await speak(segments, { env: { ELEVENLABS_API_KEY: 'k' }, fetchImpl: async (url, o) => { asked.push(JSON.parse(o.body).model_id); return good; } });
  assert.deepEqual(asked, ['eleven_v4']);
  assert.equal(first.model, 'eleven_v4');

  asked = [];
  const fell = await speak(segments, { env: { ELEVENLABS_API_KEY: 'k' }, fetchImpl: async (url, o) => {
    const model = JSON.parse(o.body).model_id; asked.push(model);
    return model === 'eleven_multilingual_v2' ? good : { ok: false, status: 400, json: async () => ({ detail: { message: 'model not supported here' } }) };
  } });
  assert.deepEqual(asked, SPEECH_MODELS, 'each refused model is followed by the next');
  assert.equal(fell.model, 'eleven_multilingual_v2');

  asked = [];
  await assert.rejects(speak(segments, { env: { ELEVENLABS_API_KEY: 'k' }, fetchImpl: async (url, o) => { asked.push(JSON.parse(o.body).model_id); return { ok: false, status: 401, json: async () => ({ detail: { message: 'bad key' } }) }; } }), /bad key/);
  assert.equal(asked.length, 1, 'a key problem is not retried on other models');

  asked = [];
  await speak(segments, { env: { ELEVENLABS_API_KEY: 'k', ELEVENLABS_MODEL_ID: 'eleven_v3' }, fetchImpl: async (url, o) => { asked.push(JSON.parse(o.body).model_id); return good; } });
  assert.deepEqual(asked, ['eleven_v3'], 'a model set in Railway is used alone');
});

test('two voices, Laura and Aaron: a clip can ask for one, and otherwise the words decide', async () => {
  assert.deepEqual(Object.keys(VOICES), ['laura', 'aaron']);
  assert.notEqual(VOICES.laura, VOICES.aaron);
  // The same script always gets the same voice, and different scripts use both
  assert.equal(pickVoice('Forty cones on Friday.'), pickVoice('Forty cones on Friday.'));
  const picked = new Set(Array.from({ length: 40 }, (_, i) => pickVoice(`A script about week ${i} of the season.`)));
  assert.deepEqual([...picked].sort(), ['aaron', 'laura']);

  const segments = ['Hi there.', 'Bye.'];
  const text = segments.join(' ');
  const alignment = { characters: [...text], character_start_times_seconds: [...text].map((_, i) => i * 0.1), character_end_times_seconds: [...text].map((_, i) => i * 0.1 + 0.1) };
  const urls = [];
  const fetchImpl = async (url) => { urls.push(url); return { ok: true, status: 200, json: async () => ({ audio_base64: Buffer.from('mp3').toString('base64'), alignment }) }; };
  const aaron = await speak(segments, { fetchImpl, env: { ELEVENLABS_API_KEY: 'k' }, voice: 'aaron' });
  assert.equal(aaron.voice, 'aaron');
  assert.ok(urls.at(-1).includes(`/text-to-speech/${VOICES.aaron}/`));
  const auto = await speak(segments, { fetchImpl, env: { ELEVENLABS_API_KEY: 'k' }, voice: 'someone-else' });
  assert.equal(auto.voice, pickVoice(text), 'an unknown name falls back to the pick');
  const fixed = await speak(segments, { fetchImpl, env: { ELEVENLABS_API_KEY: 'k', ELEVENLABS_VOICE_ID: 'vid_custom' }, voice: 'aaron' });
  assert.ok(urls.at(-1).includes('/text-to-speech/vid_custom/'), 'a voice set in Railway is the only voice');
  assert.equal(fixed.voice, 'custom');
  assert.equal(validateSpec({ lines: LINES, screenUrl: SCREEN, voice: 'aaron' }).voice, 'aaron');
  assert.equal(validateSpec({ lines: LINES, screenUrl: SCREEN, voice: 'nobody' }).voice, null);
});

test('the first frame of a clip already shows its first line, so the cover is never blank', async t => {
  assert.ok(timeline(3).lines[0] < 0, 'silent clips');
  assert.ok(voicedTimeline([{ start: 0.4, end: 1 }, { start: 1.5, end: 3 }, { start: 3.5, end: 5 }, { start: 5.5, end: 7 }]).lines[0] < 0, 'spoken clips');
  if (!(await ffmpegAvailable())) return t.skip('ffmpeg not installed');
  const clip = await renderClip({ platform: 'instagram', lines: LINES, screenUrl: SCREEN }, { fetchImage: async () => phoneScreen(), voiceReady: false });
  const frame = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-frames:v', '1', '-vf', 'crop=1080:500:0:330,scale=108:50,format=gray', '-f', 'rawvideo', '-'], { input: clip.buffer, maxBuffer: 1e7 });
  if (frame.status !== 0) return t.skip('ffmpeg cannot read from a pipe here');
  const bright = [...frame.stdout].filter(v => v > 150).length;
  assert.ok(bright > 40, `white text in the first frame (${bright} bright pixels)`);
});

test('a sketch is labelled as AI-generated on every channel; a product clip is not', async () => {
  const sketch = await videos.put('touchline', Buffer.from('fake sketch'), { platform: 'instagram', kind: 'sketch', width: 1080, height: 1920 });
  await service.createScheduledPost(workspace, { platform: 'facebook', content: 'Forty cones on Friday. A sketch for Facebook.', videoId: sketch.id, source: 'marcus-cmo' });
  assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].accounts[0].ai_generated, true);
  await service.createScheduledPost(workspace, { platform: 'tiktok', content: 'Forty cones on Friday. A sketch for TikTok.', videoId: sketch.id, source: 'marcus-cmo' });
  assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].accounts[0].ai_generated, true);
  const demo = await videos.put('touchline', Buffer.from('fake demo'), { platform: 'instagram', width: 1080, height: 1920 });
  await service.createScheduledPost(workspace, { platform: 'facebook', content: 'Match day mode, a real product screen.', videoId: demo.id, source: 'marcus-cmo' });
  assert.equal('ai_generated' in fake.state.scheduleCalls.at(-1).bulk.posts[0].accounts[0], false);
});

test('the newest follower count is found whatever shape Publer sends the chart in', async () => {
  const { readFollowerCount } = await import('../server/publer.js');
  assert.equal(readFollowerCount(316), 316);
  assert.equal(readFollowerCount({ summary: { total: 316, latest: 318 } }), 318);
  assert.equal(readFollowerCount({ series: [{ date: '2026-12-07', value: 310 }, { date: '2026-12-14', value: 316, last_value: 317 }] }), 317);
  assert.equal(readFollowerCount([{ value: 1 }, { value: 4 }]), 4);
  assert.equal(readFollowerCount({ data: [] }), null);
  assert.equal(readFollowerCount(null), null);
  assert.equal(readFollowerCount({ latest: 0 }), 0, 'a new account really has none');
});

// ============ PHOTO CAROUSELS ============

const SLIDES = [
  { heading: 'Five things every under-nines coach learns in week one', body: '' },
  { heading: 'Nobody listens to a team talk longer than thirty seconds', body: 'Say one thing. Then let them play.' },
  { heading: 'The best drill is a small game', body: 'Three against three gives every child ten times the touches of a line.' },
  { heading: 'Save this for Saturday morning', body: 'More from the touchline every week.' },
];

test('a carousel needs 3 to 8 slides with short words, and each slide draws as a branded card', async () => {
  const { validateSlides, renderSlides, SLIDE_SIZE } = await import('../server/slides.js');
  assert.equal(validateSlides(SLIDES).length, 4);
  assert.throws(() => validateSlides(SLIDES.slice(0, 2)), /3 to 8 slides/);
  assert.throws(() => validateSlides([...SLIDES.slice(0, 3), { heading: 'x'.repeat(71) }]), /heading/);
  assert.throws(() => validateSlides([...SLIDES.slice(0, 3), { heading: 'More at https://touchline.xyz' }]), /caption, not on a slide/);
  assert.throws(() => validateSlides([...SLIDES.slice(0, 3), { heading: 'We are the only app for this' }]), /Not allowed on a slide/);
  const pngs = await renderSlides(SLIDES);
  assert.equal(pngs.length, 4);
  const meta = await sharp(pngs[0]).metadata();
  assert.deepEqual([meta.width, meta.height, meta.format], [SLIDE_SIZE.width, SLIDE_SIZE.height, 'png']);
});

test('a carousel goes to Instagram as one photo post with every slide, and to TikTok with a title and music', async () => {
  const insta = await service.createScheduledPost(workspace, { platform: 'instagram', content: 'Five things from week one. Which did you learn the hard way?', slides: SLIDES, generateImage: true, source: 'marcus-cmo' });
  assert.equal(insta.status, 'scheduled');
  const sent = fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.instagram;
  assert.equal(sent.type, 'photo');
  assert.equal(sent.media.length, 4);
  assert.ok(sent.media.every(m => m.type === 'photo' && m.id));
  assert.equal(sent.details, undefined, 'not a reel');

  const tiktok = await service.createScheduledPost(workspace, { platform: 'tiktok', content: 'Five things from week one, for TikTok.', slides: SLIDES, source: 'marcus-cmo' });
  assert.equal(tiktok.status, 'scheduled');
  const tt = fake.state.scheduleCalls.at(-1).bulk.posts[0].networks.tiktok;
  assert.equal(tt.type, 'photo');
  assert.equal(tt.media.length, 4);
  assert.equal(tt.title, 'Five things every under-nines coach learns in week one');
  assert.equal(tt.details.auto_add_music, true);
  assert.equal('duet' in tt.details, false, 'duet and stitch are for videos');

  await assert.rejects(service.createScheduledPost(workspace, { platform: 'linkedin', content: 'x', slides: SLIDES, source: 'marcus-cmo' }), /Carousels are for/);
  const reel = await videos.put('touchline', Buffer.from('v'), { platform: 'instagram', width: 1080, height: 1920 });
  await assert.rejects(service.createScheduledPost(workspace, { platform: 'instagram', content: 'x', slides: SLIDES, videoId: reel.id, source: 'marcus-cmo' }), /no video or image link/);
});

test('the AI label is sent to Facebook as well as Instagram', async () => {
  const { schedulePost } = await import('../server/publer.js');
  for (const [accountId, platform] of [['acc_fb', 'facebook'], ['acc_ig', 'instagram']]) {
    await schedulePost('good-key', null, { accountId, platform, text: 'A sketch.', mediaId: 'media_9', mediaType: 'video', tall: true, aiGenerated: true });
    assert.equal(fake.state.scheduleCalls.at(-1).bulk.posts[0].accounts[0].ai_generated, true);
  }
});
