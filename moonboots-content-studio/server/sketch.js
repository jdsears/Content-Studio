import sharp from 'sharp';
import { spawn } from 'child_process';
import { promises as fs, existsSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import crypto from 'crypto';
import { TOUCHLINE_COLOURS, touchlineMarkSvg, checkContent } from '../shared/brand.js';
import { interFont, drawable, wrapLines, textPath } from './cards.js';
import { VideoError, ffmpegPath, endCardSvg } from './video.js';
import { speak, voiceConfigured, VOICES } from './voiceover.js';
import { measureLufs, gainFor } from './loudness.js';
import { FOOTAGE, MUSIC, CLIP_SECONDS, clipPath, musicPath } from './footage.js';

// ============ SKETCH REELS (Touchline) ============
// A short, dry joke about grassroots football life, with no product pitch:
// two to four scenes from the footage library, each with a heading on screen
// and a line spoken over it, then a sign-off on the Touchline end card. Always
// 9:16 and always spoken; the picture is cut to the voice. A light music bed
// and a little of each clip's own sound sit underneath.

const WIDTH = 1080;
const HEIGHT = 1920;
const FPS = 30;
const LEAD = 0.25;            // silence before the voice starts
const DEFAULT_SIGNOFF = "Grassroots football. We wouldn't swap it.";
// Loudness, in LUFS. The voice is brought up to the level phones expect and the music
// held well under it: the first live sketch had them the wrong way round, because the
// voice file arrives far quieter than the music (Dec 2026). Whatever comes in, this comes out.
export const VOICE_LUFS = -16;
export const MUSIC_LUFS = -36;
export const AMBIENT_LUFS = -40;
// A measured, fixed volume change for each sound (see loudness.js for why not loudnorm).
// The limiter only catches the odd peak after the voice is turned up.
export const voiceFilter = gain => `volume=${gain}dB,alimiter=limit=0.84:level=disabled`;
export const quietFilter = gain => `volume=${gain}dB`;

const tidy = text => String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** A music bed picked from the sketch's own words, so sketches vary but one sketch always gets the same. Pure. */
export function pickMusic(text, beds = Object.keys(MUSIC)) {
  let hash = 0;
  for (const c of String(text || '')) hash = (hash * 33 + c.charCodeAt(0)) >>> 0;
  return beds[hash % beds.length];
}

/** Check a sketch. Pure. Returns the cleaned spec or throws. */
export function validateSketch({ platform = 'instagram', title, scenes, signoff, music, voice } = {}) {
  const list = (Array.isArray(scenes) ? scenes : []).map(s => ({ clip: tidy(s?.clip), heading: tidy(s?.heading), say: tidy(s?.say) }));
  if (list.length < 2 || list.length > 4) throw new VideoError('A sketch needs 2 to 4 scenes');
  for (const scene of list) {
    if (!FOOTAGE[scene.clip]) throw new VideoError(`Unknown clip "${scene.clip}". Clips: ${Object.keys(FOOTAGE).join(', ')}`);
    if (!scene.heading || scene.heading.length > 34) throw new VideoError('Each scene needs a heading of up to 34 characters');
    if (!scene.say || scene.say.length > 170) throw new VideoError('Each scene needs a spoken line of up to 170 characters');
  }
  if (new Set(list.map(s => s.clip)).size !== list.length) throw new VideoError('Use each clip once in a sketch');
  const eyebrow = tidy(title).slice(0, 40);
  const end = { line: tidy(signoff?.line) || DEFAULT_SIGNOFF, say: tidy(signoff?.say) || tidy(signoff?.line) || DEFAULT_SIGNOFF };
  if (end.line.length > 60 || end.say.length > 120) throw new VideoError('Keep the sign-off short: 60 characters on screen, 120 spoken');
  const words = [eyebrow, end.line, end.say, ...list.flatMap(s => [s.heading, s.say])];
  if (words.some(w => /https?:\/\/|www\.|#\w/i.test(w))) throw new VideoError('Links and hashtags belong in the post, not the video');
  const problems = words.flatMap(text => checkContent('touchline', text));
  if (problems.length) throw new VideoError(`Not allowed in a video: ${problems.map(p => p.message).join('; ')}`);
  const bed = MUSIC[music] ? music : pickMusic(list.map(s => s.say).join(' '));
  return { kind: 'sketch', platform, title: eyebrow, scenes: list, signoff: end, music: bed, voice: VOICES[voice] ? voice : null };
}

/**
 * When each scene runs, from when each line is spoken. Pure.
 * times: [{ start, end }] for each scene's line, then the sign-off.
 * A scene lasts until the next line starts; a clip that is too short for its
 * line is slowed a little, and held on its last frame beyond that.
 */
export function sketchTimeline(times, clipSeconds = CLIP_SECONDS) {
  const count = times.length - 1;
  const cut = i => (i === 0 ? 0 : times[i].start + LEAD - 0.2);
  const scenes = Array.from({ length: count }, (_, i) => {
    const start = cut(i);
    const duration = cut(i + 1) - start;
    const speed = Math.min(1.5, Math.max(1, duration / (clipSeconds - 0.4)));
    return { start, duration, speed };
  });
  const endStart = cut(count);
  const endDuration = Math.max(2.8, times[count].end - times[count].start + 1.6);
  return { scenes, end: { start: endStart, duration: endDuration }, total: endStart + endDuration };
}

// The words over a scene: a soft shade so they read on any footage, the brand, the title and the heading
function overlaySvg({ title, heading, index, count }) {
  const { white } = TOUCHLINE_COLOURS;
  const bold = interFont(700);
  const regular = interFont(400);
  const pad = 84;
  let size = 112;
  let rows = wrapLines(bold, drawable(bold, heading), size, WIDTH - pad * 2);
  while (rows.length > 2 && size > 72) {
    size -= 8;
    rows = wrapLines(bold, drawable(bold, heading), size, WIDTH - pad * 2);
  }
  const eyebrow = [title, count > 1 ? `${index + 1} of ${count}` : ''].filter(Boolean).join('  ·  ').toUpperCase();
  const semibold = interFont(600);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">`
    + `<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1">`
    + `<stop offset="0" stop-color="#080E1C" stop-opacity="0.80"/><stop offset="0.28" stop-color="#080E1C" stop-opacity="0.55"/>`
    + `<stop offset="0.48" stop-color="#080E1C" stop-opacity="0"/><stop offset="0.72" stop-color="#080E1C" stop-opacity="0"/>`
    + `<stop offset="1" stop-color="#080E1C" stop-opacity="0.6"/></linearGradient></defs>`
    + `<rect width="${WIDTH}" height="${HEIGHT}" fill="url(#s)"/>`
    + `<g transform="translate(${pad} 222) scale(1.45)">${touchlineMarkSvg(white)}</g>`
    + textPath(regular, 'Touchline', pad + 108, 268, 44, white)
    + (eyebrow ? textPath(semibold, drawable(semibold, eyebrow), pad, 400, 36, '#F5B800') : '')
    + rows.map((row, r) => textPath(bold, row, pad, 430 + size + r * size * 1.06, size, white)).join('')
    + '</svg>';
}

const run = (args) => new Promise((resolve, reject) => {
  const child = spawn(ffmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += d; });
  child.on('error', error => reject(new VideoError(error.code === 'ENOENT' ? 'ffmpeg is not installed on this server' : error.message, 503)));
  child.on('exit', code => (code === 0 ? resolve() : reject(new VideoError(`ffmpeg failed: ${stderr.slice(-400)}`, 500))));
});

/**
 * Render a sketch. Returns { buffer (MP4), durationSec, width, height, voiced: true }.
 * A sketch is nothing without its voice, so no voice is an error (503), not a silent clip.
 */
export async function renderSketch(input, { speakImpl = speak, voiceReady = voiceConfigured(), measureImpl = measureLufs } = {}) {
  const spec = validateSketch(input);
  const missing = spec.scenes.find(s => !existsSync(clipPath(s.clip)));
  if (missing) throw new VideoError(`The clip "${missing.clip}" is not on this server`, 503);
  if (!voiceReady) throw new VideoError('A sketch needs a voice, and voiceover is not set up (ELEVENLABS_API_KEY)', 503);
  let voice;
  try {
    voice = await speakImpl([...spec.scenes.map(s => s.say), spec.signoff.say], { voice: spec.voice });
  } catch (error) {
    throw new VideoError(`The voice for this sketch could not be made: ${error.message}`, 503);
  }
  const plan = sketchTimeline(voice.times);
  const count = spec.scenes.length;

  const stem = join(tmpdir(), `sketch-${crypto.randomBytes(6).toString('hex')}`);
  const files = [];
  const write = async (name, data) => { const path = `${stem}-${name}`; await fs.writeFile(path, data); files.push(path); return path; };
  const out = `${stem}.mp4`;
  files.push(out);
  try {
    const voiceFile = await write('voice.mp3', voice.audio);
    const overlays = [];
    for (let i = 0; i < count; i++) {
      overlays.push(await write(`o${i}.png`, await sharp(Buffer.from(overlaySvg({ title: spec.title, heading: spec.scenes[i].heading, index: i, count }))).png().toBuffer()));
    }
    const endFile = await write('end.png', await sharp(Buffer.from(endCardSvg({ width: WIDTH, height: HEIGHT, opacity: 1, cta: spec.signoff.line }))).flatten({ background: TOUCHLINE_COLOURS.navy }).png().toBuffer());
    const bed = musicPath(spec.music);
    const withMusic = bed && existsSync(bed);
    // Measure each sound once, then set its level with a plain volume change
    const voiceGain = gainFor(await measureImpl(voiceFile), VOICE_LUFS, 6);
    const musicGain = withMusic ? gainFor(await measureImpl(bed), MUSIC_LUFS, -22) : 0;
    const clipGains = [];
    for (const s of spec.scenes) clipGains.push(gainFor(await measureImpl(clipPath(s.clip)), AMBIENT_LUFS, -20));

    // Inputs: the clips, the end card, the overlays, the voice, then the music
    const args = ['-v', 'error', '-y'];
    spec.scenes.forEach(s => args.push('-i', clipPath(s.clip)));
    args.push('-loop', '1', '-t', plan.end.duration.toFixed(3), '-i', endFile);
    overlays.forEach(o => args.push('-loop', '1', '-i', o));
    args.push('-i', voiceFile);
    if (withMusic) args.push('-stream_loop', '-1', '-i', bed);
    const endIn = count;
    const overlayIn = i => count + 1 + i;
    const voiceIn = count * 2 + 1;
    const musicIn = voiceIn + 1;

    const filters = [];
    plan.scenes.forEach((scene, i) => {
      const d = scene.duration.toFixed(3);
      filters.push(`[${i}:v]setpts=${scene.speed.toFixed(4)}*PTS,scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=increase,crop=${WIDTH}:${HEIGHT},setsar=1,fps=${FPS},tpad=stop_mode=clone:stop_duration=6,trim=0:${d},setpts=PTS-STARTPTS[c${i}]`);
      filters.push(`[${overlayIn(i)}:v]format=rgba,fps=${FPS},trim=0:${d},setpts=PTS-STARTPTS[o${i}]`);
      filters.push(`[c${i}][o${i}]overlay=shortest=1,format=yuv420p[s${i}]`);
      filters.push(`[${i}:a]atempo=${(1 / scene.speed).toFixed(4)},${quietFilter(clipGains[i])},apad,atrim=0:${d},asetpts=N/SR/TB[a${i}]`);
    });
    filters.push(`[${endIn}:v]scale=${WIDTH}:${HEIGHT},setsar=1,fps=${FPS},format=yuv420p,fade=t=in:st=0:d=0.35[e]`);
    filters.push(`${plan.scenes.map((_, i) => `[s${i}]`).join('')}[e]concat=n=${count + 1}:v=1:a=0[v]`);
    filters.push(`${plan.scenes.map((_, i) => `[a${i}]`).join('')}concat=n=${count}:v=0:a=1,apad[amb]`);
    filters.push(`[${voiceIn}:a]${voiceFilter(voiceGain)},adelay=${Math.round(LEAD * 1000)}:all=1,apad[vo]`);
    const total = plan.total.toFixed(3);
    if (withMusic) {
      filters.push(`[${musicIn}:a]atrim=0:${(plan.total + 1).toFixed(3)},${quietFilter(musicGain)},afade=t=out:st=${Math.max(0, plan.total - 1.8).toFixed(3)}:d=1.7[mu]`);
      filters.push(`[amb][vo][mu]amix=inputs=3:normalize=0,atrim=0:${total}[a]`);
    } else {
      filters.push(`[amb][vo]amix=inputs=2:normalize=0,atrim=0:${total}[a]`);
    }
    args.push('-filter_complex', filters.join(';'), '-map', '[v]', '-map', '[a]', '-t', total,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast', '-crf', '22',
      '-c:a', 'aac', '-b:a', '160k', '-ar', '44100', '-movflags', '+faststart', out);
    await run(args);
    const buffer = await fs.readFile(out);
    return { buffer, durationSec: Math.round(plan.total * 10) / 10, width: WIDTH, height: HEIGHT, voiced: true, voiceModel: voice.model || null, voice: voice.voice || null };
  } finally {
    for (const file of files) fs.unlink(file).catch(() => {});
  }
}
