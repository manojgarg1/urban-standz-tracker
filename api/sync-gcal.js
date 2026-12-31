import {
  getGoogleCalendarConfig,
  isAuthorizedSyncRequest,
  syncCaseToGoogleCalendar,
  deleteCaseFromGoogleCalendar,
  syncAllCasesToGoogleCalendar
} from '../server/googleCalendar.js';

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(204).end();
  }

  if (req.method === 'GET') {
    const config = getGoogleCalendarConfig();
    return res.status(200).json({
      configured: config.configured,
      missing: config.missing
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!isAuthorizedSyncRequest(req)) {
    return res.status(401).json({ error: 'Unauthorized: invalid or missing admin token' });
  }

  const config = getGoogleCalendarConfig();
  if (!config.configured) {
    return res.status(200).json({
      ok: true,
      skipped: true,
      configured: false,
      missing: config.missing,
      message: 'Google Calendar credentials are not configured on the server.'
    });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { action, caseItem, caseId, cases } = body;

    if (action === 'upsert') {
      if (!caseItem || !caseItem.id) {
        return res.status(400).json({ error: 'caseItem with id is required for upsert' });
      }
      const result = await syncCaseToGoogleCalendar(caseItem);
      return res.status(200).json({ ok: true, configured: true, ...result });
    }

    if (action === 'delete') {
      if (!caseId) {
        return res.status(400).json({ error: 'caseId is required for delete' });
      }
      const result = await deleteCaseFromGoogleCalendar(caseId);
      return res.status(200).json({ ok: true, configured: true, ...result });
    }

    if (action === 'bulk') {
      if (!Array.isArray(cases)) {
        return res.status(400).json({ error: 'cases array is required for bulk sync' });
      }
      const result = await syncAllCasesToGoogleCalendar(cases);
      return res.status(200).json({ ok: true, configured: true, ...result });
    }

    return res.status(400).json({ error: 'Invalid action. Expected upsert, delete, or bulk.' });
  } catch (err) {
    console.error('Google Calendar sync failed:', err);
    return res.status(500).json({
      error: err?.message || 'Google Calendar sync failed'
    });
  }
}
