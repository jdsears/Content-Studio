import sharp from 'sharp';
import { TOUCHLINE_COLOURS, touchlineMarkSvg, checkContent } from '../shared/brand.js';
import { interFont, drawable, wrapLines, textPath } from './cards.js';

// ============ PHOTO CAROUSELS (Touchline) ============
// A set of three to eight slides people swipe through on Instagram and TikTok:
// a hook, a few tips, a last slide. Each slide is a branded card with a
// heading and a couple of lines under it. Carousels are saved and re-shown to
// followers who did not finish them, and suit "five things" posts that a
// reel would rush.

export const SLIDE_SIZE = { width: 1080, height: 1350 };

export class SlideError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

const tidy = text => String(text || '').replace(/\s+/g, ' ').trim();

/** Check a carousel's slides. Pure. Returns the cleaned slides or throws. */
export function validateSlides(slides) {
  const list = (Array.isArray(slides) ? slides : []).map(s => ({ heading: tidy(s?.heading), body: tidy(s?.body) }));
  if (list.length < 3 || list.length > 8) throw new SlideError('A carousel needs 3 to 8 slides');
  for (const slide of list) {
    if (!slide.heading || slide.heading.length > 70) throw new SlideError('Each slide needs a heading of up to 70 characters');
    if (slide.body.length > 200) throw new SlideError('Keep the words under a heading to 200 characters');
  }
  const words = list.flatMap(s => [s.heading, s.body]);
  if (words.some(w => /https?:\/\/|www\.|#\w/i.test(w))) throw new SlideError('Links and hashtags belong in the caption, not on a slide');
  const problems = words.flatMap(text => checkContent('touchline', text));
  if (problems.length) throw new SlideError(`Not allowed on a slide: ${problems.map(p => p.message).join('; ')}`);
  return list;
}

/** One slide as SVG. Pure. */
export function slideSvg({ heading, body, index, count }) {
  const { width, height } = SLIDE_SIZE;
  const { navy, green, white } = TOUCHLINE_COLOURS;
  const bold = interFont(700);
  const regular = interFont(400);
  const semibold = interFont(600);
  const pad = 88;
  const maxWidth = width - pad * 2;
  let size = index === 0 ? 104 : 84;
  let rows = wrapLines(bold, drawable(bold, heading), size, maxWidth);
  while (rows.length > 4 && size > 56) {
    size -= 8;
    rows = wrapLines(bold, drawable(bold, heading), size, maxWidth);
  }
  const bodySize = 46;
  const bodyRows = body ? wrapLines(regular, drawable(regular, body), bodySize, maxWidth) : [];
  const headingTop = 400;
  const headingHeight = rows.length * size * 1.1;
  const bodyTop = headingTop + headingHeight + 56;
  const last = index === count - 1;
  const parts = [
    `<defs><radialGradient id="g" cx="50%" cy="100%" r="75%"><stop offset="0" stop-color="${green}" stop-opacity="0.20"/><stop offset="1" stop-color="${green}" stop-opacity="0"/></radialGradient></defs>`,
    `<rect width="${width}" height="${height}" fill="${navy}"/>`,
    `<rect x="0" y="${height * 0.5}" width="${width}" height="${height * 0.5}" fill="url(#g)"/>`,
    `<g transform="translate(${pad} 92) scale(1.45)">${touchlineMarkSvg(white)}</g>`,
    textPath(regular, 'Touchline', pad + 108, 138, 44, white),
    textPath(semibold, `${index + 1} / ${count}`, width - pad - semibold.getAdvanceWidth(`${index + 1} / ${count}`, 34), 134, 34, '#8FA0BC'),
    `<rect x="${pad}" y="${headingTop - 44}" width="96" height="8" rx="4" fill="${index === 0 ? '#F5B800' : green}"/>`,
    ...rows.map((row, r) => textPath(bold, row, pad, headingTop + size + r * size * 1.1, size, white)),
    ...bodyRows.map((row, r) => textPath(regular, row, pad, bodyTop + bodySize + r * bodySize * 1.32, bodySize, '#C5CFE0')),
    textPath(semibold, last ? 'touchline.xyz' : 'Swipe', pad, height - 84, 34, last ? green : '#8FA0BC'),
  ];
  if (!last) parts.push(`<path d="M ${pad + semibold.getAdvanceWidth('Swipe', 34) + 18} ${height - 96} h 44 m -14 -12 l 14 12 l -14 12" fill="none" stroke="#8FA0BC" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${parts.join('')}</svg>`;
}

/** Every slide as a PNG buffer, in order. */
export async function renderSlides(slides) {
  const list = validateSlides(slides);
  const out = [];
  for (let i = 0; i < list.length; i++) {
    out.push(await sharp(Buffer.from(slideSvg({ ...list[i], index: i, count: list.length }))).png().toBuffer());
  }
  return out;
}
