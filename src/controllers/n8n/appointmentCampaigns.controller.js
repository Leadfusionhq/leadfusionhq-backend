// Appointment campaigns feed for the booking app (spec: project doc website/appointment_campaigns_endpoint_spec.md, Dec 28 2026).
// GET /api/n8n/appointment-campaigns?product=solar|battery&state=NJ&zip=08053   (same n8n API key as /api/n8n/post-leads)
//
// Lists the appointment campaigns that cover the homeowner and can take the next lead, highest bid first.
// "hidden" lists campaigns that WOULD cover the homeowner (area + product) but are paused, deleted or out of money,
// so the booking page can tell the setter why a buyer isn't offered.
// The website re-checks status and balance when the lead is posted (/api/n8n/post-leads).
const { wrapAsync } = require('../../utils/wrap-async');
const { ErrorHandler } = require('../../utils/error-handler');
const Campaign = require('../../models/campaign.model.js');
const ZipCode = require('../../models/zipcode.model.js');
require('../../models/state.model.js'); // registers State for populate
require('../../models/user.model.js'); // registers User for populate
const lfdb = require('../../services/lfdb.service');

const BY = 'booking app';
// The campaign's Product on the website (Dec 28 2026): Solar, Battery, or Solar and Battery (takes both).
const LEAD_TYPE_PRODUCT = { SOLAR_RESIDENTIAL: 'solar', BATTERY: 'battery', SOLAR_AND_BATTERY: 'solar_and_battery' };
const takes = (prod, wanted) => prod === wanted || (prod === 'solar_and_battery' && (wanted === 'solar' || wanted === 'battery'));
const enc = (v) => encodeURIComponent(String(v));
// Main time zone of each state (Dec 28 2026: booking times are in the BUYER's local time).
const STATE_TZ = {
  CT: 'America/New_York', DE: 'America/New_York', DC: 'America/New_York', FL: 'America/New_York', GA: 'America/New_York', IN: 'America/New_York',
  KY: 'America/New_York', ME: 'America/New_York', MD: 'America/New_York', MA: 'America/New_York', MI: 'America/New_York', NH: 'America/New_York',
  NJ: 'America/New_York', NY: 'America/New_York', NC: 'America/New_York', OH: 'America/New_York', PA: 'America/New_York', RI: 'America/New_York',
  SC: 'America/New_York', VT: 'America/New_York', VA: 'America/New_York', WV: 'America/New_York',
  AL: 'America/Chicago', AR: 'America/Chicago', IL: 'America/Chicago', IA: 'America/Chicago', KS: 'America/Chicago', LA: 'America/Chicago',
  MN: 'America/Chicago', MS: 'America/Chicago', MO: 'America/Chicago', NE: 'America/Chicago', ND: 'America/Chicago', OK: 'America/Chicago',
  SD: 'America/Chicago', TN: 'America/Chicago', TX: 'America/Chicago', WI: 'America/Chicago',
  AZ: 'America/Phoenix', CO: 'America/Denver', ID: 'America/Denver', MT: 'America/Denver', NM: 'America/Denver', UT: 'America/Denver', WY: 'America/Denver',
  CA: 'America/Los_Angeles', NV: 'America/Los_Angeles', OR: 'America/Los_Angeles', WA: 'America/Los_Angeles',
  AK: 'America/Anchorage', HI: 'Pacific/Honolulu',
};
// Fallback when the campaign has no booking setting. Buyer's local time zone: the website schedule's zone when it was changed from the Eastern default,
// else the zone of the campaign's state(s) when they all share one, else the schedule's zone (default Eastern).
function buyerTimezone(c, zipStateAbbr) {
  const sched = c.delivery?.schedule?.timezone;
  if (sched && sched !== 'America/New_York') return { tz: sched, source: 'website schedule' };
  const states = (c.geography?.state || []).map((s) => s && s.abbreviation).filter(Boolean);
  const zones = [...new Set((states.length ? states : [zipStateAbbr]).map((a) => STATE_TZ[a]).filter(Boolean))];
  if (zones.length === 1) return { tz: zones[0], source: 'campaign state' };
  return { tz: sched || 'America/New_York', source: 'website schedule' };
}
const money = (n) => `$${Number(n || 0).toFixed(2).replace(/\.00$/, '')}`;

// Texting database rows (Campaign Control): product, appointment flag, time zone, deleted marker, area for deleted campaigns.
async function dbRows() {
  try {
    const rows = await lfdb.select('campaigns?select=campaign_code,name,product_key,is_appointments,timezone,off_reason,geo_mode,geo_states,geo_zips,bid_price,filter_set_id,booking_setting_id', BY);
    const cals = await lfdb.select('calendar_connections?select=campaign_code,status', BY).catch(() => []);
    const bookings = await lfdb.select('booking_settings?select=id,timezone', BY).catch(() => []);
    const bookingTz = new Map((bookings || []).map((b) => [b.id, b.timezone]));
    for (const r of rows || []) r.booking_timezone = r.booking_setting_id ? bookingTz.get(r.booking_setting_id) || null : null;
    const connected = new Set((cals || []).filter((c) => c.status === 'connected').map((c) => c.campaign_code));
    return { byCode: new Map((rows || []).map((r) => [r.campaign_code, r])), connected };
  } catch (e) {
    // Without the texting database we can still answer from the website alone (no appointment flag / calendar info).
    return { byCode: new Map(), connected: new Set(), dbError: e.message };
  }
}

// Does the website campaign's area cover this homeowner?
function websiteCovers(c, st, zip, zipCountyId) {
  const g = c.geography || {};
  const states = (g.state || []).map((s) => (s && s.abbreviation ? s.abbreviation : '')).filter(Boolean);
  const cov = g.coverage || {};
  const partial = cov.partial || {};
  if (cov.type === 'PARTIAL') {
    const zips = (partial.zip_codes || []).map((z) => String(z).trim().slice(0, 5));
    if (zip && zips.includes(zip)) return true;
    if (zipCountyId && (partial.counties || []).some((id) => String(id) === String(zipCountyId))) return true;
    if (zip && partial.zipcode && String(partial.zipcode).trim().slice(0, 5) === zip) return true; // radius centre (no distance data yet)
    return false;
  }
  return states.includes(st); // FULL_STATE (default)
}

// Area check for a campaign that no longer exists on the website, from the texting database copy.
function dbCovers(r, st, zip) {
  if ((r.geo_zips || []).length) return !!zip && r.geo_zips.map((z) => String(z).slice(0, 5)).includes(zip);
  return (r.geo_states || []).includes(st);
}

// Why a campaign can't take the next lead, or null when it can.
function fundsProblem(c) {
  const u = c.user_id || {};
  // stopped_campaigns is NOT used: it's a note for n8n's balance stop/start and is only cleared on some top-up paths,
  // so it can stay behind after the money is back (Dec 28 2026: Pro Energy NJ listed since Nov 30 with a $10,220 balance).
  if (u.payment_error) return { reason: 'out_of_funds', detail: `billing failed${u.last_payment_error_message ? `: ${String(u.last_payment_error_message).slice(0, 80)}` : ''}` };
  if (c.payment_type === 'prepaid') {
    const bal = Number(u.balance || 0);
    const price = Number(c.bid_price || 0);
    if (bal < price) return { reason: 'out_of_funds', detail: `balance ${money(bal)} is below the lead price ${money(price)}` };
  }
  return null;
}

const list = wrapAsync(async (req, res) => {
  const product = String(req.query.product || '').trim().toLowerCase();
  const st = String(req.query.state || '').trim().toUpperCase();
  const zip = String(req.query.zip || '').trim().slice(0, 5);
  if (!['solar', 'battery'].includes(product)) throw new ErrorHandler(400, 'product must be solar or battery');
  if (!/^[A-Z]{2}$/.test(st)) throw new ErrorHandler(400, 'state must be a 2-letter code, e.g. NJ');
  if (zip && !/^\d{5}$/.test(zip)) throw new ErrorHandler(400, 'zip must be 5 digits');

  const [{ byCode, connected, dbError }, zipRow, campaigns] = await Promise.all([
    dbRows(),
    zip ? ZipCode.findOne({ zip_code: zip }).select('county state').lean() : null,
    Campaign.find({ lead_type: { $in: Object.keys(LEAD_TYPE_PRODUCT) } })
      .select('campaign_id name status lead_type payment_type bid_price geography user_id boberdoo_filter_set_id isArchived delivery.schedule.timezone')
      .populate('geography.state', 'abbreviation')
      .populate('user_id', 'name email companyName balance payment_error last_payment_error_message')
      .lean(),
  ]);
  const zipCountyId = zipRow ? zipRow.county : null;

  const out = [];
  const hidden = [];
  const seen = new Set();
  for (const c of campaigns) {
    const code = c.campaign_id;
    if (code) seen.add(code);
    const db = code ? byCode.get(code) : null;
    if (c.isArchived) continue; // archived after 90 days idle (or by hand): old campaigns, not worth listing
    // What the buyer takes is the website's Product. Campaign Control's product_key is the TEXTING product
    // (script, facts, enrollments) and can only hold one, so it is used only when the website still has no Product.
    const prod = LEAD_TYPE_PRODUCT[c.lead_type] || (db && db.product_key);
    if (!takes(prod, product)) continue;
    if (db && db.is_appointments === false) continue; // not set up for appointments
    if (!websiteCovers(c, st, zip, zipCountyId)) continue;

    const u = c.user_id || {};
    const base = {
      campaign_code: code || null,
      filter_set_id: c.boberdoo_filter_set_id || null,
      name: c.name,
      buyer_name: u.name || u.companyName || u.email || '',
      buyer_user_id: u._id ? String(u._id) : null,
      product: prod, // solar | battery | solar_and_battery
      bid_price: Number(c.bid_price || 0),
    };
    let why = null;
    if (String(c.status).toUpperCase() !== 'ACTIVE') why = { reason: 'paused', detail: `status ${String(c.status || '').toLowerCase()}` };
    else if (!c.boberdoo_filter_set_id) why = { reason: 'paused', detail: 'no filter set id, leads cannot be posted' };
    else why = fundsProblem(c);

    if (why) { hidden.push({ ...base, reason: why.reason, detail: why.detail }); continue; }
    out.push({
      ...base,
      calendar_connected: code ? connected.has(code) : false,
      // Buyer's local time: the campaign's booking setting (Campaign Control), not campaigns.timezone (texting send window).
      ...(() => {
        if (db && db.booking_timezone) return { booking_timezone: db.booking_timezone, timezone_source: 'booking setting' };
        const t = buyerTimezone(c, st); return { booking_timezone: t.tz, timezone_source: t.source };
      })(),
    });
  }

  // Campaigns deleted on the website that would have covered this homeowner (still listed in the texting database).
  for (const [code, r] of byCode) {
    if (seen.has(code) || !/^Deleted on the website/i.test(r.off_reason || '')) continue;
    if (r.product_key !== product || r.is_appointments === false || !dbCovers(r, st, zip)) continue;
    hidden.push({ campaign_code: code, filter_set_id: r.filter_set_id || null, name: r.name, buyer_name: '', buyer_user_id: null, product, bid_price: Number(r.bid_price || 0), reason: 'deleted', detail: 'deleted on the website' });
  }

  out.sort((a, b) => b.bid_price - a.bid_price || String(a.name).localeCompare(String(b.name)));
  res.status(200).json({
    success: true,
    query: { product, state: st, zip: zip || null, zip_known: !!zipRow },
    campaigns: out,
    hidden,
    ...(dbError ? { warning: `Texting database not reachable (${dbError}); appointment flag and calendar status not checked.` } : {}),
  });
});

module.exports = { list };
