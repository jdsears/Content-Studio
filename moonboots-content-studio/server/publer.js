// ============ PUBLER API CLIENT ============
// Every call to Publer goes through here, so errors read the same everywhere.
// Docs: https://publer.com/docs (auth header "Bearer-API <key>", plus "Publer-Workspace-Id").

// PUBLER_API_URL and PUBLER_POLL_MS exist for the tests' fake Publer
const PUBLER_API = process.env.PUBLER_API_URL || 'https://app.publer.com/api/v1';
const TIMEOUT_MS = 20000;
const POLL_MS = Number(process.env.PUBLER_POLL_MS) || 2000;

export class PublerError extends Error {
  constructor(message, { status = 502, code = 'publer_error', hint } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.hint = hint;
  }
}

export const NEW_KEY_HINT = "Create a new API key in Publer's settings, then paste it into Content Studio Settings for this workspace.";

// Turn a Publer failure into a plain-English reason
function explain(status, data, isHtml) {
  const detail = data?.message || data?.error || (Array.isArray(data?.errors) ? data.errors.join(', ') : null);

  if (isHtml) {
    return new PublerError(
      'Publer sent back a web page instead of data. Usually the plan does not include API access (Business or Enterprise needed), or the key is wrong.',
      { status: 401, code: 'no_api_access', hint: NEW_KEY_HINT },
    );
  }
  if (status === 401) {
    return new PublerError(
      'Publer rejected this API key. It may have expired or been revoked.',
      { status: 401, code: 'key_invalid', hint: NEW_KEY_HINT },
    );
  }
  if (status === 403) {
    return new PublerError(
      `This Publer account cannot use the API${detail ? ` (${detail})` : ''}. API access needs a Business or Enterprise plan.`,
      { status: 403, code: 'no_api_access' },
    );
  }
  if (status === 429) {
    return new PublerError('Publer is limiting requests right now. Try again in a minute.', { status: 429, code: 'rate_limited' });
  }
  if (status >= 500) {
    return new PublerError(`Publer had a problem (status ${status}). Try again shortly.`, { status: 502, code: 'publer_down' });
  }
  return new PublerError(detail || `Publer error (status ${status})`, { status: 400, code: 'publer_error' });
}

async function request(apiKey, path, { method = 'GET', workspaceId, body, query, multipart, timeoutMs = TIMEOUT_MS } = {}) {
  const url = new URL(PUBLER_API + path);
  for (const [key, value] of Object.entries(query || {})) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) value.forEach(v => url.searchParams.append(`${key}[]`, v));
    else url.searchParams.set(key, value);
  }

  const headers = { 'Authorization': `Bearer-API ${apiKey}` };
  if (workspaceId) headers['Publer-Workspace-Id'] = workspaceId;
  if (multipart) headers['Content-Type'] = multipart.contentType;
  else if (body) headers['Content-Type'] = 'application/json';

  let response;
  try {
    response = await fetch(url, {
      method,
      headers,
      body: multipart ? multipart.body : body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    // A timeout means Publer may have received the request; a connection failure means it did not
    if (error.name === 'TimeoutError' || error.name === 'AbortError') {
      throw new PublerError("Publer didn't answer in time.", { status: 504, code: 'timeout' });
    }
    throw new PublerError(`Could not reach Publer: ${error.message}`, { status: 502, code: 'network' });
  }

  const text = await response.text();
  const isHtml = text.trim().startsWith('<');
  let data = null;
  if (!isHtml && text.trim()) {
    try {
      data = JSON.parse(text);
    } catch {
      throw new PublerError('Publer sent a reply that could not be read.', { status: 502, code: 'bad_response' });
    }
  }

  if (isHtml || !response.ok) throw explain(response.status, data, isHtml);
  return data;
}

// ============ ACCOUNTS ============

const NETWORK_TO_PLATFORM = { linkedin: 'linkedin', facebook: 'facebook', instagram: 'instagram', twitter: 'x', x: 'x', tiktok: 'tiktok' };
const PLATFORM_TO_NETWORK = { linkedin: 'linkedin', facebook: 'facebook', instagram: 'instagram', x: 'twitter', tiktok: 'tiktok' };

// Publer account types, in words people recognise
const ACCOUNT_KINDS = {
  in_page: 'LinkedIn page',
  in_profile: 'LinkedIn profile',
  fb_page: 'Facebook Page',
  fb_group: 'Facebook group',
  ig_business: 'Instagram business',
  ig_creator: 'Instagram creator',
  ig_personal: 'Instagram personal',
  twitter: 'X',
  tiktok: 'TikTok',
};

function platformOfAccount(acc) {
  const raw = String(acc.provider || acc.social_network || acc.network || acc.platform || acc.type || '').toLowerCase();
  for (const [prefix, platform] of [['in_', 'linkedin'], ['fb_', 'facebook'], ['ig_', 'instagram']]) {
    if (raw.startsWith(prefix)) return platform;
  }
  if (NETWORK_TO_PLATFORM[raw]) return NETWORK_TO_PLATFORM[raw];
  for (const [network, platform] of Object.entries(NETWORK_TO_PLATFORM)) {
    if (raw.includes(network)) return platform;
  }
  return raw || 'unknown';
}

function normaliseAccount(acc) {
  const platform = platformOfAccount(acc);
  const type = acc.type || null;
  return {
    id: String(acc.id),
    name: acc.name || acc.username || acc.display_name || platform,
    platform,
    type,
    kind: ACCOUNT_KINDS[type] || ACCOUNT_KINDS[acc.provider] || platform,
  };
}

export async function getPublerWorkspaceId(apiKey) {
  const workspaces = await request(apiKey, '/workspaces');
  if (!Array.isArray(workspaces) || !workspaces.length) {
    throw new PublerError('This Publer key has no workspaces.', { status: 400, code: 'no_workspace' });
  }
  return workspaces[0].id;
}

// Check a key and list the accounts it can post to
export async function listAccounts(apiKey) {
  const publerWorkspaceId = await getPublerWorkspaceId(apiKey);
  const accounts = await request(apiKey, '/accounts', { workspaceId: publerWorkspaceId });
  return {
    publerWorkspaceId,
    accounts: (Array.isArray(accounts) ? accounts : []).map(normaliseAccount),
  };
}

// Brand accounts (pages, business accounts) come before personal ones
const BRAND_TYPES = new Set(['in_page', 'fb_page', 'ig_business', 'ig_creator']);
const PERSONAL_TYPES = new Set(['in_profile', 'ig_personal']);

const plainName = name => String(name || '').toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Pure: the account to post to when none is chosen in Settings. It must carry
 * the brand's own name, and never be someone's personal LinkedIn profile or
 * Instagram. One Publer login can hold several brands: on 23 December 2026 a
 * Touchline post went out on the MoonBoots LinkedIn page, connected an hour
 * earlier and listed first. No match means no post, never the next page along.
 */
export function defaultAccount(accounts, platform, brand) {
  const wanted = plainName(brand);
  if (!wanted) return null;
  const ours = accounts.filter(a => a.platform === platform && !PERSONAL_TYPES.has(a.type));
  const exact = ours.filter(a => plainName(a.name) === wanted);
  const matches = exact.length ? exact : ours.filter(a => plainName(a.name).startsWith(wanted));
  return matches.find(a => BRAND_TYPES.has(a.type)) || matches[0] || null;
}

// The account chosen in Settings for this platform, or the one carrying the brand's name
export async function resolveAccountId(apiKey, publerWorkspaceId, platform, chosenAccountId, brand) {
  if (chosenAccountId) return String(chosenAccountId);
  const raw = await request(apiKey, '/accounts', { workspaceId: publerWorkspaceId });
  const accounts = (Array.isArray(raw) ? raw : []).map(normaliseAccount);
  const match = defaultAccount(accounts, platform, brand);
  if (!match) {
    const others = accounts.filter(a => a.platform === platform).map(a => a.name);
    throw new PublerError(
      others.length
        ? `No ${platform} account in Publer is named ${brand || 'after this brand'} (found: ${others.join(', ')}), so nothing was posted. Choose the right one in Content Studio Settings, or connect the brand's page in Publer.`
        : `No ${platform} account is connected in Publer. Connect it in Publer, then choose it in Content Studio Settings.`,
      { status: 400, code: 'no_account' },
    );
  }
  return match.id;
}

// ============ MEDIA ============

// Upload a file to Publer's media library (a direct upload, answered straight
// away) and return its media id
async function uploadFile(apiKey, publerWorkspaceId, { buffer, mimeType, filename, timeoutMs }) {
  const boundary = '----ContentStudio' + Math.random().toString(36).slice(2);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`),
    buffer,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const data = await request(apiKey, '/media', {
    method: 'POST',
    workspaceId: publerWorkspaceId,
    multipart: { contentType: `multipart/form-data; boundary=${boundary}`, body },
    timeoutMs,
  });
  return data?.id || null;
}

const IMAGE_TYPES = /^image\/(png|jpe?g|webp|gif)$/i;

// An image at a web address, fetched here. Publer's own "from URL" upload is a
// background job that needs polling, and the old call to it sent the wrong
// body, so posts with an image link went out without the image (Nov 2026).
async function fetchImage(url) {
  const parsed = new URL(url);
  if (parsed.protocol !== 'https:') throw new Error('image links must be https');
  const response = await fetch(parsed, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`the image link answered ${response.status}`);
  const mimeType = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!IMAGE_TYPES.test(mimeType)) throw new Error(`the image link is not a PNG, JPEG, WebP or GIF (${mimeType || 'no type'})`);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.length > 10 * 1024 * 1024) throw new Error('the image is over 10 MB');
  return { buffer, mimeType };
}

// Upload an image (data URL or https web address) and return Publer's media id, or null if it fails
export async function uploadMedia(apiKey, publerWorkspaceId, image) {
  if (!image) return null;
  try {
    let file;
    if (image.startsWith('data:')) {
      const mimeType = image.split(';')[0].split(':')[1] || 'image/png';
      file = { buffer: Buffer.from(image.split(',')[1], 'base64'), mimeType };
    } else {
      file = await fetchImage(image);
    }
    const extension = (file.mimeType.split('/')[1] || 'png').replace('jpeg', 'jpg');
    return await uploadFile(apiKey, publerWorkspaceId, { ...file, filename: `image_${Date.now()}.${extension}` });
  } catch (error) {
    console.error('Publer media upload failed, posting without image:', error.message);
    return null;
  }
}

// Upload an MP4 and return Publer's media id. Unlike images this throws: a
// video post must never go out as text alone. The error is one the scheduler
// retries, as Publer has no post yet.
export async function uploadVideo(apiKey, publerWorkspaceId, buffer) {
  try {
    const id = await uploadFile(apiKey, publerWorkspaceId, {
      buffer, mimeType: 'video/mp4', filename: `video_${Date.now()}.mp4`, timeoutMs: 120000,
    });
    if (!id) throw new Error('Publer gave no media id');
    return id;
  } catch (error) {
    throw new PublerError(`The video could not be uploaded to Publer: ${error.message}`, { status: 502, code: 'media_upload' });
  }
}

// ============ POSTS ============

// Schedule one post on one account. Publer needs a time in the future.
export async function schedulePost(apiKey, publerWorkspaceId, { accountId, platform, text, mediaId, mediaType = 'photo', scheduledAt, tall = false, aiGenerated = false, mediaIds = null, title = null }) {
  const network = PLATFORM_TO_NETWORK[platform] || platform;
  const earliest = Date.now() + 60 * 1000;
  const when = new Date(Math.max(new Date(scheduledAt || 0).getTime() || 0, earliest)).toISOString();

  const kind = mediaType === 'video' ? 'video' : 'photo';
  // A carousel is a photo post with several pictures (Publer's "carousel" type is something else)
  const several = Array.isArray(mediaIds) && mediaIds.length > 1 ? mediaIds : null;
  const networkContent = { type: mediaId || several ? kind : 'status', text };
  if (several) networkContent.media = several.map(id => ({ id, type: 'photo' }));
  else if (mediaId) networkContent.media = [{ id: mediaId, type: kind }];
  // An Instagram video is a reel (Publer needs it said), and it shows in the profile grid too.
  // Facebook gets a plain video post, which is known to work; it shows a tall video in its Reels tab either way.
  if (mediaId && kind === 'video' && network === 'instagram') networkContent.details = { type: 'reel', feed: true };
  // TikTok wants its own options spelt out: public, with comments, duets and stitches allowed
  if (network === 'tiktok') networkContent.details = { privacy: 'PUBLIC_TO_EVERYONE', comment: true, duet: true, stitch: true, promotional: false, paid: false };
  // A TikTok photo post needs a title, and plays music under the slides
  if (network === 'tiktok' && several) {
    networkContent.title = String(title || text).replace(/\s+/g, ' ').trim().slice(0, 90);
    networkContent.details = { privacy: 'PUBLIC_TO_EVERYONE', comment: true, auto_add_music: true, promotional: false, paid: false };
  }

  const data = await request(apiKey, '/posts/schedule', {
    method: 'POST',
    workspaceId: publerWorkspaceId,
    body: {
      bulk: {
        state: 'scheduled',
        // ai_generated makes the network show its own "AI content" label (it only works here, on the account entry).
        // Facebook included: the posts that never arrived there on 18 Dec were down to the Page needing
        // reconnecting in Publer, not this flag, and John had to switch the label on by hand.
        posts: [{ networks: { [network]: networkContent }, accounts: [{ id: accountId, scheduled_at: when, ...(aiGenerated ? { ai_generated: true } : {}) }] }],
      },
    },
  });
  return { jobId: data?.job_id || null, scheduledAt: when, data };
}

// ============ ANALYTICS ============

// Per-post numbers for one account: [{ id, text, post_link, account_id, analytics: { reach, likes, ... } }].
// `from` and `to` are dates (YYYY-MM-DD); pages start at 0. Needs the key's Analytics permission.
export async function getPostInsights(apiKey, publerWorkspaceId, accountId, { from, to, page = 0 }) {
  const data = await request(apiKey, `/analytics/${encodeURIComponent(accountId)}/post_insights`, {
    workspaceId: publerWorkspaceId,
    query: { from, to, page },
  });
  if (Array.isArray(data)) return data;
  return Array.isArray(data?.posts) ? data.posts : [];
}

function failureMessage(payload) {
  const failures = payload?.failures;
  const list = Array.isArray(failures) ? failures : failures && typeof failures === 'object' ? Object.values(failures).flat() : [];
  const errors = Array.isArray(payload?.errors) ? payload.errors : [];
  const first = [...list, ...errors].find(Boolean);
  if (!first) return null;
  return typeof first === 'string' ? first : first.message || first.error || JSON.stringify(first);
}

// Wait for a Publer job to finish. Account problems show up as "failures" even when the job completes.
export async function waitForJob(apiKey, publerWorkspaceId, jobId, { attempts = 15, intervalMs = POLL_MS } = {}) {
  if (!jobId) return { done: true, failed: false };
  for (let i = 0; i < attempts; i++) {
    await new Promise(resolve => setTimeout(resolve, intervalMs));
    let result;
    try {
      result = await request(apiKey, `/job_status/${jobId}`, { workspaceId: publerWorkspaceId });
    } catch (error) {
      if (['network', 'timeout', 'publer_down', 'rate_limited', 'bad_response'].includes(error.code)) continue;
      throw error;
    }
    const status = String(result?.status || '').toLowerCase();
    const failure = failureMessage(result?.payload);
    if (status === 'failed' || status === 'error' || failure) {
      return { done: true, failed: true, error: failure || result?.message || 'Publer could not schedule this post', result };
    }
    if (['complete', 'completed', 'done'].includes(status) || result?.done === true || result?.complete === true) {
      return { done: true, failed: false, result };
    }
  }
  return { done: false, failed: false };
}

// List posts in a time window, e.g. to find one we scheduled or check it went live
export async function listPosts(apiKey, publerWorkspaceId, { state, accountId, from, to, page = 0 }) {
  const data = await request(apiKey, '/posts', {
    workspaceId: publerWorkspaceId,
    query: { state, account_ids: accountId ? [accountId] : undefined, from, to, page },
  });
  if (Array.isArray(data)) return data;
  return data?.posts || data?.data || [];
}

export async function deletePosts(apiKey, publerWorkspaceId, postIds) {
  return request(apiKey, '/posts', {
    method: 'DELETE',
    workspaceId: publerWorkspaceId,
    query: { post_ids: postIds },
  });
}

// Text compared without links (Publer may shorten them) or spacing differences
const comparable = (text) => String(text || '').replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim().toLowerCase();

// The same post text, ignoring links and spacing
export const sameText = (a, b) => !!comparable(a) && comparable(a) === comparable(b);
const postTime = (p) => p.scheduled_at || p.published_at || p.date || null;
const TIME_TOLERANCE_MS = 2 * 60 * 60 * 1000;

// Publer's job status gives no post id, so find our post among Publer's posts.
// With a known Publer id, only that id counts. Otherwise the account and the whole text
// must match, the time must be close, and ids already used by other posts are skipped.
export function findMatchingPost(posts, { publerPostId, text, accountId, around, excludeIds } = {}) {
  if (publerPostId) return posts.find(p => String(p.id) === String(publerPostId)) || null;

  const wanted = comparable(text);
  if (!wanted) return null;
  return posts.find(p => {
    if (excludeIds?.has(String(p.id))) return false;
    if (accountId && p.account_id && String(p.account_id) !== String(accountId)) return false;
    if (comparable(p.text) !== wanted) return false;
    const when = postTime(p);
    if (around && when && Math.abs(new Date(when).getTime() - new Date(around).getTime()) > TIME_TOLERANCE_MS) return false;
    return true;
  }) || null;
}

// ============ FOLLOWERS ============

/**
 * The newest follower count in whatever shape Publer sends a chart: a number,
 * an object with a latest/last value, or a series of points. Pure. Null if none.
 */
export function readFollowerCount(chart) {
  if (chart === null || chart === undefined) return null;
  if (typeof chart === 'number') return Number.isFinite(chart) ? chart : null;
  if (Array.isArray(chart)) {
    for (let i = chart.length - 1; i >= 0; i--) {
      const n = readFollowerCount(chart[i]);
      if (n !== null) return n;
    }
    return null;
  }
  if (typeof chart === 'object') {
    for (const key of ['latest', 'last_value', 'value', 'total', 'count']) {
      const n = Number(chart[key]);
      if (chart[key] !== null && chart[key] !== undefined && chart[key] !== '' && Number.isFinite(n)) return n;
    }
    for (const key of ['summary', 'series', 'data', 'values', 'points', 'followers']) {
      const n = readFollowerCount(chart[key]);
      if (n !== null) return n;
    }
  }
  return null;
}

// Followers of one account now and at the end of the period before. Needs the key's Analytics permission.
export async function getFollowers(apiKey, publerWorkspaceId, accountId, { from, to }) {
  const data = await request(apiKey, `/analytics/${encodeURIComponent(accountId)}/chart_data`, {
    workspaceId: publerWorkspaceId,
    query: { chart_ids: ['followers'], from, to },
  });
  return { now: readFollowerCount(data?.current?.followers ?? data?.current), before: readFollowerCount(data?.previous?.followers ?? data?.previous) };
}
