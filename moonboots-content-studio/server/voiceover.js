// ============ VOICEOVER FOR VIDEOS (ElevenLabs) ============
// A reel with a voice travels further than a silent one. When a clip comes
// with narration, the whole of it is spoken in one request, so it sounds like
// one person talking, and ElevenLabs says when each character is spoken. The
// video is then timed to the voice: each line appears as it is said.
//
// Needs ELEVENLABS_API_KEY (a key with the Text to Speech permission). Without
// it clips are made silent, exactly as before.

export const DEFAULT_VOICE_ID = 'nLLW6LkVhmOg5RTpbnYS'; // "Laura": calm, warm, British (John, Dec 2026)
const API = 'https://api.elevenlabs.io/v1';

export class VoiceError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

export function voiceConfigured(env = process.env) {
  return Boolean(env.ELEVENLABS_API_KEY);
}

/**
 * When each segment starts and ends, from ElevenLabs' character timings. Pure.
 * The segments were sent joined by single spaces, so segment i covers a known
 * run of characters. Throws if the timings don't cover the text.
 */
export function segmentTimes(segments, alignment) {
  const starts = alignment?.character_start_times_seconds;
  const ends = alignment?.character_end_times_seconds;
  const total = segments.join(' ').length;
  if (!Array.isArray(starts) || !Array.isArray(ends) || starts.length < total || ends.length < total) {
    throw new VoiceError('The voice came back without timings for every word');
  }
  const times = [];
  let at = 0;
  for (const segment of segments) {
    times.push({ start: starts[at], end: ends[at + segment.length - 1] });
    at += segment.length + 1;
  }
  return times;
}

/**
 * Speak the segments as one take. Returns { audio (MP3 Buffer), times: [{ start, end }], durationSec }.
 */
export async function speak(segments, { fetchImpl = fetch, env = process.env } = {}) {
  if (!voiceConfigured(env)) throw new VoiceError('Voiceover is not set up (ELEVENLABS_API_KEY)', 503);
  const voice = env.ELEVENLABS_VOICE_ID || DEFAULT_VOICE_ID;
  let res;
  try {
    res = await fetchImpl(`${API}/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=mp3_44100_128`, {
      method: 'POST',
      headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: segments.join(' '), model_id: env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2' }),
      signal: AbortSignal.timeout(60000),
    });
  } catch (error) {
    throw new VoiceError(`ElevenLabs could not be reached: ${error.message}`);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = data?.detail?.message || data?.detail?.status || (typeof data?.detail === 'string' ? data.detail : '') || `status ${res.status}`;
    throw new VoiceError(`ElevenLabs would not make the voiceover: ${why}`);
  }
  if (!data.audio_base64) throw new VoiceError('ElevenLabs sent no audio');
  const times = segmentTimes(segments, data.alignment);
  return { audio: Buffer.from(data.audio_base64, 'base64'), times, durationSec: times.at(-1).end };
}
