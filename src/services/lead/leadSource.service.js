// Data source for leads that arrive without one (Jan 1 2027, Brett: "just fix the code").
// The text AI (n8n LF – Booking & Close) posts its bookings with no source_info, but every homeowner it texts
// sits in the Lead Fusion database on the list they were loaded from (e.g. "DM"). That list name is the data
// source. We look it up by phone: the enrollment on this campaign (matched by filter_set_id) wins, otherwise the
// homeowner's most recent enrollment. Read only. Any failure returns null and the lead goes on without a source.
const lfdb = require('../lfdb.service');

function normalizePhone(p) {
  const d = String(p || '').replace(/\D/g, '').replace(/^1/, '');
  return d.length === 10 ? `+1${d}` : null;
}

async function findListSource({ phone, filterSetId }) {
  const ph = normalizePhone(phone);
  if (!ph || !process.env.LF_DB_SERVICE_KEY) return null;
  try {
    const rows = await lfdb.select(
      `enrollments?select=id,campaign_code,list:lists(name),campaign:campaigns(filter_set_id),homeowner:homeowners!inner(phone)` +
      `&homeowner.phone=eq.${encodeURIComponent(ph)}&list_id=not.is.null&order=id.desc&limit=20`,
      'website (lead source lookup)'
    );
    if (!Array.isArray(rows) || !rows.length) return null;
    const fs = filterSetId == null ? '' : String(filterSetId);
    const hit = rows.find((r) => r.campaign && String(r.campaign.filter_set_id) === fs) || rows[0];
    const name = hit && hit.list && hit.list.name ? String(hit.list.name).trim() : '';
    return name ? name.slice(0, 200) : null;
  } catch (e) {
    console.error('Lead source lookup failed:', e.message);
    return null;
  }
}

module.exports = { findListSource, normalizePhone };
