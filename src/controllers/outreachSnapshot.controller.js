// Admin dashboard "Outreach snapshot" (Dec 30 2026, Brett): texts sent, AI appointments, call center appointments.
// GET /api/lf-admin/outreach-snapshot?range=today|yesterday|last_week|mtd   (admin login; Eastern time)
// - Texts sent: new database messages (Sendivo reporting), direction out, real (not test).
// - AI appointments: new database appointments booked_by AI, real, not cancelled, by booking time.
// - Call center appointments: website leads that arrived with an appointment set by a person
//   (Ana, George, Marcela, ... through the booking app), by arrival time. Outside lead sources (Ares, ...) and AI are left out.
const lfdb = require('../services/lfdb.service');
const Lead = require('../models/lead.model');
const N8nApiKey = require('../models/n8nApiKey.model');

const TZ = 'America/New_York';
const enc = encodeURIComponent;

// UTC instant of local midnight on y-m-d in Eastern time
function etMidnight(y, m, d) {
  const guess = new Date(Date.UTC(y, m - 1, d, 5));
  const off = Number((guess.toLocaleString('en-US', { timeZone: TZ, timeZoneName: 'shortOffset' }).match(/GMT([+-]\d+)/) || [0, -5])[1]);
  return new Date(Date.UTC(y, m - 1, d, -off));
}
function etToday() {
  const [y, m, d] = new Date().toLocaleDateString('en-CA', { timeZone: TZ }).split('-').map(Number);
  return { y, m, d };
}
function addDays({ y, m, d }, n) {
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}
const at = (p) => etMidnight(p.y, p.m, p.d);
const label = (p) => new Date(Date.UTC(p.y, p.m - 1, p.d, 12)).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric' });

function window(range) {
  const t = etToday();
  if (range === 'yesterday') { const y = addDays(t, -1); return { from: at(y), to: at(t), text: label(y) }; }
  if (range === 'last_week') {
    // previous calendar week, Monday through Sunday
    const dow = new Date(Date.UTC(t.y, t.m - 1, t.d)).getUTCDay(); // 0 = Sunday
    const thisMon = addDays(t, -((dow + 6) % 7));
    const lastMon = addDays(thisMon, -7);
    return { from: at(lastMon), to: at(thisMon), text: `${label(lastMon)} – ${label(addDays(thisMon, -1))}` };
  }
  if (range === 'mtd') { const f = { y: t.y, m: t.m, d: 1 }; return { from: at(f), to: at(addDays(t, 1)), text: `${label(f)} – ${label(t)}` }; }
  return { from: at(t), to: at(addDays(t, 1)), text: label(t) };
}

async function snapshot(req, res, next) {
  try {
    const range = ['today', 'yesterday', 'last_week', 'mtd'].includes(req.query.range) ? req.query.range : 'today';
    const w = window(range);
    const from = w.from.toISOString(), to = w.to.toISOString();
    const by = (req.user && (req.user.name || req.user.email)) || 'dashboard';

    const textsQ = lfdb.count(`messages?direction=eq.out&is_test=eq.false&sent_at=gte.${enc(from)}&sent_at=lt.${enc(to)}`, by);
    const aiQ = lfdb.count(`appointments?booked_by=eq.AI&is_test=eq.false&status=neq.cancelled&created_at=gte.${enc(from)}&created_at=lt.${enc(to)}`, by);
    const sources = (await N8nApiKey.find({ filter_set_id: { $ne: null } }).select('name').lean()).map((k) => k.name).filter(Boolean);
    const ccQ = Lead.countDocuments({
      createdAt: { $gte: w.from, $lt: w.to },
      'appointment.starts_at': { $ne: null },
      'appointment.set_by': { $nin: [null, ''], $not: /^ai\b/i },
      ...(sources.length ? { source_info: { $nin: sources } } : {}),
    });

    const [texts, ai, callCenter] = await Promise.all([
      textsQ.catch(() => null), aiQ.catch(() => null), ccQ.catch(() => null),
    ]);
    res.json({ success: true, range, from, to, period: w.text, texts_sent: texts, ai_appointments: ai, call_center_appointments: callCenter });
  } catch (e) { next(e); }
}

module.exports = { snapshot, _window: window };
