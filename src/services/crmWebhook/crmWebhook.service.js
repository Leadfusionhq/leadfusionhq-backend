// CRM webhook delivery (spec: Lead Fusion project doc website/crm_webhook_delivery_spec.md, Dec 23 2026).
// Every paid lead on a campaign whose CRM webhook is Active is POSTed as JSON to the buyer's URL.
// A webhook failure never undoes the lead or the charge: it is logged, retried (1, 5, 30 min) and
// can be resent from admin.
const crypto = require('crypto');
const dns = require('dns').promises;
const net = require('net');
const axios = require('axios');
const mongoose = require('mongoose');
const Lead = require('../../models/lead.model.js');
const Campaign = require('../../models/campaign.model.js');
const CrmDelivery = require('../../models/crmDelivery.model.js');
const { User } = require('../../models/user.model.js');
const { leadLogger } = require('../../utils/logger');

const RETRY_MINUTES = [1, 5, 30];   // after attempt 1, 2, 3; attempt 4 failing = failed
const TIMEOUT_MS = 10000;
const SNIPPET = 1024;
const MASK = '••••';

// ---------- secrets ----------
const maskValue = (v) => (v ? MASK + String(v).slice(-4) : '');
const isMasked = (v) => typeof v === 'string' && v.startsWith(MASK);

// Hide the auth header value and signing secret in anything sent back to a browser.
const maskCampaign = (c) => {
  const crm = c && c.delivery && c.delivery.crm;
  if (!crm) return c;
  if (crm.auth_header_value) crm.auth_header_value = maskValue(crm.auth_header_value);
  if (crm.signing_secret) crm.signing_secret = maskValue(crm.signing_secret);
  return c;
};
const maskDeep = (x, depth = 0) => {
  if (!x || typeof x !== 'object' || depth > 6) return x;
  if (Array.isArray(x)) { x.forEach((v) => maskDeep(v, depth + 1)); return x; }
  if (x.delivery && x.delivery.crm) maskCampaign(x);
  for (const k of Object.keys(x)) if (k !== 'delivery' && x[k] && typeof x[k] === 'object' && !(x[k] instanceof Date) && !mongoose.isValidObjectId(x[k])) maskDeep(x[k], depth + 1);
  return x;
};

// Before saving: keep stored secrets when the browser sends back the masked value (or nothing),
// keep `internal` unless an admin sets it, and stamp activated_at when it is switched on.
const prepareCrmUpdate = (newCrm, oldCrm, isAdmin) => {
  if (!newCrm) return newCrm;
  const old = oldCrm || {};
  for (const k of ['auth_header_value', 'signing_secret']) {
    if (newCrm[k] === undefined || newCrm[k] === null || isMasked(newCrm[k])) newCrm[k] = old[k];
  }
  if (!isAdmin || newCrm.internal === undefined) newCrm.internal = !!old.internal;
  const turningOn = newCrm.status === 'active' && old.status !== 'active';
  newCrm.activated_at = turningOn ? new Date() : old.activated_at;
  return newCrm;
};

// ---------- URL safety: https only, never our own network ----------
const isPrivateIp = (ip) => {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  }
  const v = ip.toLowerCase();
  return v === '::1' || v === '::' || v.startsWith('fc') || v.startsWith('fd') || v.startsWith('fe80') || v.startsWith('::ffff:127.') || v.startsWith('::ffff:10.') || v.startsWith('::ffff:192.168.');
};
const checkUrl = async (raw) => {
  let u;
  try { u = new URL(String(raw || '').trim()); } catch { throw new Error('Webhook URL is not a valid address'); }
  if (u.protocol !== 'https:') throw new Error('Webhook URL must start with https://');
  if (u.username || u.password) throw new Error('Put credentials in the header, not in the URL');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (/^(localhost|.*\.local|.*\.internal)$/i.test(host)) throw new Error('Webhook URL must be a public address');
  const addrs = net.isIP(host) ? [{ address: host }] : await dns.lookup(host, { all: true }).catch(() => { throw new Error(`Can't find ${host}`); });
  if (!addrs.length || addrs.some((a) => isPrivateIp(a.address))) throw new Error('Webhook URL must be a public address');
  return u.toString();
};

// ---------- payload ----------
const PRODUCT_OF_TYPE = { SOLAR_RESIDENTIAL: 'solar', BATTERY: 'battery', SOLAR_AND_BATTERY: 'solar_and_battery' };
const buildPayload = (lead, campaign, owner, { test = false } = {}) => {
  const a = lead.address || {};
  const payload = {
    event: 'lead.delivered',
    test: !!test,
    lead_id: lead.lead_id,
    delivered_at: new Date().toISOString(),
    campaign: { id: campaign.campaign_id, filter_set_id: campaign.boberdoo_filter_set_id || null, name: campaign.name },
    buyer: { id: String(owner?._id || campaign.user_id || ''), name: owner?.name || owner?.fullName || owner?.companyName || '' },
    first_name: lead.first_name || '',
    last_name: lead.last_name || '',
    email: lead.email || '',
    phone: lead.phone_number || '',
    address: a.street || '',
    city: a.city || '',
    state: (a.state && a.state.abbreviation) || a.state_code || '',
    zip_code: a.zip_code || '',
    product: lead.product || PRODUCT_OF_TYPE[campaign.lead_type] || null,
    note: lead.note || '',
  };
  // Dec 30 2026 (Brett): the data source (list code, e.g. DM, LL_Aged) goes to buyers through the API only;
  // email, text and calendar never show it. Internal placeholders are not sources.
  const src = String((lead.boberdo_metadata && lead.boberdo_metadata.source_campaign) || lead.source_info || '').trim();
  payload.source = src && !/^(boberdoo?|n8n|lead fusion)$/i.test(src) ? src : null;
  // Dec 30 2026 (Brett): send the same kinds of data the booking app sends, for every lead, however it came in.
  payload.full_name = `${payload.first_name} ${payload.last_name}`.trim();
  const ap = lead.appointment && lead.appointment.starts_at ? lead.appointment : null;
  payload.lead_type = ap ? 'appointment' : 'lead';
  if (ap) {
    // booking_id identifies the appointment in the buyer's CRM and stays the same across reschedules;
    // a booking that arrived without one uses the lead id (one appointment per sale).
    const { event_by_website, ...apOut } = ap;
    payload.appointment = Object.assign({}, apOut, { booking_id: ap.booking_id != null && String(ap.booking_id) !== '' ? String(ap.booking_id) : lead.lead_id });
    payload.appointment_type = /home|person|visit/i.test(String(ap.type || '')) ? 'in_person' : 'remote';
    payload.set_by = ap.set_by || null;
    payload.set_by_role = ap.set_by_role || null;
  }
  if (campaign.delivery?.crm?.internal && lead.extras) payload.extras = lead.extras;
  return payload;
};

const samplePayload = (campaign, owner) => buildPayload({
  lead_id: 'LED-TEST1',
  first_name: 'John', last_name: 'Doe', email: 'john@example.com', phone_number: '+15551234567',
  address: { street: '123 Main St', city: 'Anytown', state: { abbreviation: 'NJ' }, zip_code: '08000' },
  product: 'solar', note: 'Test lead from Lead Fusion. Nothing was charged.',
  boberdo_metadata: { source_campaign: 'DM' },
  appointment: {
    starts_at: new Date(Date.now() + 86400000).toISOString(), ends_at: new Date(Date.now() + 90000000).toISOString(),
    timezone: 'America/New_York', type: 'remote', set_by: 'George', set_by_role: 'setter', originally_set_by: 'Ana',
    booking_id: 'test', calendar_event_id: 'test',
  },
  extras: { close_lead_id: 'lead_test' },
}, campaign, owner, { test: true });

// ---------- sending ----------
const send = async (crm, payload) => {
  const url = await checkUrl(crm.webhook_url);
  const body = JSON.stringify(payload);
  const headers = { 'Content-Type': 'application/json', 'User-Agent': 'LeadFusion-Webhook/1.0', 'X-LF-Event': payload.event };
  if (crm.auth_header_name && crm.auth_header_value) headers[crm.auth_header_name] = crm.auth_header_value;
  if (crm.signing_secret) headers['X-LF-Signature'] = 'sha256=' + crypto.createHmac('sha256', crm.signing_secret).update(body).digest('hex');
  const t0 = Date.now();
  try {
    const r = await axios.post(url, body, {
      headers, timeout: TIMEOUT_MS, maxRedirects: 0, validateStatus: () => true,
      responseType: 'text', transformResponse: (d) => d, maxContentLength: 1024 * 1024,
    });
    const text = typeof r.data === 'string' ? r.data : JSON.stringify(r.data);
    let parsed = null; try { parsed = JSON.parse(text); } catch (_) {}
    // A 2xx with ok:false (the CRM accepted it but failed on its side) is a failure; 4xx and retry:false won't pass on a retry.
    const refused = !!(parsed && parsed.ok === false);
    const ok = r.status >= 200 && r.status < 300 && !refused;
    const noRetry = (r.status >= 400 && r.status < 500 && r.status !== 408 && r.status !== 429) || (parsed && parsed.retry === false);
    return { ok, no_retry: !ok && !!noRetry, status_code: r.status, ms: Date.now() - t0, response: (text || '').slice(0, SNIPPET),
      error: refused ? `CRM answered ok:false${parsed.error ? ' (' + String(parsed.error).slice(0, 200) + ')' : ''}` : undefined };
  } catch (e) {
    return { ok: false, status_code: null, ms: Date.now() - t0, error: e.code === 'ECONNABORTED' ? `No answer within ${TIMEOUT_MS / 1000} s` : (e.message || 'Network error') };
  }
};

// TEST WEBHOOK: works while Inactive; nothing is charged. crm = the values typed on the page (masked
// secrets are filled from the saved campaign).
const testWebhook = async ({ crm, campaignId, user, isAdmin }) => {
  let campaign = null;
  if (campaignId) {
    const filter = { _id: campaignId };
    if (!isAdmin) filter.user_id = user._id;
    campaign = await Campaign.findOne(filter).lean();
    if (!campaign) { const e = new Error('Campaign not found'); e.statusCode = 404; throw e; }
  }
  const saved = campaign?.delivery?.crm || {};
  const use = { ...saved, ...(crm || {}) };
  for (const k of ['auth_header_value', 'signing_secret']) if (!crm || crm[k] === undefined || isMasked(crm[k])) use[k] = saved[k];
  const owner = campaign ? await User.findById(campaign.user_id).lean() : user;
  const fake = campaign || { campaign_id: 'CMP-TEST', name: 'Your campaign', boberdoo_filter_set_id: null, user_id: user._id, delivery: { crm: use } };
  fake.delivery = { ...(fake.delivery || {}), crm: use };
  const payload = samplePayload(fake, owner);
  let result;
  try { result = await send(use, payload); } catch (e) { result = { ok: false, error: e.message, status_code: null, ms: 0 }; }
  await CrmDelivery.create({
    test: true, campaign: campaign?._id, campaign_code: campaign?.campaign_id, user: campaign?.user_id || user._id, url: use.webhook_url,
    status: result.ok ? 'success' : 'failed', attempts: 1, last_status_code: result.status_code, last_error: result.error,
    last_response: result.response, last_ms: result.ms, history: [{ status_code: result.status_code, ms: result.ms, error: result.error, response: result.response }],
  }).catch(() => {});
  return { ...result, payload };
};

const loadLead = (leadId) => Lead.findById(leadId).populate('address.state', 'abbreviation name').lean();

// One attempt for one delivery row (row must already be claimed as 'sending').
const attempt = async (row) => {
  const lead = await loadLead(row.lead);
  const campaign = lead && await Campaign.findById(lead.campaign_id).lean();
  const crm = campaign?.delivery?.crm;
  let result;
  if (!lead || !campaign) result = { ok: false, error: 'Lead or campaign no longer exists' };
  else if (!crm?.webhook_url) result = { ok: false, error: 'Campaign has no webhook URL' };
  else {
    const owner = await User.findById(campaign.user_id).lean();
    try { result = await send(crm, buildPayload(lead, campaign, owner)); } catch (e) { result = { ok: false, error: e.message }; }
  }
  const attempts = (row.attempts || 0) + 1;
  const final = result.ok || result.no_retry || attempts > RETRY_MINUTES.length || result.error === 'Lead or campaign no longer exists';
  const update = {
    $set: {
      status: result.ok ? 'success' : final ? 'failed' : 'retrying',
      attempts,
      url: crm?.webhook_url || row.url,
      next_attempt_at: result.ok || final ? null : new Date(Date.now() + RETRY_MINUTES[attempts - 1] * 60000),
      last_status_code: result.status_code ?? null,
      last_error: result.error || (result.ok ? null : `HTTP ${result.status_code}`),
      last_response: result.response || null,
      last_ms: result.ms ?? null,
    },
    $push: { history: { $each: [{ status_code: result.status_code, ms: result.ms, error: result.error, response: result.response }], $slice: -20 } },
  };
  await CrmDelivery.updateOne({ _id: row._id }, update);
  const meta = { lead_id: row.lead_id, campaign: row.campaign_code, attempts, status_code: result.status_code, error: result.error };
  if (result.ok) leadLogger.info('CRM webhook delivered', meta);
  else leadLogger.warn(`CRM webhook ${final ? 'failed' : 'will retry'}`, meta);
  return result;
};

// Claim a row so two runs never send it at once.
const claim = (filter) => CrmDelivery.findOneAndUpdate(
  { ...filter, status: { $in: ['pending', 'retrying', 'failed'] } },
  { $set: { status: 'sending', next_attempt_at: new Date(Date.now() + 2 * 60000) } },
  { new: true },
).lean();

// Called right after a lead is paid. Also used by the sweeper for leads paid by other routes.
const deliverLead = async (leadId, opts = {}) => {
  const lead = await Lead.findById(leadId).select('lead_id campaign_id user_id payment_status createdAt').lean();
  // Unpaid leads are delivered too when the caller says so (failed charge never holds back delivery, Dec 28 2026).
  if (!lead || (lead.payment_status !== 'paid' && !opts.allowUnpaid)) return null;
  const campaign = await Campaign.findById(lead.campaign_id).select('campaign_id user_id delivery').lean();
  const crm = campaign?.delivery?.crm;
  if (!campaign || !(campaign.delivery.method || []).includes('crm') || crm?.status !== 'active' || !crm.webhook_url) return null;
  if (crm.activated_at && lead.createdAt < crm.activated_at) return null;
  try {
    await CrmDelivery.create({
      test: false, lead: lead._id, lead_id: lead.lead_id, campaign: campaign._id, campaign_code: campaign.campaign_id,
      user: campaign.user_id, url: crm.webhook_url, status: 'pending', next_attempt_at: new Date(),
    });
  } catch (e) {
    if (e.code === 11000) return null; // already queued or sent
    throw e;
  }
  const row = await claim({ lead: lead._id, test: false });
  return row ? attempt(row) : null;
};

// Admin "Resend": one fresh attempt now (a failure goes back on the retry schedule).
const resend = async (deliveryId, by) => {
  await CrmDelivery.updateOne({ _id: deliveryId, test: false, status: { $ne: 'sending' } }, { $set: { attempts: 0, resent_by: by || null, status: 'retrying' } });
  const row = await claim({ _id: deliveryId, test: false });
  if (!row) { const e = new Error('That delivery is being sent right now, or was not found'); e.statusCode = 409; throw e; }
  return attempt(row);
};

// A sold lead changed (same booking_id posted again): send it again under the same lead_id.
const redeliverLead = async (leadId) => {
  const row = await CrmDelivery.findOne({ lead: leadId, test: false }).select('_id status').lean();
  if (!row) return deliverLead(leadId, { allowUnpaid: true });
  // Mid-send: wait for that send to finish, then send the new details.
  for (let i = 0; i < 10 && (await CrmDelivery.findById(row._id).select('status').lean())?.status === 'sending'; i++) await new Promise((r) => setTimeout(r, 2000));
  await CrmDelivery.updateOne({ _id: row._id, status: { $ne: 'sending' } }, { $set: { attempts: 0, resent_by: 'update', status: 'retrying', next_attempt_at: new Date() } });
  const claimed = await claim({ _id: row._id, test: false });
  return claimed ? attempt(claimed) : null;
};

// ---------- background sweeper (every minute) ----------
let running = false;
const sweep = async () => {
  if (running || mongoose.connection.readyState !== 1) return;
  running = true;
  try {
    // 1. retries that are due, and rows stuck in 'sending' (server restarted mid-send)
    const due = await CrmDelivery.find({
      test: false,
      $or: [{ status: { $in: ['pending', 'retrying'] }, next_attempt_at: { $lte: new Date() } }, { status: 'sending', next_attempt_at: { $lte: new Date() } }],
    }).select('_id').limit(50).lean();
    for (const d of due) {
      await CrmDelivery.updateOne({ _id: d._id, status: 'sending' }, { $set: { status: 'retrying' } });
      const row = await claim({ _id: d._id });
      if (row) await attempt(row).catch((e) => leadLogger.error('CRM webhook attempt crashed', e, { delivery: String(d._id) }));
    }
    // 2. paid leads that never got a row (paid later by a top-up, admin charge, etc.)
    const camps = await Campaign.find({ 'delivery.method': 'crm', 'delivery.crm.status': 'active' }).select('_id delivery.crm.activated_at').lean();
    for (const c of camps) {
      const since = new Date(Math.max(Date.now() - 3 * 86400000, (c.delivery.crm.activated_at || new Date(0)).getTime()));
      const leads = await Lead.find({ campaign_id: c._id, payment_status: 'paid', createdAt: { $gte: since } }).select('_id').sort({ createdAt: 1 }).limit(200).lean();
      if (!leads.length) continue;
      const have = new Set((await CrmDelivery.find({ test: false, lead: { $in: leads.map((l) => l._id) } }).select('lead').lean()).map((r) => String(r.lead)));
      for (const l of leads) if (!have.has(String(l._id))) await deliverLead(l._id).catch((e) => leadLogger.error('CRM webhook sweep enqueue failed', e, { lead: String(l._id) }));
    }
  } catch (e) {
    leadLogger.error('CRM webhook sweep failed', e, {});
  } finally {
    running = false;
  }
};

let timer = null;
const startWorker = () => {
  if (timer || process.env.CRM_WEBHOOK_WORKER === 'off') return;
  timer = setInterval(() => { sweep(); }, 60000);
  timer.unref && timer.unref();
};

module.exports = {
  MASK, maskValue, isMasked, maskCampaign, maskDeep, prepareCrmUpdate, checkUrl,
  buildPayload, samplePayload, send, testWebhook, deliverLead, redeliverLead, resend, sweep, startWorker, RETRY_MINUTES,
};
