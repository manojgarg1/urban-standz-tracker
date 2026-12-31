import { CaseItem } from '../types';

const ADMIN_TOKEN_KEY = 'urban_standz_admin_token';
const ADMIN_PASS_KEY = 'urban_standz_admin_pass';
const CALENDAR_SECRET_KEY = 'urban_standz_calendar_sync_secret';

export interface GoogleCalendarStatus {
  configured: boolean;
  missing?: string[];
}

export interface GoogleCalendarSyncResult {
  ok: boolean;
  skipped?: boolean;
  configured?: boolean;
  action?: 'created' | 'updated' | 'deleted' | 'skipped' | string;
  eventId?: string;
  htmlLink?: string;
  reason?: string;
  message?: string;
  total?: number;
  synced?: number;
  deleted?: number;
  failed?: number;
  errors?: Array<{ id: string; registrationNumber?: string; error: string }>;
  error?: string;
}

export function getSyncAuthToken(): string {
  return (
    localStorage.getItem(CALENDAR_SECRET_KEY) ||
    localStorage.getItem(ADMIN_TOKEN_KEY) ||
    localStorage.getItem(ADMIN_PASS_KEY) ||
    'Manoj070371@@'
  );
}

export function setAdminSessionToken(token: string) {
  if (token) {
    localStorage.setItem(ADMIN_TOKEN_KEY, token);
  } else {
    localStorage.removeItem(ADMIN_TOKEN_KEY);
  }
}

export function getStoredCalendarSecret(): string {
  return localStorage.getItem(CALENDAR_SECRET_KEY) || '';
}

export function setStoredCalendarSecret(secret: string) {
  if (secret.trim()) {
    localStorage.setItem(CALENDAR_SECRET_KEY, secret.trim());
  } else {
    localStorage.removeItem(CALENDAR_SECRET_KEY);
  }
}

export async function checkGoogleCalendarStatus(): Promise<GoogleCalendarStatus> {
  try {
    const res = await fetch('/api/sync-gcal', { method: 'GET' });
    if (!res.ok) {
      return { configured: false };
    }
    return await res.json();
  } catch {
    return { configured: false };
  }
}

async function postSync(payload: Record<string, unknown>): Promise<GoogleCalendarSyncResult> {
  const token = getSyncAuthToken();
  const res = await fetch('/api/sync-gcal', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify(payload)
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Google Calendar sync failed (${res.status})`);
  }
  return data;
}

export async function syncCaseToGCal(caseItem: CaseItem): Promise<GoogleCalendarSyncResult> {
  return postSync({ action: 'upsert', caseItem });
}

export async function deleteCaseFromGCal(caseId: string): Promise<GoogleCalendarSyncResult> {
  return postSync({ action: 'delete', caseId });
}

export async function syncAllCasesToGCal(cases: CaseItem[]): Promise<GoogleCalendarSyncResult> {
  return postSync({ action: 'bulk', cases });
}
