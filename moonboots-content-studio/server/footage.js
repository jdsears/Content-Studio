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
  // Added 23 December 2026. Brand names and badges the model drew on kit were painted out.
  'corner-flag': 'A coach in a red bobble hat strains to push a corner flag into frosty ground, then stands and stares at it',
  'frozen-ball': 'A coach drops a football on a frosty pitch; it lands dead and does not bounce, and she looks at the camera, unimpressed',
  'cold-coach': 'A coach in a huge coat and woolly hat stamps, blows into his gloves, breath clouding, then folds his arms and carries on watching',
  'last-cone': 'A coach alone on a dark pitch with a stack of cones under his arm sweeps a phone torch over the grass and finds one last cone',
  'pitch-inspection': 'Two volunteers in wellies stand shin deep in brown water in the goalmouth, looking down at it gravely',
  'lost-coin': 'A referee and two coaches on their hands and knees search the mud together for something small they have dropped',
  'keeper-dog': 'A young goalkeeper crouches by the post making a fuss of a scruffy, delighted dog while the game goes on far behind',
  'linesman-flag': 'A smiling volunteer holds out a linesman\'s flag; parents look away or at their phones, and one dad finds it in his hand, horrified',
  'goal-celebration': 'Children in orange kit run together into a happy group hug on a muddy pitch',
  'sinking-chair': 'A dad in a camping chair slowly tips backwards into the mud, holding his steaming cup perfectly level',
  'umbrella': 'A mum on the touchline fights a black umbrella that the wind has wrecked, then calmly puts what is left of it back up',
  'clean-car': 'Seen from inside a car with the seats carefully covered: a very muddy child climbs in while dad watches from outside',
  'shin-pads': 'A parent kneels by the pitch emptying a kit bag: bananas, a toy dinosaur, a jumper, and still searching',
  'tea-urn': 'In a steamy clubhouse kitchen an older volunteer pours tea along a row of mismatched mugs from a huge metal flask',
  'shed-nets': 'A coach pulls on a net in the equipment shed and a huge tangle of nets, balls, poles and bibs slides out at him',
  'wonky-line': 'A volunteer marks a touchline in the mist, turns round, and sees it zigzags all the way back',
  'washing-line': 'A coach pegs the last of a very long line of orange and yellow bibs on a garden washing line and steps back, pleased',
};

export const MUSIC = {
  playful: 'Light and bouncy: plucked strings, hand claps and ukulele',
  warm: 'Warm and homely: fingerpicked guitar, soft brushes and piano',
  sly: 'Dry and tiptoeing: pizzicato strings, bassoon and woodblock',
  brass: 'Match day: a small village brass band at a brisk pace',
};

export const clipPath = id => (FOOTAGE[id] ? join(FOOTAGE_DIR, `${id}.mp4`) : null);
export const musicPath = id => (MUSIC[id] ? join(MUSIC_DIR, `${id}.mp3`) : null);

/** The clips that are really on disk, for Touchline HQ to offer Marcus. */
export function availableFootage() {
  return Object.entries(FOOTAGE)
    .filter(([id]) => existsSync(clipPath(id)))
    .map(([id, about]) => ({ id, about }));
}
