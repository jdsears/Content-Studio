// How loud a sound file is, and the fixed volume change that brings it to a target.
//
// A plain volume change is used on purpose. ffmpeg's "loudnorm" filter was tried
// first (18 Dec 2026) and left a hole in the sound of a posted reel between about
// 0.6 and 3 seconds, so it must not come back.
import { spawn } from 'node:child_process';
import { ffmpegPath } from './video.js';

/** Integrated loudness of a file in LUFS, or null if it can't be measured (no sound, silence). */
export function measureLufs(file) {
  return new Promise(resolve => {
    const child = spawn(ffmpegPath(), ['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128', '-f', 'null', '-'], { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', d => { stderr += d; });
    child.on('error', () => resolve(null));
    child.on('exit', () => resolve(readLufs(stderr)));
  });
}

/** Pull the final integrated loudness out of ffmpeg's summary. Pure. */
export function readLufs(report) {
  const summary = String(report || '').split('Integrated loudness:').pop();
  const found = /I:\s*(-?\d+(?:\.\d+)?) LUFS/.exec(summary);
  const value = found ? Number(found[1]) : NaN;
  return Number.isFinite(value) && value > -69 ? value : null;
}

/** The volume change (dB) that takes a measured loudness to the target. Pure; never extreme. */
export function gainFor(measured, target, fallback = 0) {
  if (measured == null) return fallback;
  return Math.round(Math.max(-40, Math.min(30, target - measured)) * 10) / 10;
}
