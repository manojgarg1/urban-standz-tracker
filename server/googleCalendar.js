import crypto from 'crypto';

const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';
const BASE32HEX = '0123456789abcdefghijklmnopqrstuv';

let cachedToken = null;
let cachedTokenExpiresAt = 0;

/**
 * Check if Google Calendar service account credentials and target calendar ID exist.
 */
export function getGoogleCalendarConfig() {
  const rawJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
  const calendarId = (process.env.GOOGLE_CALENDAR_ID || '').trim();

  if (!rawJson.trim() || !calendarId) {
    return { configured: false, calendarId: '', credentials: null };
  }

  let credentials = null;
  try {
    credentials = JSON.parse(rawJson);
  } catch {
    try {
      const decoded = Buffer.from(rawJson.trim(), 'base64').toString('utf8');
      credentials = JSON.parse(decoded);
    } catch {
      return { configured: false, calendarId, credentials: null, parseError: true };
    }
  }

  if (!credentials?.client_email || !credentials?.private_key) {
    return { configured: false, calendarId, credentials: null, parseError: true };
  }

  return { configured: true, calendarId, credentials };
}

/**
 * Verify admin authorization token for sync requests.
 */
export function isAuthorizedSyncRequest(req) {
  const authHeader = req.headers?.authorization || '';
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const expected = (
    process.env.CALENDAR_SYNC_SECRET ||
    process.env.ADMIN_PASSWORD ||
    'Manoj070371@@'
  ).trim();
  return Boolean(token) && token === expected;
}

function base64UrlEncode(input) {
  return Buffer.from(input)
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

/**
 * Obtain a Google OAuth2 access token using a Service Account JWT assertion.
 */
async function getGoogleAccessToken(credentials) {
  const nowSec = Math.floor(Date.now() / 1000);
  if (cachedToken && cachedTokenExpiresAt - 60 > nowSec) {
    return cachedToken;
  }

  const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const claimSet = base64UrlEncode(
    JSON.stringify({
      iss: credentials.client_email,
      scope: CALENDAR_SCOPE,
      aud: TOKEN_URL,
      exp: nowSec + 3600,
      iat: nowSec
    })
  );

  const signingInput = `${header}.${claimSet}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(signingInput);
  signer.end();
  const privateKey = credentials.private_key.replace(/\\n/g, '\n');
  const signature = base64UrlEncode(signer.sign(privateKey));
  const jwt = `${signingInput}.${signature}`;

  const tokenRes = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt
    })
  });

  const tokenJson = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !tokenJson.access_token) {
    throw new Error(tokenJson.error_description || tokenJson.error || 'Failed to authenticate with Google Calendar API');
  }

  cachedToken = tokenJson.access_token;
  cachedTokenExpiresAt = nowSec + (tokenJson.expires_in || 3600);
  return cachedToken;
}

/**
 * Encode any case ID into a deterministic base32hex string ([0-9a-v], 5..1024 chars)
 * so Google Calendar patches existing events in place without creating duplicates.
 */
export function buildGoogleEventId(caseId) {
  const raw = `us-${String(caseId || '').trim()}`;
  const bytes = Buffer.from(raw, 'utf8');
  let bits = 0;
  let value = 0;
  let output = '';

  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32HEX[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) {
    output += BASE32HEX[(value << (5 - bits)) & 31];
  }
  return output.slice(0, 100);
}

function getNextIsoDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + 1));
  return dt.toISOString().split('T')[0];
}

function isValidIsoDate(dateStr) {
  return typeof dateStr === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim());
}

/**
 * Build the Google Calendar event payload with full case details and hearing history.
 */
export function buildGoogleEventBody(caseItem) {
  const dateStr = (caseItem.nextHearing || '').trim();
  const plaintiffs = [caseItem.plaintiff1, caseItem.plaintiff2, caseItem.plaintiff3]
    .filter(Boolean)
    .join(', ');
  const defendants = [caseItem.defendant1, caseItem.defendant2, caseItem.defendant3, caseItem.defendant4]
    .filter(Boolean)
    .join(', ');

  const stageLabel = caseItem.stage ? ` (${caseItem.stage})` : '';
  const summary = `[${caseItem.registrationNumber}] ${plaintiffs || 'Petitioner'} vs ${defendants || 'Urban Standz'}${stageLabel}`;

  const location = [
    caseItem.court,
    caseItem.cch ? `Hall/CCH: ${caseItem.cch}` : ''
  ].filter(Boolean).join(' — ');

  const ecourtsUrl = caseItem.cnr
    ? `https://services.ecourts.gov.in/ecourtindia_v6/?p=home/index&app_token=eCourts&cno=${encodeURIComponent(caseItem.cnr)}`
    : '';

  const lines = [
    `CASE DETAILS — URBAN STANDZ LEGAL TRACKER`,
    `==========================================`,
    `Case Number: ${caseItem.registrationNumber || '—'}`,
    `CNR Number: ${caseItem.cnr || '—'}`,
    ecourtsUrl ? `eCourts Link: ${ecourtsUrl}` : '',
    `Court: ${caseItem.court || '—'}`,
    `Hall / CCH: ${caseItem.cch || '—'}`,
    `Presiding Judge: ${caseItem.judge || '—'}`,
    `Lawyer / Advocate: ${caseItem.advocate || 'Not recorded'}`,
    `Status: ${caseItem.status || 'Pending'}`,
    `Stage: ${caseItem.stage || '—'}`,
    `Filing Date: ${caseItem.filingDate || '—'}`,
    `Next Hearing Date: ${dateStr}`,
    `Category: ${caseItem.category || '—'}`,
    caseItem.linkedCase ? `Linked Cross-Suit: ${caseItem.linkedCase}` : '',
    ``,
    `PARTIES`,
    `------------------------------------------`,
    `Plaintiff(s): ${plaintiffs || '—'}`,
    `Defendant(s): ${defendants || '—'}`,
    ``,
    `CASE HISTORY / LAST BUSINESS`,
    `------------------------------------------`,
    caseItem.lastBusiness?.trim() || 'No proceedings recorded yet.'
  ].filter(line => line !== '');

  return {
    summary,
    location,
    description: lines.join('\n'),
    status: 'confirmed',
    start: { date: dateStr },
    end: { date: getNextIsoDate(dateStr) },
    reminders: {
      useDefault: false,
      overrides: [
        { method: 'popup', minutes: 1440 }, // 1 day before
        { method: 'popup', minutes: 120 }   // 2 hours before
      ]
    }
  };
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function calendarFetchWithRetry(url, options, maxRetries = 3) {
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    const res = await fetch(url, options);
    const data = await res.json().catch(() => ({}));
    if (res.ok || res.status === 404 || res.status === 410) {
      return { res, data };
    }

    const msg = String(data?.error?.message || '').toLowerCase();
    const reasons = Array.isArray(data?.error?.errors)
      ? data.error.errors.map(e => String(e.reason || '').toLowerCase())
      : [];
    const isRateLimit =
      res.status === 429 ||
      (res.status === 403 && (msg.includes('rate limit') || reasons.some(r => r.includes('ratelimit'))));
    const isTransient = isRateLimit || res.status >= 500;

    if (!isTransient || attempt === maxRetries) {
      return { res, data };
    }

    const delayMs = 600 * Math.pow(2, attempt) + Math.floor(Math.random() * 250);
    await sleep(delayMs);
  }
}

async function deleteCalendarEvent(calendarId, token, eventId) {
  const url = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  const { res, data } = await calendarFetchWithRetry(url, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${token}` }
  });
  if (res.status === 404 || res.status === 410 || res.ok) {
    return { action: 'deleted', eventId };
  }
  throw new Error(data?.error?.message || `Google Calendar DELETE failed (${res.status})`);
}

async function fetchExistingEventsMap(calendarId, token) {
  const map = new Map();
  let pageToken = '';

  try {
    do {
      const params = new URLSearchParams({
        maxResults: '2500',
        showDeleted: 'false',
        fields: 'nextPageToken,items(id,summary,location,description,status,start)'
      });
      if (pageToken) params.set('pageToken', pageToken);

      const url = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events?${params.toString()}`;
      const { res, data } = await calendarFetchWithRetry(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` }
      });
      if (!res.ok) return null;

      for (const item of data.items || []) {
        if (item.id) map.set(item.id, item);
      }
      pageToken = data.nextPageToken || '';
    } while (pageToken);

    return map;
  } catch {
    return null;
  }
}

function isSameCalendarEvent(existing, eventBody) {
  return (
    existing &&
    existing.status === 'confirmed' &&
    (existing.start?.date || '') === eventBody.start.date &&
    (existing.summary || '') === eventBody.summary &&
    (existing.location || '') === eventBody.location &&
    (existing.description || '') === eventBody.description
  );
}

async function patchCalendarEvent(eventUrl, token, eventBody, eventId) {
  const { res: patchRes, data: patchData } = await calendarFetchWithRetry(eventUrl, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(eventBody)
  });

  if (patchRes.ok) {
    return { ok: true, result: { action: 'updated', eventId, htmlLink: patchData.htmlLink || '' } };
  }
  return { ok: false, status: patchRes.status, data: patchData };
}

async function upsertCalendarEvent(calendarId, token, caseItem, existingMap = null) {
  const eventId = buildGoogleEventId(caseItem.id);
  const statusLower = (caseItem.status || '').toLowerCase();

  if (statusLower === 'disposed' || !isValidIsoDate(caseItem.nextHearing)) {
    if (existingMap && !existingMap.has(eventId)) {
      return { action: 'skipped', eventId };
    }
    return await deleteCalendarEvent(calendarId, token, eventId);
  }

  const eventBody = buildGoogleEventBody(caseItem);
  const eventUrl = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`;
  const insertUrl = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(calendarId)}/events`;

  if (existingMap) {
    const existing = existingMap.get(eventId);
    if (existing) {
      if (isSameCalendarEvent(existing, eventBody)) {
        return { action: 'unchanged', eventId };
      }
      const patched = await patchCalendarEvent(eventUrl, token, eventBody, eventId);
      if (patched.ok) return patched.result;
      throw new Error(patched.data?.error?.message || `Google Calendar PATCH failed (${patched.status})`);
    }

    // Not in active events list -> try INSERT directly (saves a 404 PATCH call)
    const { res: postRes, data: postData } = await calendarFetchWithRetry(insertUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ id: eventId, ...eventBody })
    });

    if (postRes.ok) {
      return { action: 'created', eventId, htmlLink: postData.htmlLink || '' };
    }

    // 409 means a previously deleted/cancelled event holds this deterministic ID -> PATCH revives it
    if (postRes.status === 409) {
      const patched = await patchCalendarEvent(eventUrl, token, eventBody, eventId);
      if (patched.ok) return patched.result;
      throw new Error(patched.data?.error?.message || `Google Calendar PATCH failed (${patched.status})`);
    }

    throw new Error(postData?.error?.message || `Google Calendar INSERT failed (${postRes.status})`);
  }

  // Single-item path (no existingMap): Try PATCH first (updates existing or revives cancelled event)
  const patched = await patchCalendarEvent(eventUrl, token, eventBody, eventId);
  if (patched.ok) return patched.result;
  if (patched.status !== 404) {
    throw new Error(patched.data?.error?.message || `Google Calendar PATCH failed (${patched.status})`);
  }

  // Not found -> INSERT with deterministic ID
  const { res: postRes, data: postData } = await calendarFetchWithRetry(insertUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ id: eventId, ...eventBody })
  });

  if (postRes.ok) {
    return { action: 'created', eventId, htmlLink: postData.htmlLink || '' };
  }

  throw new Error(postData?.error?.message || `Google Calendar INSERT failed (${postRes.status})`);
}

/**
 * Sync one case (create/update/delete) to Google Calendar.
 */
export async function syncCaseToGoogleCalendar(caseItem) {
  const cfg = getGoogleCalendarConfig();
  if (!cfg.configured) {
    return { skipped: true, reason: 'Google Calendar credentials are not configured on server.' };
  }

  const token = await getGoogleAccessToken(cfg.credentials);
  return await upsertCalendarEvent(cfg.calendarId, token, caseItem);
}

/**
 * Remove a deleted case's event from Google Calendar.
 */
export async function deleteCaseFromGoogleCalendar(caseId) {
  const cfg = getGoogleCalendarConfig();
  if (!cfg.configured) {
    return { skipped: true, reason: 'Google Calendar credentials are not configured on server.' };
  }

  const token = await getGoogleAccessToken(cfg.credentials);
  const eventId = buildGoogleEventId(caseId);
  return await deleteCalendarEvent(cfg.calendarId, token, eventId);
}

/**
 * Bulk sync all provided cases in throttled batches to stay within Google API rate limits.
 */
export async function syncAllCasesToGoogleCalendar(cases) {
  const cfg = getGoogleCalendarConfig();
  if (!cfg.configured) {
    return { skipped: true, reason: 'Google Calendar credentials are not configured on server.' };
  }

  const token = await getGoogleAccessToken(cfg.credentials);
  const existingMap = await fetchExistingEventsMap(cfg.calendarId, token);

  const results = {
    total: cases.length,
    created: 0,
    updated: 0,
    unchanged: 0,
    synced: 0,
    deleted: 0,
    failed: 0,
    errors: []
  };

  const BATCH_SIZE = 2;
  for (let i = 0; i < cases.length; i += BATCH_SIZE) {
    const batch = cases.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (c) => {
        try {
          const r = await upsertCalendarEvent(cfg.calendarId, token, c, existingMap);
          if (r.action === 'created') {
            results.created += 1;
            results.synced += 1;
          } else if (r.action === 'updated') {
            results.updated += 1;
            results.synced += 1;
          } else if (r.action === 'unchanged') {
            results.unchanged += 1;
            results.synced += 1;
          } else if (r.action === 'deleted') {
            results.deleted += 1;
          }
        } catch (err) {
          results.failed += 1;
          results.errors.push({
            id: c.id,
            registrationNumber: c.registrationNumber,
            error: err.message
          });
        }
      })
    );
    if (i + BATCH_SIZE < cases.length) {
      await sleep(250);
    }
  }

  return results;
}
