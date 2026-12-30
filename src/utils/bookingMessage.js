// One booking message format for every channel (Dec 30 2026, Brett / Pro Energy CRM spec).
// Every message opens with the snapshot line "<Remote|In Person> <Product> <ST>" (e.g. "Remote Solar IL"),
// then the same block in the same order: Who, Phone, Address, When, Where, Product, Set by, Buyer, Notes, Links.
// Rules: remote/in person always shows; the buyer never sees the data source; Set by = whoever physically set it;
// Notes = the setter's note only; one phone format: +1 847-343-1620.
// Leads without an appointment use "Lead" in place of the mode (e.g. "Lead Solar NJ").

const { formatFullAddress } = require('./address.utile');

const UI = (process.env.UI_LINK || 'https://www.leadfusionhq.com').replace(/\/+$/, '');

const CENTRAL = 'AL AR IA IL KS LA MN MO MS ND NE OK SD TN TX WI'.split(' ');
const MOUNTAIN = 'CO MT NM UT WY ID'.split(' ');
const PACIFIC = 'CA NV OR WA'.split(' ');
function zoneForState(st) {
  const s = String(st || '').toUpperCase();
  if (s === 'AZ') return 'America/Phoenix';
  if (s === 'AK') return 'America/Anchorage';
  if (s === 'HI') return 'Pacific/Honolulu';
  if (CENTRAL.includes(s)) return 'America/Chicago';
  if (MOUNTAIN.includes(s)) return 'America/Denver';
  if (PACIFIC.includes(s)) return 'America/Los_Angeles';
  return 'America/New_York';
}

function phoneFmt(p) {
  const d = String(p || '').replace(/\D/g, '');
  const n = d.length === 11 && d[0] === '1' ? d.slice(1) : d;
  if (n.length !== 10) return String(p || '');
  return `+1 ${n.slice(0, 3)}-${n.slice(3, 6)}-${n.slice(6)}`;
}

function stateOf(a = {}) {
  const direct = (a.state && typeof a.state === 'object' && a.state.abbreviation) || a.state_code
    || (typeof a.state === 'string' && /^[A-Za-z]{2}$/.test(a.state) ? a.state : '');
  if (direct) return String(direct).toUpperCase();
  // Saved leads keep the state as a reference; read it from the address line ("..., IL, 60010" / "... IL 60010").
  const m = String(a.full_address || '').match(/[,\s]([A-Z]{2})[,\s]+\d{5}(?:-\d{4})?\s*(?:,\s*(?:USA|US|United States))?\s*$/);
  return m ? m[1] : '';
}

// A start time with no offset is a wall-clock time in the homeowner's zone.
function toDate(startsAt, tz) {
  const s = String(startsAt || '');
  if (!s) return null;
  if (/(Z|[+-]\d{2}:?\d{2})$/i.test(s)) { const d = new Date(s); return isNaN(d) ? null : d; }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (!m) return null;
  const guess = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  const off = (guess.toLocaleString('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).match(/GMT([+-]\d+)(?::(\d+))?/) || [0, 0, 0]);
  const mins = Number(off[1]) * 60 + Math.sign(Number(off[1]) || 1) * Number(off[2] || 0);
  return new Date(guess.getTime() - mins * 60000);
}

function whenText(appt, tz) {
  const d = toDate(appt.starts_at, tz);
  if (!d) return null;
  const s = new Intl.DateTimeFormat('en-US', { timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(d);
  return s; // e.g. "Fri, Jan 1, 1:00 PM CST"
}

function modeOf(appt) {
  if (!appt || !appt.starts_at) return 'Lead';
  const t = String(appt.type || '').toLowerCase();
  if (/remote|phone|call|virtual|video/.test(t)) return 'Remote';
  if (/home|person|visit|site/.test(t)) return 'In Person';
  return 'Appointment';
}

const PRODUCT = { solar: 'Solar', battery: 'Battery', solar_and_battery: 'Solar and Battery', SOLAR_RESIDENTIAL: 'Solar', BATTERY: 'Battery', SOLAR_AND_BATTERY: 'Solar and Battery' };
function productOf(lead, campaign) {
  const p = lead && lead.product;
  if (p) return PRODUCT[p] || PRODUCT[String(p).toLowerCase()] || String(p).replace(/\b\w/g, (c) => c.toUpperCase());
  return PRODUCT[campaign && campaign.lead_type] || 'Solar';
}

function setByOf(appt) {
  if (!appt || !appt.set_by) return null;
  if (appt.originally_set_by && appt.originally_set_by !== appt.set_by) return `${appt.set_by} (handed off by ${appt.originally_set_by})`;
  return appt.set_by;
}

/**
 * build({ lead, campaign, owner }) → everything each channel needs.
 * owner = the buyer user (companyName / name). Close link only on Lead Fusion's own (internal) campaigns.
 */
function build({ lead = {}, campaign = {}, owner = {} }) {
  const appt = lead.appointment && lead.appointment.starts_at ? lead.appointment : null;
  const a = lead.address || {};
  const st = stateOf(a);
  const tz = (appt && appt.timezone) || zoneForState(st);
  const mode = modeOf(appt);
  const product = productOf(lead, campaign);
  const snapshot = [mode, product, st].filter(Boolean).join(' ');
  const name = `${lead.first_name || ''} ${lead.last_name || ''}`.trim() || 'Unknown';
  const address = a.full_address || [a.street, a.city, [st, a.zip_code].filter(Boolean).join(' ')].filter(Boolean).join(', ') || formatFullAddress(a);
  const when = appt ? whenText(appt, tz) : null;
  const where = !appt ? null : mode === 'Remote' ? 'Remote (phone)' : mode === 'In Person' ? 'In person (home visit)' : (appt.type || null);
  const buyer = owner.companyName || owner.name || owner.fullName || null;
  const leadUrl = lead._id ? `${UI}/dashboard/leads/${lead._id}` : null;
  const closeId = campaign && campaign.delivery && campaign.delivery.crm && campaign.delivery.crm.internal && lead.extras && lead.extras.close_lead_id;
  const links = [leadUrl ? { label: 'Lead Fusion', url: leadUrl } : null, closeId ? { label: 'Close', url: `https://app.close.com/lead/${closeId}/` } : null].filter(Boolean);

  const rows = [
    ['Who', name],
    ['Phone', phoneFmt(lead.phone_number || lead.phone)],
    ['Address', address],
    appt ? ['When', when ? `${when} (homeowner's time)` : String(appt.starts_at)] : null,
    appt ? ['Where', where] : null,
    ['Product', product],
    appt ? ['Set by', setByOf(appt) || '-'] : null,
    ['Buyer', buyer],
    ['Notes', lead.note || ''],
    ['Lead ID', lead.lead_id || ''],
  ].filter((r) => r && r[1]);

  const subject = [snapshot, name, when ? when.replace(/^(\w{3}), /, '$1 ') : null].filter(Boolean).join(' — ');
  // Text: snapshot, Who / Phone / When / Where, then the link. Plain characters only (keeps it one cheap SMS type).
  const sms = [
    snapshot,
    `Who: ${name}`,
    `Phone: ${phoneFmt(lead.phone_number || lead.phone)}`,
    appt && when ? `When: ${when}` : null,
    appt && where ? `Where: ${where}` : (!appt && address && address !== 'N/A' ? `Address: ${address}` : null),
    leadUrl,
  ].filter(Boolean).join('\n');
  const calTitle = `${snapshot} - ${name}`;
  const calBody = rows.map(([k, v]) => `${k}: ${v}`).concat(links.map((l) => `${l.label}: ${l.url}`)).join('\n');

  return { snapshot, mode, product, state: st, tz, name, rows, links, subject, sms, calTitle, calBody, isAppointment: !!appt };
}


// Stopgap (Dec 30 2026, Brett): n8n "LF – Booking & Close" still sends AI bookings with the time only as a sentence
// at the start of the note: "Fri, 1/1, 9:00 AM CST (Brett Cooper - Illinois Campaign call). Solar: no. ...".
// Read it into a real appointment and strip it from the note. Returns null when the note has no such sentence.
const ABBR_TZ = { EST: 'America/New_York', EDT: 'America/New_York', CST: 'America/Chicago', CDT: 'America/Chicago', MST: 'America/Denver', MDT: 'America/Denver', PST: 'America/Los_Angeles', PDT: 'America/Los_Angeles', AKST: 'America/Anchorage', AKDT: 'America/Anchorage', HST: 'Pacific/Honolulu' };
function isoWithOffset(y, mo, d, h, mi, tz) {
  const dt = toDate(`${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}`, tz);
  if (!dt) return null;
  const off = (dt.toLocaleString('en-US', { timeZone: tz, timeZoneName: 'shortOffset' }).match(/GMT([+-])(\d+)(?::(\d+))?/) || [0, '-', '5', '0']);
  const oh = String(off[2]).padStart(2, '0'), om = String(off[3] || '0').padStart(2, '0');
  return { iso: `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}T${String(h).padStart(2, '0')}:${String(mi).padStart(2, '0')}:00${off[1]}${oh}:${om}`, date: dt };
}
function parseN8nNote(note, now = new Date()) {
  const m = String(note || '').match(/^\s*(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,?\s+(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?,?\s+(\d{1,2}):(\d{2})\s*([AaPp][Mm])\s+([A-Z]{2,4})\s*(?:\(([^)]*)\))?\.?\s*/);
  if (!m) return null;
  const tz = ABBR_TZ[m[7]];
  if (!tz) return null;
  let h = Number(m[4]) % 12; if (/p/i.test(m[6])) h += 12;
  const mo = Number(m[1]), d = Number(m[2]), mi = Number(m[5]);
  let y = m[3] ? Number(m[3].length === 2 ? '20' + m[3] : m[3]) : now.getUTCFullYear();
  let t = isoWithOffset(y, mo, d, h, mi, tz);
  // No year in the note: a date more than a week in the past means next year (e.g. "1/1" written on Dec 30).
  if (!m[3] && t && t.date.getTime() < now.getTime() - 7 * 86400000) t = isoWithOffset(y + 1, mo, d, h, mi, tz);
  if (!t) return null;
  const ctx = String(m[8] || '').toLowerCase();
  const end = new Date(t.date.getTime() + 30 * 60000);
  const endIso = isoWithOffset(...(() => { const p = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(end).reduce((a, x) => (a[x.type] = x.value, a), {}); return [Number(p.year), Number(p.month), Number(p.day), Number(p.hour), Number(p.minute), tz]; })());
  return {
    appointment: { starts_at: t.iso, ends_at: endIso ? endIso.iso : null, timezone: tz, type: /visit|home|person/.test(ctx) ? 'in_home' : 'remote', set_by: 'AI', set_by_role: 'ai' },
    note: String(note).slice(m[0].length).trim(),
  };
}

module.exports = { build, phoneFmt, zoneForState, parseN8nNote };
