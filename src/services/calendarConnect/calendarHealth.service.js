// Daily calendar health check (Dec 30 2026, Brett): every morning, test every campaign's connected calendar
// and email one summary so broken connections are fixed before the day's bookings.
// - Each connection: forced token refresh + open the chosen calendar (calendarConnect.checkConnection).
// - Connection whose campaign no longer exists on the website: removed without revoking at Google
//   (revoking would break every other campaign on the same Google account).
// - Summary email to CALENDAR_CHECK_EMAILS, else ADMIN_NOTIFICATION_EMAILS.
const lfdb = require('../lfdb.service');
const Campaign = require('../../models/campaign.model');
const cal = require('./calendarConnect.service');

const BY = 'calendar check';
const SITE = (process.env.WEBSITE_URL || 'https://www.leadfusionhq.com').replace(/\/+$/, '');
const esc = (v) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

async function runCheck({ email = true } = {}) {
  const rows = await lfdb.select('calendar_connections?select=campaign_code,campaign_mongo_id,provider,status,account_email,calendar_id,calendar_name,event_type_name,last_error&order=campaign_code.asc', BY);
  const codes = rows.map((r) => r.campaign_code);
  const camps = await Campaign.find({ campaign_id: { $in: codes } }).select('campaign_id name status').lean();
  const byCode = new Map(camps.map((c) => [c.campaign_id, c]));

  const ok = [], broken = [], removed = [];
  for (const r of rows) {
    const c = byCode.get(r.campaign_code);
    const label = r.provider === 'google' ? (r.calendar_name || r.calendar_id || 'no calendar chosen') : (r.event_type_name || 'no event type chosen');
    if (!c) {
      await cal.disconnect(r.campaign_code, BY, { keepGrant: true }).catch(() => {});
      removed.push({ code: r.campaign_code, account: r.account_email, label });
      continue;
    }
    const item = { code: r.campaign_code, name: c.name, campaignStatus: c.status, mongoId: String(c._id), provider: r.provider, account: r.account_email, label };
    try {
      const res = await cal.checkConnection(r.campaign_code, BY);
      if (res.ok) ok.push({ ...item, fixed: res.fixed });
      else broken.push({ ...item, error: res.error });
    } catch (e) {
      broken.push({ ...item, error: e.message });
    }
  }

  const result = { checked: rows.length - removed.length, ok, broken, removed };
  console.log(`[CalendarCheck] ${ok.length} working, ${broken.length} broken, ${removed.length} leftover removed`);
  if (email) await sendSummary(result).catch((e) => console.error('[CalendarCheck] Email failed:', e.message));
  return result;
}

function recipients() {
  return String(process.env.CALENDAR_CHECK_EMAILS || process.env.ADMIN_NOTIFICATION_EMAILS || '')
    .split(',').map((e) => e.trim()).filter(Boolean);
}

async function sendSummary({ checked, ok, broken, removed }) {
  const to = recipients();
  if (!to.length) { console.log('[CalendarCheck] No CALENDAR_CHECK_EMAILS / ADMIN_NOTIFICATION_EMAILS set; summary not emailed'); return; }
  const { Resend } = require('resend');
  const resend = new Resend(process.env.RESEND_API_KEY);
  const day = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York', weekday: 'short', month: 'short', day: 'numeric' });
  const subject = broken.length
    ? `Calendar check ${day}: ${broken.length} calendar${broken.length > 1 ? 's' : ''} need reconnecting`
    : `Calendar check ${day}: all ${checked} calendars connected`;
  const row = (i, extra) => `<tr><td style="padding:6px 10px;border-bottom:1px solid #eee"><b>${esc(i.name)}</b><br><span style="color:#666">${esc(i.code)} · ${esc(i.campaignStatus || '')}</span></td><td style="padding:6px 10px;border-bottom:1px solid #eee">${esc(i.account)}<br><span style="color:#666">${esc(i.label)}</span></td><td style="padding:6px 10px;border-bottom:1px solid #eee">${extra}</td></tr>`;
  const table = (items, f) => `<table cellspacing="0" style="border-collapse:collapse;font-size:14px;width:100%">${items.map((i) => row(i, f(i))).join('')}</table>`;
  let html = `<div style="font-family:Arial,sans-serif;color:#222;max-width:720px">`;
  if (broken.length) {
    html += `<h3 style="color:#b42318">Need reconnecting (${broken.length})</h3>`;
    html += `<p>Until these are reconnected, the AI and the booking app cannot see open times or put appointments on these calendars. To fix: open the campaign on leadfusionhq.com &gt; Delivery &gt; Connect Google Calendar (or Calendly), and sign in with the account shown.</p>`;
    html += table(broken, (i) => `<span style="color:#b42318">${esc(i.error)}</span><br><a href="${SITE}/admin/campaigns/${esc(i.mongoId)}">Open campaign</a>`);
  }
  html += `<h3 style="color:#027a48">Working (${ok.length})</h3>`;
  html += ok.length ? table(ok, (i) => (i.fixed ? 'Working again' : 'OK')) : '<p>None.</p>';
  if (removed.length) html += `<p style="color:#666">Removed ${removed.length} leftover connection(s) for campaigns that no longer exist: ${removed.map((r) => esc(r.code)).join(', ')}.</p>`;
  html += `<p style="color:#888;font-size:12px">Daily check by leadfusionhq.com. Each connection is renewed with Google/Calendly and its calendar is opened.</p></div>`;
  await resend.emails.send({ from: 'Lead Fusion <info@leadfusionhq.com>', to, subject, html });
}

module.exports = { runCheck };
