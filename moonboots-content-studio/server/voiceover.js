// ============ VOICEOVER FOR VIDEOS (ElevenLabs) ============
// A reel with a voice travels further than a silent one. When a clip comes
// with narration, the whole of it is spoken in one request, so it sounds like
// one person talking, and ElevenLabs says when each character is spoken. The
// video is then timed to the voice: each line appears as it is said.
//
// Needs ELEVENLABS_API_KEY (a key with the Text to Speech permission). Without
// it clips are made silent, exactly as before.

export const DEFAULT_VOICE_ID = 'nLLW6LkVhmOg5RTpbnYS'; // "Laura": calm, warm, British (John, Dec 2026)
// The two voices John chose (Dec 2026). A clip uses one of them throughout.
export const VOICES = {
  laura: DEFAULT_VOICE_ID,          // calm, warm, southern English
  aaron: 'hXrCG2sVUeLC0DfTSHwH',    // friendly, warm, Yorkshire
};

/**
 * Which voice speaks a script when none is asked for: decided by the words, so
 * the two take turns across clips and the same script always gets the same voice
 * (a clip rendered again must not change voice). Pure.
 */
export function pickVoice(text) {
  const names = Object.keys(VOICES);
  let sum = 0;
  for (const ch of String(text || '')) sum = (sum * 31 + ch.codePointAt(0)) % 1000003;
  return names[sum % names.length];
}
const API = 'https://api.elevenlabs.io/v1';
// Newest first. ELEVENLABS_MODEL_ID, if set, is used alone.
export const SPEECH_MODELS = ['eleven_v4', 'eleven_v3', 'eleven_multilingual_v2'];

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
/** Web code such as "</br>" sometimes strays into a script; it must never be read aloud. */
export const plainWords = text => String(text || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

export async function speak(spoken, { fetchImpl = fetch, env = process.env, voice: wanted = null } = {}) {
  const segments = (spoken || []).map(plainWords);
  if (!voiceConfigured(env)) throw new VoiceError('Voiceover is not set up (ELEVENLABS_API_KEY)', 503);
  // ELEVENLABS_VOICE_ID, if set, is the only voice; otherwise the one asked for, or one picked from the words
  const voiceName = env.ELEVENLABS_VOICE_ID ? 'custom' : (VOICES[wanted] ? wanted : pickVoice(segments.join(' ')));
  const voice = env.ELEVENLABS_VOICE_ID || VOICES[voiceName];
  // The voice John chose was auditioned on ElevenLabs' newest speech model, and an
  // older model gives the same voice a different accent (Dec 2026: Laura came out
  // sounding Australian). So the newest model is asked first, and an older one only
  // if ElevenLabs says this account or endpoint can't use it.
  const models = env.ELEVENLABS_MODEL_ID ? [env.ELEVENLABS_MODEL_ID] : SPEECH_MODELS;
  let data = {};
  let used = null;
  let lastError = null;
  for (const model of models) {
    let res;
    try {
      res = await fetchImpl(`${API}/text-to-speech/${encodeURIComponent(voice)}/with-timestamps?output_format=mp3_44100_128`, {
        method: 'POST',
        headers: { 'xi-api-key': env.ELEVENLABS_API_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: segments.join(' '), model_id: model }),
        signal: AbortSignal.timeout(60000),
      });
    } catch (error) {
      throw new VoiceError(`ElevenLabs could not be reached: ${error.message}`);
    }
    data = await res.json().catch(() => ({}));
    if (res.ok) { used = model; break; }
    const why = data?.detail?.message || data?.detail?.status || (typeof data?.detail === 'string' ? data.detail : '') || `status ${res.status}`;
    lastError = new VoiceError(`ElevenLabs would not make the voiceover (${model}): ${why}`);
    // A key or quota problem is the same for every model; only a refused model is worth another try
    if (![400, 404, 422].includes(res.status)) throw lastError;
  }
  if (!used) throw lastError;
  if (!data.audio_base64) throw new VoiceError('ElevenLabs sent no audio');
  const times = segmentTimes(segments, data.alignment);
  return { audio: Buffer.from(data.audio_base64, 'base64'), times, durationSec: times.at(-1).end, model: used, voice: voiceName };
}
