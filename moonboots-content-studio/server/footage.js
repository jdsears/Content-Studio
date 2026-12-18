// ============ THE FOOTAGE LIBRARY (sketch reels) ============
// Short clips of grassroots football life, made once with AI video and looked
// over by John before use (Dec 2026). Nothing here shows a real person: every
// clip was generated from a description, with no likeness of anyone. A sketch
// reel picks its scenes from this list, so no reel ever contains footage John
// has not seen. To add a clip: put <id>.mp4 (720x1280, about 5 seconds, with a
// sound track) in assets/footage and describe it here.

import { existsSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'assets');
export const FOOTAGE_DIR = join(ROOT, 'footage');
export const MUSIC_DIR = join(ROOT, 'music');
export const CLIP_SECONDS = 5;

export const FOOTAGE = {
  'cone-bag': 'A coach tips a mesh bag of cones onto a muddy pitch; only a few fall out and he looks up in disbelief',
  'weather-app': 'A phone showing a weather app held over a waterlogged pitch, then a coach pulling her hood up as the rain comes in',
  'headcount': 'From behind a coach as he counts children in bibs on the pitch by pointing, then scratches his head',
  'kit-bag': 'A coach at an open car boot pulls a tangle of bibs and odd socks out of a huge kit bag and stares at it',
  'goalposts': 'Two volunteers struggle to carry a small portable goal across the pitch with the net tangled round one of them',
  'touchline-parents': 'A row of parents in big coats on the touchline with umbrellas and mugs; one dad calls out advice while a mum sips her tea',
  'whiteboard': 'A coach crouches writing on a tactics board, surrounded by children in bibs who are looking anywhere else',
  'lost-ball': 'A coach peers over a hedge full of brambles, reaches in and pulls out a muddy football',
  'half-time-oranges': 'A tub of orange segments held out at half-time; small muddy hands empty it in seconds',
  'muddy-boots': 'A parent bangs two very muddy football boots together at the car boot and mud goes everywhere',
};

export const MUSIC = {
  playful: 'Light and bouncy: plucked strings, hand claps and ukulele',
};

export const clipPath = id => (FOOTAGE[id] ? join(FOOTAGE_DIR, `${id}.mp4`) : null);
export const musicPath = id => (MUSIC[id] ? join(MUSIC_DIR, `${id}.mp3`) : null);

/** The clips that are really on disk, for Touchline HQ to offer Marcus. */
export function availableFootage() {
  return Object.entries(FOOTAGE)
    .filter(([id]) => existsSync(clipPath(id)))
    .map(([id, about]) => ({ id, about }));
}
