// Lead sources (Dec 28 2026): an appointment sent by an outside source (e.g. Ares) is put straight onto the
// campaign's connected Google calendar. No conflict check, by Brett's rule: source appointments always go in.
// Never throws: the lead is already saved and charged, so a calendar problem is logged and reported, not fatal.
const Campaign = require('../../models/campaign.model.js');
const Lead = require('../../models/lead.model.js');
const calendar = require('./calendarConnect.service');
const User = require('../../models/user.model.js');
const bookingMessage = require('../../utils/bookingMessage');
const { formatFullAddress } = require('../../utils/address.utile');

const pad = (n) => String(n).padStart(2, '0');

// End time when the source sends none: start + 60 minutes, keeping the same written form.
function plusMinutes(startsAt, minutes) {
  const s = String(startsAt);
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) {
    const d = new Date(s);
    return isNaN(d) ? null : new Date(d.getTime() + minutes * 60000).toISOString();
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5] + minutes, +(m[6] || 0)));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

async function bookSourceAppointment({ lead, leadData, sourceName }) {
  const appt = leadData.appointment || {};
  if (!appt.starts_at) return { booked: false, reason: 'no appointment time' };
  try {
    let code = lead && lead.campaign_id && lead.campaign_id.campaign_id;
    if (!code) {
      const c = await Campaign.findOne({ boberdoo_filter_set_id: String(leadData.filter_set_id) }).select('campaign_id').lean();
      code = c && c.campaign_id;
    }
    if (!code) return { booked: false, reason: 'campaign not found' };

    const cal = await calendar.tokenFor(code, `lead source ${sourceName}`);
    if (cal.provider !== 'google') return { booked: false, reason: `calendar is ${cal.provider}, not Google` };

    const tz = appt.timezone || 'America/New_York';
    const end = appt.ends_at || plusMinutes(appt.starts_at, 60);
    if (!end) return { booked: false, reason: `bad appointment time ${appt.starts_at}` };

    // Dec 30 2026: one format for email, text and calendar (utils/bookingMessage.js).
    // Title = snapshot line + name (never a phone number, no date); body = the full block.
    const saved = lead && lead._id ? await Lead.findById(lead._id).lean().catch(() => null) : null;
    const camp = await Campaign.findOne({ campaign_id: code }).select('campaign_id name lead_type user_id delivery').lean();
    const owner = camp ? await User.findById(camp.user_id).select('name fullName companyName').lean().catch(() => null) : null;
    const msgLead = Object.assign({}, leadData, saved || {}, { appointment: Object.assign({}, (saved && saved.appointment) || {}, appt) });
    const M = bookingMessage.build({ lead: msgLead, campaign: camp || {}, owner: owner || {} });
    const address = (M.rows.find((r) => r[0] === 'Address') || [])[1] || '';

    const event = {
      summary: M.calTitle,
      description: M.calBody,
      start: { dateTime: appt.starts_at, timeZone: tz },
      end: { dateTime: end, timeZone: tz },
    };
    if (M.mode !== 'Remote' && address && address !== 'N/A') event.location = address;

    // Update of a sale (same booking_id): move the event the website wrote; an event the sender wrote is left alone.
    const prev = (saved && saved.appointment) || {};
    const patchId = prev.calendar_event_id && prev.event_by_website ? prev.calendar_event_id : null;
    if (prev.calendar_event_id && !prev.event_by_website) return { booked: false, reason: 'event written by sender' };
    const r = await fetch(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(cal.calendar_id)}/events${patchId ? '/' + encodeURIComponent(patchId) : ''}`, {
      method: patchId ? 'PATCH' : 'POST',
      headers: { Authorization: `Bearer ${cal.access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(event),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) return { booked: false, reason: `Google ${r.status}: ${(body.error && body.error.message) || 'error'}` };

    if (lead && lead._id) {
      await Lead.updateOne({ _id: lead._id }, { $set: { 'appointment.calendar_event_id': body.id, 'appointment.event_by_website': true } }).catch(() => {});
    }
    return { booked: true, event_id: body.id, calendar: cal.calendar_id, campaign_code: code };
  } catch (e) {
    return { booked: false, reason: e && e.message ? e.message : String(e) };
  }
}

module.exports = { bookSourceAppointment, _plusMinutes: plusMinutes };
