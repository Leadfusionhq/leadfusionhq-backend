// Buyer calendar connect (Dec 25 2026, spec: project doc website/buyer_calendar_connect_spec.md).
// Each campaign connects its OWN Google Calendar or Calendly account. Tokens are kept encrypted in the
// Lead Fusion database (table calendar_connections, one row per campaign_code) and never reach the website.
// The booking app / n8n get a short-lived access token from GET /api/n8n/calendar/token (n8n API key).
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const config = require('../../config/config');
const lfdb = require('../lfdb.service');
const { ErrorHandler } = require('../../utils/error-handler');

const API_URL = (process.env.PUBLIC_API_URL || 'https://api.leadfusionhq.com').replace(/\/+$/, '');
const SITE_URL = (process.env.WEBSITE_URL || 'https://www.leadfusionhq.com').replace(/\/+$/, '');
const ROUTE = config.server.route || 'api';
const enc = encodeURIComponent;

const PROVIDERS = {
  google: {
    label: 'Google Calendar',
    clientId: () => process.env.GOOGLE_CAL_CLIENT_ID,
    secret: () => process.env.GOOGLE_CAL_CLIENT_SECRET,
    authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: 'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.readonly',
  },
  calendly: {
    label: 'Calendly',
    clientId: () => process.env.CALENDLY_CLIENT_ID,
    secret: () => process.env.CALENDLY_CLIENT_SECRET,
    authUrl: 'https://auth.calendly.com/oauth/authorize',
    tokenUrl: 'https://auth.calendly.com/oauth/token',
  },
};

const redirectUri = (p) => `${API_URL}/${ROUTE}/calendar/oauth/${p}/callback`;

function provider(p) {
  const P = PROVIDERS[p];
  if (!P) throw new ErrorHandler(400, 'Unknown calendar type');
  if (!P.clientId() || !P.secret()) throw new ErrorHandler(503, `${P.label} connect is not set up on the server yet.`);
  return P;
}

// ── token encryption (AES-256-GCM, key in CALENDAR_TOKEN_KEY: 64 hex chars or base64 of 32 bytes) ──
function tokenKey() {
  const k = process.env.CALENDAR_TOKEN_KEY || '';
  const buf = /^[0-9a-f]{64}$/i.test(k) ? Buffer.from(k, 'hex') : Buffer.from(k, 'base64');
  if (buf.length !== 32) throw new ErrorHandler(503, 'Calendar connect is not set up on the server yet (CALENDAR_TOKEN_KEY).');
  return buf;
}
function seal(text) {
  if (!text) return null;
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', tokenKey(), iv);
  const out = Buffer.concat([c.update(String(text), 'utf8'), c.final()]);
  return ['v1', iv.toString('base64'), c.getAuthTag().toString('base64'), out.toString('base64')].join('.');
}
function open(blob) {
  if (!blob) return null;
  const [v, iv, tag, data] = String(blob).split('.');
  if (v !== 'v1') throw new Error('bad token format');
  const d = crypto.createDecipheriv('aes-256-gcm', tokenKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

// ── HTTP helpers ──
async function postForm(url, form) {
  const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' }, body: new URLSearchParams(form).toString() });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ErrorHandler(400, j.error_description || j.error || `Token request failed (${res.status})`);
  return j;
}
async function getJson(url, token) {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new ErrorHandler(400, j.message || j.error?.message || j.title || `Calendar request failed (${res.status})`);
  return j;
}

// ── public shape (no tokens) ──
function view(row) {
  if (!row) return { connected: false };
  return {
    connected: row.status === 'connected',
    status: row.status,
    provider: row.provider,
    provider_label: PROVIDERS[row.provider]?.label || row.provider,
    account_email: row.account_email,
    account_name: row.account_name,
    calendar_id: row.calendar_id,
    calendar_name: row.calendar_name,
    event_type_uri: row.event_type_uri,
    event_type_name: row.event_type_name,
    scheduling_url: row.scheduling_url,
    connected_by: row.connected_by,
    connected_at: row.connected_at,
    last_error: row.last_error,
  };
}

async function getRow(code, by) {
  const [row] = await lfdb.select(`calendar_connections?campaign_code=eq.${enc(code)}&select=*`, by);
  return row || null;
}

// ── 1. start: returns the provider's sign-in URL ──
function startUrl({ campaign, user, p }) {
  const P = provider(p);
  tokenKey(); // fail early if the server key is missing
  const state = jwt.sign({ t: 'calconnect', cid: String(campaign._id), code: campaign.campaign_id, uid: String(user._id), by: user.name || user.email || 'website', p }, config.server.jwtSecretKey, { expiresIn: '15m' });
  const q = { client_id: P.clientId(), redirect_uri: redirectUri(p), response_type: 'code', state };
  if (p === 'google') Object.assign(q, { scope: P.scope, access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' });
  return `${P.authUrl}?${new URLSearchParams(q).toString()}`;
}

// ── 2. callback: exchange the code, store tokens, list calendars/event types ──
async function finish({ p, code, state }) {
  let s;
  try { s = jwt.verify(state, config.server.jwtSecretKey); } catch (_) { throw new ErrorHandler(400, 'This sign-in link has expired. Please press Connect again.'); }
  if (s.t !== 'calconnect' || s.p !== p) throw new ErrorHandler(400, 'Sign-in did not match. Please press Connect again.');
  const P = provider(p);
  const tok = await postForm(P.tokenUrl, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(p), client_id: P.clientId(), client_secret: P.secret() });
  if (!tok.refresh_token) throw new ErrorHandler(400, `${P.label} did not give long-term access. Remove Lead Fusion from your ${P.label} connected apps and connect again.`);
  const row = {
    campaign_code: s.code, campaign_mongo_id: s.cid, provider: p, status: 'needs_choice',
    access_token_enc: seal(tok.access_token), refresh_token_enc: seal(tok.refresh_token),
    expires_at: new Date(Date.now() + (Number(tok.expires_in) || 3600) * 1000 - 60000).toISOString(),
    calendar_id: null, calendar_name: null, event_type_uri: null, event_type_name: null, scheduling_url: null,
    connected_by: s.by, connected_at: new Date().toISOString(), last_error: null,
  };
  if (p === 'google') {
    const me = await getJson('https://openidconnect.googleapis.com/v1/userinfo', tok.access_token).catch(() => ({}));
    row.account_email = me.email || null; row.account_name = me.name || me.email || null;
  } else {
    const me = await getJson('https://api.calendly.com/users/me', tok.access_token);
    row.account_email = me.resource?.email || null; row.account_name = me.resource?.name || null; row.account_uri = me.resource?.uri || tok.owner || null;
  }
  const old = await getRow(s.code, s.by);
  if (old) await lfdb.update(`calendar_connections?campaign_code=eq.${enc(s.code)}`, row, s.by);
  else await lfdb.insert('calendar_connections', [row], s.by);
  return { campaignId: s.cid, code: s.code };
}

// ── access token, refreshed when needed ──
async function accessToken(code, by = 'calendar') {
  const row = await getRow(code, by);
  if (!row) throw new ErrorHandler(404, 'No calendar connected for this campaign');
  if (row.expires_at && new Date(row.expires_at) > new Date()) return { row, token: open(row.access_token_enc) };
  const P = provider(row.provider);
  try {
    const tok = await postForm(P.tokenUrl, { grant_type: 'refresh_token', refresh_token: open(row.refresh_token_enc), client_id: P.clientId(), client_secret: P.secret() });
    const patch = { access_token_enc: seal(tok.access_token), expires_at: new Date(Date.now() + (Number(tok.expires_in) || 3600) * 1000 - 60000).toISOString(), last_error: null };
    if (tok.refresh_token) patch.refresh_token_enc = seal(tok.refresh_token); // Calendly rotates refresh tokens
    await lfdb.update(`calendar_connections?campaign_code=eq.${enc(code)}`, patch, by);
    return { row: { ...row, ...patch }, token: tok.access_token };
  } catch (e) {
    await lfdb.update(`calendar_connections?campaign_code=eq.${enc(code)}`, { status: 'error', last_error: `Access lost: ${e.message}`.slice(0, 300) }, by).catch(() => {});
    throw new ErrorHandler(409, `The ${P.label} connection for this campaign stopped working. The buyer needs to press Connect again.`);
  }
}

// ── 3. choices: calendars (Google) or event types (Calendly) ──
async function choices(code, by) {
  const { row, token } = await accessToken(code, by);
  if (row.provider === 'google') {
    const j = await getJson('https://www.googleapis.com/calendar/v3/users/me/calendarList?minAccessRole=writer&maxResults=250', token);
    return (j.items || []).map((c) => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, primary: !!c.primary }));
  }
  const user = row.account_uri || (await getJson('https://api.calendly.com/users/me', token)).resource?.uri;
  const j = await getJson(`https://api.calendly.com/event_types?user=${enc(user)}&active=true&count=100`, token);
  return (j.collection || []).map((e) => ({ id: e.uri, name: e.name, minutes: e.duration, scheduling_url: e.scheduling_url }));
}

// Mirror the choice into the campaign's Booking settings (Campaign Control) when that campaign exists there.
// Copy-on-write so a booking setting shared with another campaign is never changed for both.
async function mirrorToBooking(code, patch, by) {
  const [c] = await lfdb.select(`campaigns?campaign_code=eq.${enc(code)}&select=campaign_code,name,booking_setting_id`, by).catch(() => []);
  if (!c) return false;
  let id = c.booking_setting_id;
  if (id) {
    const shared = await lfdb.select(`campaigns?booking_setting_id=eq.${id}&campaign_code=neq.${enc(code)}&select=campaign_code`, by);
    if (shared.length) {
      const [base] = await lfdb.select(`booking_settings?id=eq.${id}&select=*`, by);
      const copy = { ...(base || {}) }; delete copy.id; delete copy.created_at; delete copy.updated_at;
      const [n] = await lfdb.insert('booking_settings', [{ ...copy, ...patch, name: `${c.name} booking (${code})` }], by);
      await lfdb.update(`campaigns?campaign_code=eq.${enc(code)}`, { booking_setting_id: n.id }, by);
      return true;
    }
    await lfdb.update(`booking_settings?id=eq.${id}`, patch, by);
    return true;
  }
  const [n] = await lfdb.insert('booking_settings', [{ ...patch, name: `${c.name} booking (${code})` }], by);
  await lfdb.update(`campaigns?campaign_code=eq.${enc(code)}`, { booking_setting_id: n.id }, by);
  return true;
}

async function choose(code, choiceId, by) {
  const list = await choices(code, by);
  const pick = list.find((x) => x.id === choiceId);
  if (!pick) throw new ErrorHandler(400, 'That calendar was not found on the connected account');
  const row = await getRow(code, by);
  const patch = row.provider === 'google'
    ? { calendar_id: pick.id, calendar_name: pick.name, event_type_uri: null, event_type_name: null, scheduling_url: null, status: 'connected', last_error: null }
    : { event_type_uri: pick.id, event_type_name: pick.name, scheduling_url: pick.scheduling_url || null, calendar_id: null, calendar_name: null, status: 'connected', last_error: null };
  const [saved] = await lfdb.update(`calendar_connections?campaign_code=eq.${enc(code)}`, patch, by);
  const mirrored = await mirrorToBooking(code, row.provider === 'google'
    ? { google_calendar: pick.id, calendly_url: null }
    : { calendly_url: pick.scheduling_url || pick.id, google_calendar: null }, by).catch(() => false);
  return { ...view(saved), mirrored_to_campaign_control: mirrored };
}

async function disconnect(code, by, opts = {}) {
  const row = await getRow(code, by);
  if (!row) return { connected: false };
  // Google cancels ALL of Lead Fusion's access to a Google account when any one of its tokens is revoked,
  // so revoking here would also break every other campaign connected with the same account (Dec 30 2026:
  // Illinois, PA/MA and two others broke this way). Only revoke when no other campaign uses this account.
  let others = [];
  if (row.account_email) {
    others = await lfdb.select(`calendar_connections?provider=eq.${enc(row.provider)}&account_email=eq.${enc(row.account_email)}&campaign_code=neq.${enc(code)}&select=campaign_code`, by).catch(() => [{ campaign_code: '?' }]);
  }
  const revoke = !opts.keepGrant && others.length === 0;
  console.log(`[CalendarConnect] Disconnect ${code} (${row.provider} ${row.account_email || '?'}) by ${by || '?'} at ${new Date().toISOString()}; ${revoke ? 'access revoked at provider' : `kept provider access (also used by ${others.map((o) => o.campaign_code).join(', ') || 'a deleted campaign'})`}`);
  if (revoke) try {
    const t = open(row.refresh_token_enc) || open(row.access_token_enc);
    if (row.provider === 'google') await fetch(`https://oauth2.googleapis.com/revoke?token=${enc(t)}`, { method: 'POST' });
    else if (PROVIDERS.calendly.clientId()) await fetch('https://auth.calendly.com/oauth/revoke', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: PROVIDERS.calendly.clientId(), client_secret: PROVIDERS.calendly.secret(), token: t }).toString() });
  } catch (_) { /* revoke is best effort */ }
  await lfdb.remove(`calendar_connections?campaign_code=eq.${enc(code)}`, by);
  await mirrorToBooking(code, row.provider === 'google' ? { google_calendar: null } : { calendly_url: null }, by).catch(() => false);
  return { connected: false };
}

async function status(code, by) { return view(await getRow(code, by)); }

// Campaign Control: copy a connected calendar into the campaign's booking if it isn't there yet.
// Covers campaigns that reached the texting database AFTER the buyer connected (the choose() mirror skipped them).
async function syncBooking(code, booking, by) {
  const row = await getRow(code, by);
  if (!row || row.status !== 'connected') return false;
  const want = row.provider === 'google' ? { google_calendar: row.calendar_id } : { calendly_url: row.scheduling_url || row.event_type_uri };
  const k = Object.keys(want)[0];
  if (!want[k] || (booking && booking[k] === want[k])) return false;
  return mirrorToBooking(code, want, by);
}

// Daily health check: forces a token refresh (a cached token can hide a revoked connection), then opens the
// chosen calendar / Calendly user. Restores status 'connected' when a broken connection works again.
async function checkConnection(code, by = 'calendar check') {
  const row = await getRow(code, by);
  if (!row) return { ok: false, error: 'No calendar connected' };
  const P = provider(row.provider);
  let token;
  try {
    const tok = await postForm(P.tokenUrl, { grant_type: 'refresh_token', refresh_token: open(row.refresh_token_enc), client_id: P.clientId(), client_secret: P.secret() });
    token = tok.access_token;
    const patch = { access_token_enc: seal(tok.access_token), expires_at: new Date(Date.now() + (Number(tok.expires_in) || 3600) * 1000 - 60000).toISOString() };
    if (tok.refresh_token) patch.refresh_token_enc = seal(tok.refresh_token);
    await lfdb.update(`calendar_connections?campaign_code=eq.${enc(code)}`, patch, by);
  } catch (e) {
    const msg = `Access lost: ${e.message}`.slice(0, 300);
    await lfdb.update(`calendar_connections?campaign_code=eq.${enc(code)}`, { status: 'error', last_error: msg }, by).catch(() => {});
    return { ok: false, error: msg, row };
  }
  const chosen = row.provider === 'google' ? row.calendar_id : row.event_type_uri;
  if (!chosen) return { ok: false, error: 'Signed in, but no calendar has been chosen yet', row };
  try {
    if (row.provider === 'google') await getJson(`https://www.googleapis.com/calendar/v3/users/me/calendarList/${enc(row.calendar_id)}`, token);
    else await getJson('https://api.calendly.com/users/me', token);
  } catch (e) {
    const msg = `Calendar not reachable: ${e.message}`.slice(0, 300);
    await lfdb.update(`calendar_connections?campaign_code=eq.${enc(code)}`, { status: 'error', last_error: msg }, by).catch(() => {});
    return { ok: false, error: msg, row };
  }
  const was = row.status;
  if (was !== 'connected' || row.last_error) await lfdb.update(`calendar_connections?campaign_code=eq.${enc(code)}`, { status: 'connected', last_error: null }, by).catch(() => {});
  return { ok: true, fixed: was !== 'connected', row };
}

// For the booking app / n8n: a usable access token + what to book into.
async function tokenFor(code, by = 'booking') {
  const { row, token } = await accessToken(code, by);
  if (row.status !== 'connected') throw new ErrorHandler(409, 'Calendar connected but no calendar chosen yet');
  return { provider: row.provider, access_token: token, expires_at: row.expires_at, calendar_id: row.calendar_id, event_type_uri: row.event_type_uri, scheduling_url: row.scheduling_url, account_email: row.account_email };
}

module.exports = { startUrl, finish, choices, choose, disconnect, status, syncBooking, tokenFor, checkConnection, getRow, SITE_URL, view, _seal: seal, _open: open };
