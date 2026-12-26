// Campaign Control (leadfusionhq.com/admin/campaign-control): every texting campaign in the NEW Lead Fusion database,
// joined with the website's campaigns, buyers and balances (MongoDB). Admin login only (see lf-admin.routes.js).
// Writes go through lfdb with the admin's name, so the database change log records who did what.
const mongoose = require('mongoose');
const { wrapAsync } = require('../utils/wrap-async');
const { ErrorHandler } = require('../utils/error-handler');
const lfdb = require('../services/lfdb.service');
const Campaign = require('../models/campaign.model');
const Lead = require('../models/lead.model');
const { User } = require('../models/user.model');
const State = require('../models/state.model');
const calendarConnect = require('../services/calendarConnect/calendarConnect.service');

const who = (req) => req.user?.name || req.user?.email || 'admin';
const enc = encodeURIComponent;
const send = (res, data, message = '') => res.json({ ...data, message });
const code = (req) => {
  const c = String(req.params.code || '').trim();
  if (!/^[A-Za-z0-9_-]{2,40}$/.test(c)) throw new ErrorHandler(400, 'Bad campaign code');
  return c;
};
const safe = async (p, fallback) => { try { return await p; } catch (_) { return fallback; } };

// Start of "today" in Eastern time, as an ISO instant.
function etDayStart(d = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' }).formatToParts(d);
  const g = (t) => Number(parts.find((p) => p.type === t).value);
  const utcGuess = Date.UTC(g('year'), g('month') - 1, g('day'), 0, 0, 0);
  // offset = ET wall hour vs UTC hour at d
  const etHour = g('hour');
  const offsetH = ((d.getUTCHours() - etHour) + 24) % 24; // 4 or 5
  return new Date(utcGuess + offsetH * 3600 * 1000).toISOString();
}

async function stateNames(ids) {
  if (!ids?.length) return [];
  const rows = await safe(State.find({ _id: { $in: ids } }).select('abbreviation name').lean(), []);
  return rows.map((s) => s.abbreviation || s.name).filter(Boolean);
}

function websiteSummary(c, states) {
  if (!c) return null;
  const cov = c.geography?.coverage || {};
  const zips = cov.partial?.zip_codes || [];
  return {
    id: String(c._id), campaign_code: c.campaign_id, name: c.name, status: c.status, lead_type: c.lead_type,
    bid_price: c.bid_price, exclusivity: c.exclusivity, payment_type: c.payment_type, filter_set_id: c.boberdoo_filter_set_id || null,
    area: cov.type === 'PARTIAL' ? `${states.join(', ')}${zips.length ? ` · ${zips.length} ZIP codes` : ''}` : `${states.join(', ')}${states.length ? ', whole state' : ''}`,
    utilities: c.utilities || null, user_id: String(c.user_id), updatedAt: c.updatedAt || null, isArchived: !!c.isArchived,
  };
}

async function buyerInfo(userId) {
  if (!userId || !mongoose.Types.ObjectId.isValid(userId)) return null;
  const u = await safe(User.findById(userId).select('name email companyName balance textingCompanyMode isActive').lean(), null);
  if (!u) return null;
  return { id: String(u._id), name: u.name, email: u.email, company_name: u.companyName || '', balance: u.balance ?? 0, texting_company_mode: u.textingCompanyMode || null };
}

// Today's numbers for one campaign (tests left out).
async function todayNumbers(c, since, by) {
  const cc = enc(c);
  const [first, replies, appts] = await Promise.all([
    safe(lfdb.count(`enrollments?campaign_code=eq.${cc}&is_test=is.false&first_texted_at=gte.${enc(since)}&select=id`, by), null),
    safe(lfdb.count(`messages?campaign_code=eq.${cc}&is_test=is.false&direction=eq.in&sent_at=gte.${enc(since)}&select=id`, by), null),
    safe(lfdb.count(`appointments?select=id,enrollments!inner(campaign_code)&enrollments.campaign_code=eq.${cc}&is_test=is.false&created_at=gte.${enc(since)}`, by), null),
  ]);
  return { first_texts: first, replies, appointments: appts };
}

// ── Overview ──
const overview = wrapAsync(async (req, res) => {
  const by = who(req);
  const since = etDayStart();
  const [dbCampaigns, inv, buyersDb] = await Promise.all([
    lfdb.select('campaigns?select=campaign_code,name,kind,product_key,buyer_id,is_on,off_reason,test_mode,provider,from_number,filter_set_id,geo_mode,geo_states,geo_zips,daily_cap,legacy_campaign_id,updated_at&order=name', by),
    safe(lfdb.select(`campaign_inventory_daily?select=campaign_code,snapshot_date,unused_available,days_left_at_cap&snapshot_date=gte.${new Date(Date.now() - 3 * 864e5).toISOString().slice(0, 10)}&order=snapshot_date.desc`, by), []),
    safe(lfdb.select('buyers?select=id,lf_user_id,name', by), []),
  ]);
  const invBy = {};
  for (const r of inv) if (!invBy[r.campaign_code]) invBy[r.campaign_code] = r;
  const buyerById = Object.fromEntries(buyersDb.map((b) => [b.id, b]));

  // Website campaigns (not archived)
  const web = await Campaign.find({ isArchived: { $ne: true } }).select('campaign_id user_id name status lead_type bid_price boberdoo_filter_set_id geography.state').lean();
  const allStateIds = [...new Set(web.flatMap((w) => (w.geography?.state || []).map(String)))];
  const st = await safe(State.find({ _id: { $in: allStateIds } }).select('abbreviation name').lean(), []);
  const stName = Object.fromEntries(st.map((s) => [String(s._id), s.abbreviation || s.name]));
  const webByCode = Object.fromEntries(web.map((w) => [w.campaign_id, w]));
  const userIds = [...new Set(web.map((w) => String(w.user_id)))];
  const users = await User.find({ _id: { $in: userIds } }).select('name email companyName balance').lean();
  const userById = Object.fromEntries(users.map((u) => [String(u._id), u]));

  const rowFor = async (c) => {
    const w = webByCode[c.campaign_code];
    const [missing, today] = await Promise.all([
      safe(lfdb.rpc('campaign_missing_fields', { p_campaign: c.campaign_code }, by), []),
      todayNumbers(c.campaign_code, since, by),
    ]);
    return {
      campaign_code: c.campaign_code, name: w?.name || c.name, kind: c.kind, in_texting: true, product: c.product_key,
      filter_set_id: c.filter_set_id, area: c.geo_mode === 'zip' ? `${(c.geo_zips || []).length} ZIP codes` : (c.geo_states || []).join(', '),
      is_on: c.is_on, off_reason: c.off_reason, test_mode: c.test_mode, provider: c.provider, from_number: c.from_number,
      missing: missing || [], today: { ...today, cap: c.daily_cap }, data_left: invBy[c.campaign_code]?.unused_available ?? null,
      website_status: w?.status || null, legacy: c.legacy_campaign_id,
      buyer_user_id: w ? String(w.user_id) : (buyerById[c.buyer_id]?.lf_user_id || null),
    };
  };
  const texting = await Promise.all(dbCampaigns.map(rowFor));
  const inDb = new Set(dbCampaigns.map((c) => c.campaign_code));

  // Website campaigns that the texting system doesn't run (leads only).
  const leadsOnly = web.filter((w) => w.campaign_id && !inDb.has(w.campaign_id)).map((w) => ({
    campaign_code: w.campaign_id, name: w.name, kind: 'website', in_texting: false, product: w.lead_type,
    filter_set_id: w.boberdoo_filter_set_id || null, area: (w.geography?.state || []).map((s) => stName[String(s)]).filter(Boolean).join(', '),
    is_on: null, website_status: w.status, buyer_user_id: String(w.user_id), missing: [], today: null, data_left: null,
  }));

  const house = texting.filter((r) => r.kind === 'house');
  const buyerRows = [...texting.filter((r) => r.kind !== 'house'), ...leadsOnly];
  const groups = {};
  for (const r of buyerRows) {
    const k = r.buyer_user_id || 'none';
    const u = userById[k];
    if (!groups[k]) groups[k] = { user_id: k === 'none' ? null : k, name: u ? (u.companyName ? `${u.companyName} (${u.name})` : u.name) : 'No buyer linked', email: u?.email || null, balance: u?.balance ?? null, campaigns: [] };
    groups[k].campaigns.push(r);
  }

  // Buyers below zero: anyone we've sent leads to with a negative balance.
  const below = users.filter((u) => (u.balance ?? 0) < 0);
  const belowZero = await Promise.all(below.map(async (u) => {
    const [unpaid, last] = await Promise.all([
      Lead.aggregate([{ $match: { user_id: u._id, payment_status: { $in: ['pending', 'failed'] } } }, { $group: { _id: null, n: { $sum: 1 }, amt: { $sum: '$lead_cost' } } }]),
      Lead.findOne({ user_id: u._id }).sort({ createdAt: -1 }).select('createdAt').lean(),
    ]);
    return {
      user_id: String(u._id), name: u.companyName ? `${u.companyName} (${u.name})` : u.name, balance: u.balance,
      unpaid_leads: unpaid[0]?.n || 0, unpaid_amount: unpaid[0]?.amt || 0,
      campaigns: web.filter((w) => String(w.user_id) === String(u._id)).map((w) => w.name), last_lead_at: last?.createdAt || null,
    };
  }));

  send(res, { since, belowZero, house, buyers: Object.values(groups).sort((a, b) => String(a.name).localeCompare(String(b.name))) });
});

// Appointments today. filter: all | ai | caller | setter.
const appointmentsToday = wrapAsync(async (req, res) => {
  const by = who(req);
  const since = etDayStart();
  const map = { ai: 'AI', caller: 'caller', setter: 'George' };
  const f = map[req.query.filter] ? `&booked_by=eq.${map[req.query.filter]}` : '';
  const rows = await lfdb.select(`appointments?select=id,start_at,timezone,status,booked_by,booked_by_user,calendar,lf_lead_id,close_lead_id,created_at,homeowners(first_name,last_name,city,state),enrollments(campaign_code)&is_test=is.false&created_at=gte.${enc(since)}${f}&order=created_at.desc&limit=200`, by);
  send(res, { rows });
});

// ── One campaign ──
async function loadCampaign(c, by) {
  const [row] = await lfdb.select(`campaigns?campaign_code=eq.${enc(c)}&select=*`, by);
  if (!row) throw new ErrorHandler(404, 'Campaign not found in the texting database');
  return row;
}

const detail = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const row = await loadCampaign(c, by);
  const w = await safe(Campaign.findOne({ campaign_id: c }).lean(), null);
  const states = w ? await stateNames(w.geography?.state) : [];
  const [buyerDb] = row.buyer_id ? await safe(lfdb.select(`buyers?id=eq.${row.buyer_id}&select=*`, by), []) : [];
  const buyer = await buyerInfo(w ? String(w.user_id) : buyerDb?.lf_user_id);
  // A calendar connected on the website (campaign Delivery tab) fills this campaign's booking if it isn't there yet.
  let calendar = await safe(calendarConnect.status(c, by), null);
  if (calendar && calendar.status === 'connected') {
    const [cur] = row.booking_setting_id ? await safe(lfdb.select(`booking_settings?id=eq.${row.booking_setting_id}&select=google_calendar,calendly_url`, by), []) : [];
    if (await safe(calendarConnect.syncBooking(c, cur || null, by), false)) Object.assign(row, await loadCampaign(c, by));
  }
  const [missing, checklist, plan, companyName, lists, allLists, booking, scripts, sheets, company, inv, onoff] = await Promise.all([
    safe(lfdb.rpc('campaign_missing_fields', { p_campaign: c }, by), []),
    safe(lfdb.rpc('campaign_checklist', { p_campaign: c }, by), []),
    safe(lfdb.rpc('campaign_batch_plan', { p_campaign: c }, by), null),
    safe(lfdb.rpc('campaign_company_name', { p_campaign: c }, by), null),
    safe(lfdb.select(`campaign_lists?campaign_code=eq.${enc(c)}&select=list_id,is_on,priority,lists(name,status,data_type)&order=priority`, by), []),
    safe(lfdb.select('lists?select=id,name,status,data_type&order=name', by), []),
    row.booking_setting_id ? safe(lfdb.select(`booking_settings?id=eq.${row.booking_setting_id}&select=*`, by), []) : [],
    safe(lfdb.select(`scripts?select=id,name,version,status,product_key&order=name,version.desc`, by), []),
    safe(lfdb.select(`knowledge_sheets?select=id,name,product_key&order=name`, by), []),
    row.company_id ? safe(lfdb.select(`companies?id=eq.${row.company_id}&select=id,name`, by), []) : [],
    safe(lfdb.select(`campaign_inventory_daily?campaign_code=eq.${enc(c)}&order=snapshot_date.desc&limit=1`, by), []),
    safe(lfdb.select(`change_log?table_name=eq.campaigns&row_key=eq.${enc(c)}&order=at.desc&limit=200&select=at,who,old_values,new_values`, by), []),
  ]);
  // Last upload per list for "Data to use".
  const listIds = lists.map((l) => l.list_id);
  const uploads = listIds.length ? await safe(lfdb.select(`uploads?list_id=in.(${listIds.join(',')})&status=eq.live&select=list_id,received_at&order=received_at.desc`, by), []) : [];
  const lastUpload = {};
  for (const u of uploads) if (!lastUpload[u.list_id]) lastUpload[u.list_id] = u.received_at;
  const onOffHistory = onoff.filter((x) => x.new_values && ('is_on' in x.new_values || 'off_reason' in x.new_values))
    .map((x) => ({ at: x.at, who: x.who, is_on: x.new_values.is_on, off_reason: x.new_values.off_reason ?? null })).slice(0, 20);
  send(res, {
    campaign: row, website: websiteSummary(w, states), buyer, missing: missing || [], checklist: checklist || [], plan,
    company: { mode: row.company_mode, ai_name: companyName, company: company[0] || null, website_mode: w?.texting_company_mode || buyer?.texting_company_mode || null, website_name: (w?.texting_company_mode === 'custom' ? w.texting_company_name : '') || buyer?.company_name || '' },
    lists: lists.map((l) => ({ ...l, last_upload: lastUpload[l.list_id] || null })), allLists, booking: booking[0] || null,
    scripts, sheets, inventory: inv[0] || null, onOffHistory, calendar,
  });
});

// Setup fields Campaign Control may change. Everything about who it's for comes from the website and is never edited here.
const SETUP_FIELDS = {
  provider: (v) => (v === '' || v == null ? null : ['sendivo', 'notifyre'].includes(v) ? v : bad('Provider')),
  from_number: (v) => (v === '' || v == null ? null : String(v)),
  provider_number_id: (v) => (v === '' || v == null ? null : String(v)),
  first_text: (v) => (v === '' || v == null ? null : String(v)),
  followup_text: (v) => (v === '' || v == null ? null : String(v)),
  timezone: (v) => (v ? String(v) : bad('Time zone')),
  daily_cap: (v) => { const n = Number(v); return Number.isInteger(n) && n >= 0 ? n : bad('Daily total'); },
  send_start: (v) => (v === '' || v == null ? null : time(v)),
  send_end: (v) => (v === '' || v == null ? null : time(v)),
  batch_gap_minutes: (v) => (v === '' || v == null ? null : Number(v)),
  sunday_refresh: (v) => !!v,
  refresh_time: (v) => (v === '' || v == null ? null : time(v)),
  script_id: (v) => (v === '' || v == null ? null : Number(v)),
  knowledge_sheet_id: (v) => (v === '' || v == null ? null : Number(v)),
  is_appointments: (v) => !!v,
  ai_appointments_on: (v) => !!v,
  close_lead_source: (v) => (v === '' || v == null ? null : String(v)),
  test_mode: (v) => !!v,
  utilities_include: (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter(Boolean),
  utilities_exclude: (v) => (Array.isArray(v) ? v : String(v || '').split(',')).map((x) => String(x).trim()).filter(Boolean),
  send_days: null, // handled below (send_windows days)
};
function bad(f) { throw new ErrorHandler(400, `${f} is not valid`); }
function time(v) { const s = String(v).trim(); if (!/^\d{1,2}:\d{2}$/.test(s)) bad('Time'); return s; }

const saveSetup = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const row = await loadCampaign(c, by);
  const body = req.body || {};
  const patch = {};
  for (const [f, fn] of Object.entries(SETUP_FIELDS)) if (fn && Object.prototype.hasOwnProperty.call(body, f)) patch[f] = fn(body[f]);
  if (body.send_days) {
    const days = String(body.send_days);
    if (!/^[A-Za-z, -]{3,40}$/.test(days)) bad('Days');
    const times = row.send_windows?.[0]?.times || [];
    patch.send_windows = [{ days, times }];
  }
  if (patch.from_number) {
    const used = await lfdb.select(`campaigns?from_number=eq.${enc(patch.from_number)}&campaign_code=neq.${enc(c)}&select=campaign_code,name`, by);
    if (used.length) throw new ErrorHandler(400, `That number is already used by ${used[0].name}. Each campaign needs its own number.`);
  }
  if (!Object.keys(patch).length) throw new ErrorHandler(400, 'Nothing to save');
  const [saved] = await lfdb.update(`campaigns?campaign_code=eq.${enc(c)}`, patch, by);
  send(res, { campaign: saved }, 'Saved');
});

// On / off. The database refuses "on" with the list of what's missing.
const setOnOff = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const on = !!req.body?.on;
  const reason = on ? null : String(req.body?.reason || `Turned off by ${by}`).slice(0, 200);
  try {
    const [saved] = await lfdb.update(`campaigns?campaign_code=eq.${enc(c)}`, { is_on: on, off_reason: reason }, by);
    send(res, { campaign: saved }, on ? 'Campaign is on' : 'Campaign is off');
  } catch (e) {
    const missing = await safe(lfdb.rpc('campaign_missing_fields', { p_campaign: c }, by), []);
    res.status(400).json({ error: true, message: e.message, missing });
  }
});

// Approve the generic company name the AI will use (buyer chose Generic on the website).
const approveGeneric = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const name = String(req.body?.name || '').trim();
  if (name.length < 2 || name.length > 60 || /https?:|www\.|\.com\b|\d{3}/i.test(name)) throw new ErrorHandler(400, 'Use a plain company name only — no website, phone or address.');
  const [saved] = await lfdb.update(`campaigns?campaign_code=eq.${enc(c)}`, { generic_company_name: name, generic_name_approved_at: new Date().toISOString(), generic_name_approved_by: by }, by);
  send(res, { campaign: saved }, 'Generic name approved');
});

// Lists this campaign texts.
const setList = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const listId = Number(req.body?.list_id);
  if (!Number.isInteger(listId) || listId <= 0) throw new ErrorHandler(400, 'Pick a list');
  if (req.body?.remove) {
    await lfdb.remove(`campaign_lists?campaign_code=eq.${enc(c)}&list_id=eq.${listId}`, by);
    return send(res, {}, 'List removed');
  }
  const row = { campaign_code: c, list_id: listId, is_on: req.body?.is_on !== false, priority: Number(req.body?.priority) || 1 };
  await lfdb.insert('campaign_lists', [row], by, { upsertOn: 'campaign_code,list_id', returning: false });
  send(res, {}, 'List saved');
});

// Numbers in the Sendivo account. The key stays on the server (SENDIVO_API_KEY).
const sendivoNumbers = wrapAsync(async (req, res) => {
  const by = who(req);
  const key = process.env.SENDIVO_API_KEY;
  if (!key) throw new ErrorHandler(503, 'The Sendivo key is not set on the server yet (SENDIVO_API_KEY in the backend .env).');
  const r = await fetch('https://app.sendivo.io/api/v1/phone-numbers', { headers: { Authorization: `Bearer ${key}`, Accept: 'application/json' } });
  if (!r.ok) throw new ErrorHandler(502, `Sendivo answered ${r.status}`);
  const j = await r.json();
  const used = await lfdb.select('campaigns?from_number=not.is.null&select=campaign_code,name,from_number', by);
  const usedBy = Object.fromEntries(used.map((u) => [u.from_number, u]));
  const numbers = (j.data || []).map((n) => {
    const p = '+1' + String(n.phone_number || '').replace(/\D/g, '').slice(-10);
    return { id: String(n.id), phone: p, friendly_name: n.friendly_name || '', status: n.number_status, messaging_status: n.messaging_status, sendivo_campaign: n.campaign?.name || null, used_by: usedBy[p] ? { campaign_code: usedBy[p].campaign_code, name: usedBy[p].name } : null };
  });
  send(res, { numbers });
});

// ── Booking: one per campaign ──
const BOOKING_FIELDS = ['meeting_mode', 'booking_type', 'google_calendar', 'calendly_url', 'slot_minutes', 'timezone', 'booking_hours', 'close_first', 'post_to_buyer', 'post_to_pe_crm', 'no_answer_to', 'notes', 'buyer_id', 'is_active'];
const saveBooking = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const row = await loadCampaign(c, by);
  const b = req.body || {};
  const patch = {};
  for (const f of BOOKING_FIELDS) if (Object.prototype.hasOwnProperty.call(b, f)) patch[f] = b[f] === '' ? null : b[f];
  if (patch.booking_type && !['handoff', 'buyer_direct', 'tech_visit'].includes(patch.booking_type)) bad('Booking type');
  // How the buyer meets homeowners (Dec 26 2026): in person only (e.g. Scott), phone only (e.g. REA), or either.
  if ('meeting_mode' in patch) { if (!['in_person', 'phone', 'either'].includes(patch.meeting_mode || '')) bad('How the buyer meets'); }
  {
    const [cur] = row.booking_setting_id ? await lfdb.select(`booking_settings?id=eq.${row.booking_setting_id}&select=meeting_mode,booking_type`, by) : [];
    const mode = patch.meeting_mode || cur?.meeting_mode || 'either';
    const type = patch.booking_type || cur?.booking_type;
    if (mode === 'phone' && type === 'tech_visit') throw new ErrorHandler(400, 'This buyer only meets by phone, so the booking type cannot be an in-home visit');
    if (mode === 'in_person' && type === 'buyer_direct') throw new ErrorHandler(400, 'This buyer only meets in person, so the booking type cannot be a call on the buyer\'s calendar');
  }
  if (patch.slot_minutes != null) { patch.slot_minutes = Number(patch.slot_minutes); if (!(patch.slot_minutes >= 10 && patch.slot_minutes <= 240)) bad('Appointment length'); }
  if (patch.booking_hours && typeof patch.booking_hours !== 'object') bad('Hours');
  for (const f of ['close_first', 'post_to_buyer', 'post_to_pe_crm', 'is_active']) if (f in patch) patch[f] = !!patch[f];
  let id = row.booking_setting_id;
  if (id) {
    const shared = await lfdb.select(`campaigns?booking_setting_id=eq.${id}&campaign_code=neq.${enc(c)}&select=campaign_code`, by);
    if (shared.length) id = null; // shared with another campaign: give this one its own copy
  }
  let saved;
  if (id) {
    [saved] = await lfdb.update(`booking_settings?id=eq.${id}`, patch, by);
  } else {
    const base = row.booking_setting_id ? (await lfdb.select(`booking_settings?id=eq.${row.booking_setting_id}&select=*`, by))[0] || {} : {};
    const copy = {};
    for (const f of BOOKING_FIELDS) if (base[f] !== undefined) copy[f] = base[f];
    [saved] = await lfdb.insert('booking_settings', [{ ...copy, ...patch, name: `${row.name} booking (${c})` }], by);
    await lfdb.update(`campaigns?campaign_code=eq.${enc(c)}`, { booking_setting_id: saved.id }, by);
  }
  send(res, { booking: saved }, 'Booking saved');
});

// ── Test ──
const testView = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const [phones, msgs, row] = await Promise.all([
    lfdb.select('test_numbers?select=*&order=name', by),
    lfdb.select(`messages?campaign_code=eq.${enc(c)}&is_test=is.true&select=id,enrollment_id,direction,body,status,ai_reading,confidence,needs_human,sent_at,to_number,from_number,enrollments(stage,homeowners(phone))&order=id.desc&limit=200`, by),
    loadCampaign(c, by),
  ]);
  const tests = await safe(lfdb.select(`change_log?table_name=eq.campaigns&row_key=eq.${enc(c)}&order=at.desc&limit=200&select=at,who,new_values`, by), []);
  const passes = tests.filter((t) => t.new_values && t.new_values.test_passed_at).map((t) => ({ at: t.at, who: t.new_values.test_passed_by || t.who }));
  const fp = await safe(lfdb.rpc('campaign_missing_fields', { p_campaign: c }, by), []);
  send(res, { phones, messages: msgs.reverse(), test_passed_at: row.test_passed_at, test_passed_by: row.test_passed_by, new_test_needed: (fp || []).some((m) => /^A (passed|new) test/.test(m)), passes, test_mode: row.test_mode });
});
const testAction = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const act = req.params.action;
  const phone = String(req.body?.phone || '').trim();
  if (act === 'start') { const id = await lfdb.rpc('test_start', { p_campaign: c, p_phone: phone }, by); return send(res, { enrollment_id: id }, 'Test started. The first text goes out on the next LF – Outbound run.'); }
  if (act === 'reset') { await lfdb.rpc('test_reset', { p_phone: phone }, by); return send(res, {}, 'Test phone cleared'); }
  if (act === 'pass') { await lfdb.rpc('test_pass', { p_campaign: c, p_by: by }, by); return send(res, {}, 'Test marked passed'); }
  throw new ErrorHandler(404, 'Unknown test action');
});

// ── Conversations (needs review) ──
const conversations = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const status = ['open', 'good', 'fixed', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
  const rows = await lfdb.select(`review_items?campaign_code=eq.${enc(c)}&status=eq.${status}&select=*,messages(confidence,ai_reading,enrollments(stage,homeowners(first_name,last_name)))&order=created_at.desc&limit=100`, by);
  send(res, { rows });
});
const thread = wrapAsync(async (req, res) => {
  const by = who(req);
  const id = Number(req.params.enrollment);
  if (!Number.isInteger(id) || id <= 0) bad('Conversation');
  const rows = await lfdb.select(`messages?enrollment_id=eq.${id}&select=id,direction,body,status,ai_reading,confidence,sent_at&order=id`, by);
  send(res, { rows });
});

// ── Activity & costs (tests left out) ──
const KIND_LABELS = ['First texts', 'Follow-ups', 'Sunday refresh', 'AI replies'];
const activity = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const from = new Date(req.query.from); const to = new Date(req.query.to);
  if (isNaN(from) || isNaN(to) || to <= from) bad('Date range');
  if (to - from > 370 * 864e5) throw new ErrorHandler(400, 'Pick a range of a year or less');
  const row = await loadCampaign(c, by);
  const cc = enc(c);
  const rng = `sent_at=gte.${enc(from.toISOString())}&sent_at=lt.${enc(to.toISOString())}`;
  const base = `messages?campaign_code=eq.${cc}&is_test=is.false&direction=eq.out&${rng}&select=id`;
  const ft = row.first_text ? `&body=eq.${enc(row.first_text)}` : '&id=eq.0';
  const fu = row.followup_text ? `&or=(body.eq.${enc('"' + row.followup_text.replace(/"/g, '\\"') + '"')},body.like.${enc('Hey, just following up*')})` : `&body=like.${enc('Hey, just following up*')}`;
  const kinds = {
    'First texts': `${base}&agent_id=is.null${ft}`,
    'Follow-ups': `${base}&agent_id=is.null${fu}`,
    'AI replies': `${base}&agent_id=not.is.null`,
    'All ours (no AI)': `${base}&agent_id=is.null`,
  };
  const statuses = { tried: '', refused: '&status=eq.failed', accepted: '&status=in.(sent,delivered,undeliverable)', delivered: '&status=eq.delivered', undeliverable: '&status=eq.undeliverable', pending: '&status=in.(queued,sent)' };
  const counts = {};
  await Promise.all(Object.entries(kinds).flatMap(([k, q]) => Object.entries(statuses).map(async ([s, sq]) => {
    (counts[k] ||= {})[s] = await safe(lfdb.count(q + sq, by), null);
  })));
  // Sunday refresh = our non-AI texts that are neither first texts nor follow-ups.
  counts['Sunday refresh'] = {};
  for (const s of Object.keys(statuses)) {
    const all = counts['All ours (no AI)'][s]; const a = counts['First texts'][s]; const b = counts['Follow-ups'][s];
    counts['Sunday refresh'][s] = all == null || a == null || b == null ? null : Math.max(0, all - a - b);
  }
  const er = `${enc(from.toISOString())}`; const et = `${enc(to.toISOString())}`;
  const [firstSent, replied, appts, toClose, optedOut, events, aiRows] = await Promise.all([
    safe(lfdb.count(`enrollments?campaign_code=eq.${cc}&is_test=is.false&first_texted_at=gte.${er}&first_texted_at=lt.${et}&select=id`, by), null),
    safe(lfdb.count(`enrollments?campaign_code=eq.${cc}&is_test=is.false&first_reply_at=gte.${er}&first_reply_at=lt.${et}&select=id`, by), null),
    safe(lfdb.count(`appointments?select=id,enrollments!inner(campaign_code)&enrollments.campaign_code=eq.${cc}&is_test=is.false&created_at=gte.${er}&created_at=lt.${et}`, by), null),
    safe(lfdb.count(`events?campaign_code=eq.${cc}&type=eq.sent_to_close&at=gte.${er}&at=lt.${et}&select=id`, by), null),
    safe(lfdb.count(`homeowners?select=id,enrollments!inner(campaign_code,is_test)&enrollments.campaign_code=eq.${cc}&enrollments.is_test=is.false&opted_out_at=gte.${er}&opted_out_at=lt.${et}`, by), null),
    safe(lfdb.select(`events?campaign_code=eq.${cc}&at=gte.${er}&at=lt.${et}&select=at,type,detail,actor,enrollments(is_test,homeowners(first_name,last_name))&order=at.desc&limit=40`, by), []),
    safe(lfdb.select(`messages?campaign_code=eq.${cc}&is_test=is.false&agent_id=not.is.null&${rng}&select=tokens_in,tokens_out&limit=10000`, by), []),
  ]);
  const tokensIn = aiRows.reduce((s, m) => s + (m.tokens_in || 0), 0);
  const tokensOut = aiRows.reduce((s, m) => s + (m.tokens_out || 0), 0);
  const rateIn = Number(process.env.LF_AI_COST_PER_1K_IN || 0); const rateOut = Number(process.env.LF_AI_COST_PER_1K_OUT || 0);
  const aiCost = rateIn || rateOut ? (tokensIn / 1000) * rateIn + (tokensOut / 1000) * rateOut : null;
  const dataRate = Number(process.env.LF_DATA_COST_PER_RECORD || 0);

  // Text cost from Sendivo's own billing per message (this campaign's number; test phones left out).
  let text = { segments: null, cost: null, note: null };
  if (row.provider === 'sendivo' && row.from_number && process.env.SENDIVO_API_KEY) {
    try {
      const tests = new Set((await lfdb.select('test_numbers?select=phone', by)).map((t) => t.phone));
      let segs = 0; let cost = 0; let pulls = 0;
      for (let d = new Date(from); d < to && pulls < 60; d = new Date(d.getTime() + 7 * 864e5)) {
        const end = new Date(Math.min(d.getTime() + 6 * 864e5, to.getTime() - 1));
        for (let page = 1; page <= 20; page++) {
          pulls++;
          const u = `https://app.sendivo.io/api/v1/sms/logs?start_date=${d.toISOString().slice(0, 10)}&end_date=${end.toISOString().slice(0, 10)}&page=${page}&per_page=1000`;
          const r = await fetch(u, { headers: { Authorization: `Bearer ${process.env.SENDIVO_API_KEY}`, Accept: 'application/json' } });
          if (!r.ok) throw new Error(`Sendivo ${r.status}`);
          const j = await r.json();
          for (const l of j.data?.logs || []) {
            const fromN = '+1' + String(l.from_number || '').replace(/\D/g, '').slice(-10);
            const toN = '+1' + String(l.to_number || '').replace(/\D/g, '').slice(-10);
            const t = new Date(l.created_at);
            if (fromN !== row.from_number || tests.has(toN) || t < from || t >= to) continue;
            segs += Number(l.segments || 1); cost += Number(l.price_per_message || 0);
          }
          if (!j.data?.pagination?.has_more) break;
        }
      }
      text = { segments: segs, cost: Math.round(cost * 10000) / 10000, note: null };
    } catch (e) { text.note = `Sendivo billing not read: ${e.message}`; }
  } else if (row.provider === 'sendivo' && !process.env.SENDIVO_API_KEY) text.note = 'Sendivo key not set on the server yet';
  else if (row.provider !== 'sendivo') text.note = 'Text costs are read from Sendivo only';

  const totals = { first_texts: firstSent, cap: row.daily_cap, replied, appointments: appts, sent_to_close: toClose, opted_out: optedOut };
  const costs = {
    text, ai: { tokens_in: tokensIn, tokens_out: tokensOut, cost: aiCost },
    data: { records: firstSent, cost: dataRate && firstSent != null ? firstSent * dataRate : null },
  };
  const parts = [costs.text.cost, costs.ai.cost, costs.data.cost].filter((x) => x != null);
  costs.total = parts.length ? parts.reduce((a, b) => a + b, 0) : null;
  send(res, {
    totals, texts: KIND_LABELS.map((k) => ({ kind: k, ...counts[k] })), costs,
    events: events.filter((e) => !e.enrollments?.is_test),
  });
});

// ── Change history ──
const history = wrapAsync(async (req, res) => {
  const by = who(req);
  const c = code(req);
  const row = await loadCampaign(c, by);
  const parts = [`and(table_name.eq.campaigns,row_key.eq.${c})`, `and(table_name.eq.campaign_lists,row_key.like.${c}/*)`];
  if (row.booking_setting_id) parts.push(`and(table_name.eq.booking_settings,row_key.eq.${row.booking_setting_id})`);
  const rows = await lfdb.select(`change_log?or=(${enc(parts.join(','))})&select=*&order=at.desc&limit=300`, by);
  send(res, { rows });
});

module.exports = { overview, appointmentsToday, detail, saveSetup, setOnOff, approveGeneric, setList, sendivoNumbers, saveBooking, testView, testAction, conversations, thread, activity, history, etDayStart };
