// Admin, Knowledge Base, Homeowners and Lists pages — read and edit the NEW Lead Fusion database.
// Only the tables and fields listed in RESOURCES can be touched from the website. Every write carries the
// admin's name (X-Changed-By) so the database change log records who did it.
const { wrapAsync } = require('../utils/wrap-async');
const { ErrorHandler } = require('../utils/error-handler');
const lfdb = require('../services/lfdb.service');

const who = (req) => req.user?.name || req.user?.email || 'admin';
const enc = encodeURIComponent;
const send = (res, data, message = '') => res.json({ ...data, message });

// type: text | int | bool | date | array (text[]) | json
// list: PostgREST select; filters: allowed query filters (eq unless noted); key: primary key fields.
const RESOURCES = {
  // ── Admin ──
  test_numbers: {
    key: ['phone'], select: '*', order: 'name',
    fields: { phone: 'text', name: 'text', street: 'text', city: 'text', state: 'text', zip: 'text' },
    create: true, edit: true, del: true,
  },
  products: {
    key: ['key'], select: '*', order: 'name',
    fields: { key: 'text', name: 'text', is_active: 'bool' }, createOnly: ['key'],
    create: true, edit: true,
  },
  change_log: {
    key: ['id'], select: '*', order: 'id.desc',
    filters: { table_name: 'eq', who: 'ilike', row_key: 'eq' },
  },
  // ── Knowledge Base ──
  knowledge_items: {
    key: ['id'], select: '*', order: 'topic,version.desc',
    filters: { status: 'eq', scope: 'eq', kind: 'eq', product_key: 'eq', state: 'eq', campaign_code: 'eq', topic: 'ilike' },
    fields: { scope: 'text', product_key: 'text', state: 'text', campaign_code: 'text', kind: 'text', topic: 'text', examples: 'array', content: 'text', overrides_key: 'text' },
    create: true, edit: true, editOnlyWhere: 'status=eq.draft', del: true, delOnlyWhere: 'status=eq.draft',
    onCreate: (row, by) => ({ ...row, status: 'draft', created_by: by }),
  },
  review_items: {
    key: ['id'], select: '*', order: 'created_at.desc',
    filters: { status: 'eq', reason: 'eq', campaign_code: 'eq' },
  },
  knowledge_sheets: {
    key: ['id'], select: '*', order: 'name',
    filters: { product_key: 'eq' },
    fields: { name: 'text', utility: 'text', product_key: 'text', content: 'text', prohibited_claims: 'text' },
    create: true, edit: true,
  },
  scripts: {
    key: ['id'], select: '*', order: 'name,version.desc',
    filters: { product_key: 'eq', status: 'eq' },
    fields: { persona_name: 'text', company_name: 'text', tone: 'text' },
    edit: true,
  },
  agents: {
    key: ['id'], select: '*', order: 'product_key,role,stage,version.desc',
    filters: { product_key: 'eq', role: 'eq', status: 'eq', campaign_code: 'eq' },
  },
  state_incentives: {
    key: ['state', 'product_key'], select: '*', order: 'state,product_key',
    filters: { state: 'eq', product_key: 'eq' },
    fields: { state: 'text', product_key: 'text', state_money: 'text', federal_money: 'text', advisor_note: 'text', source_url: 'text', checked_at: 'date' },
    createOnly: ['state', 'product_key'], create: true, edit: true,
  },
  utilities: {
    key: ['id'], select: '*', order: 'state,name',
    filters: { state: 'eq', name: 'ilike' },
    fields: { state: 'text', name: 'text', aliases: 'array' },
    create: true, edit: true,
  },
  utility_incentives: {
    key: ['utility_id', 'product_key'], select: '*,utilities(state,name)', order: 'utility_id,product_key',
    filters: { product_key: 'eq', status: 'eq', utility_id: 'eq' },
    fields: { utility_id: 'int', product_key: 'text', status: 'text', advisor_note: 'text', source_url: 'text', checked_at: 'date' },
    createOnly: ['utility_id', 'product_key'], create: true, edit: true,
  },
  knowledge_trends_daily: {
    key: ['day', 'campaign_code', 'metric', 'label'], select: '*', order: 'day.desc,metric,n.desc',
    filters: { campaign_code: 'eq', metric: 'eq', day: 'gte' },
  },
  campaigns_brief: {
    table: 'campaigns', key: ['campaign_code'], select: 'campaign_code,name,product_key,geo_states,is_on', order: 'name',
  },
  // ── Homeowners ──
  homeowners: {
    key: ['id'], select: 'id,phone,first_name,last_name,email,street,city,county,state,zip,utility,dnc,opted_out_at,is_test,created_at,updated_at', order: 'id.desc',
    filters: { state: 'eq', zip: 'eq', dnc: 'eq', is_test: 'eq' },
    fields: { first_name: 'text', last_name: 'text', email: 'text', street: 'text', city: 'text', county: 'text', state: 'text', zip: 'text', utility: 'text', dnc: 'bool' },
    edit: true, maxLimit: 100,
  },
  // ── Lists ──
  suppliers: {
    key: ['id'], select: '*', order: 'name',
    fields: { name: 'text', billing_type: 'text', is_active: 'bool' },
    create: true, edit: true,
  },
  lists: {
    key: ['id'], select: '*,suppliers(name)', order: 'name',
    filters: { supplier_id: 'eq', status: 'eq', data_type: 'eq' },
    fields: { name: 'text', supplier_id: 'int', product_key: 'text', data_type: 'text', status: 'text' },
    create: true, edit: true,
  },
  supplier_formats: {
    key: ['id'], select: '*,suppliers(name)', order: 'supplier_id,name',
    filters: { supplier_id: 'eq' },
    del: true,
  },
  uploads_brief: {
    table: 'uploads', key: ['id'], select: 'id,list_id,name,file_name,status,received_at,uploaded_by,rows_in,rows_loaded,rows_new', order: 'id.desc',
    filters: { list_id: 'eq', status: 'eq' },
  },
  campaign_lists: {
    key: ['campaign_code', 'list_id'], select: '*,campaigns(name,is_on)', order: 'campaign_code',
    filters: { list_id: 'eq', campaign_code: 'eq' },
  },
};

function res_(name) {
  const r = RESOURCES[name];
  if (!r) throw new ErrorHandler(404, 'Unknown section');
  return { ...r, table: r.table || name };
}

function cast(type, v) {
  if (v === undefined) return undefined;
  if (v === null || v === '') return type === 'array' ? [] : null;
  switch (type) {
    case 'int': { const n = Number(v); if (!Number.isInteger(n)) throw new ErrorHandler(400, `"${v}" is not a whole number`); return n; }
    case 'bool': return v === true || v === 'true' || v === 1 || v === '1';
    case 'date': { const s = String(v).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new ErrorHandler(400, `"${v}" is not a date (YYYY-MM-DD)`); return s; }
    case 'array': return (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean);
    case 'json': return typeof v === 'string' ? JSON.parse(v) : v;
    default: return String(v).trim();
  }
}

// Only listed fields; createOnly fields are dropped on edit.
function clean(r, body, { creating }) {
  const out = {};
  for (const [f, t] of Object.entries(r.fields || {})) {
    if (!creating && (r.createOnly || []).includes(f)) continue;
    if (body && Object.prototype.hasOwnProperty.call(body, f)) out[f] = cast(t, body[f]);
  }
  if (!Object.keys(out).length) throw new ErrorHandler(400, 'Nothing to save');
  return out;
}

function keyWhere(r, key) {
  if (!key || typeof key !== 'object') throw new ErrorHandler(400, 'Which row?');
  return r.key.map((k) => {
    if (key[k] === undefined || key[k] === null || key[k] === '') throw new ErrorHandler(400, `Missing ${k}`);
    return `${k}=eq.${enc(key[k])}`;
  }).join('&');
}

// GET /:resource?limit&offset&<filter>=value
const list = wrapAsync(async (req, res) => {
  const r = res_(req.params.resource);
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), r.maxLimit || 500);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const q = [`select=${r.select}`, `order=${r.order}`, `limit=${limit + 1}`, `offset=${offset}`];
  for (const [f, op] of Object.entries(r.filters || {})) {
    const v = req.query[f];
    if (v === undefined || v === '') continue;
    q.push(op === 'ilike' ? `${f}=ilike.${enc(`*${String(v).replace(/[*%,()]/g, ' ')}*`)}` : `${f}=${op}.${enc(v)}`);
  }
  const rows = await lfdb.select(`${r.table}?${q.join('&')}`, who(req));
  send(res, { rows: rows.slice(0, limit), more: rows.length > limit, limit, offset });
});

const create = wrapAsync(async (req, res) => {
  const r = res_(req.params.resource);
  if (!r.create) throw new ErrorHandler(403, 'Adding is not allowed here');
  let row = clean(r, req.body, { creating: true });
  if (r.onCreate) row = r.onCreate(row, who(req));
  const [saved] = await lfdb.insert(r.table, [row], who(req));
  send(res, { row: saved }, 'Added');
});

// PATCH /:resource  { key: {...}, patch: {...} }
const update = wrapAsync(async (req, res) => {
  const r = res_(req.params.resource);
  if (!r.edit) throw new ErrorHandler(403, 'Editing is not allowed here');
  const patch = clean(r, req.body?.patch, { creating: false });
  const where = keyWhere(r, req.body?.key) + (r.editOnlyWhere ? `&${r.editOnlyWhere}` : '');
  const rows = await lfdb.update(`${r.table}?${where}`, patch, who(req));
  if (!rows?.length) throw new ErrorHandler(400, r.editOnlyWhere ? 'Only drafts can be edited. Make a new version instead.' : 'Row not found');
  send(res, { row: rows[0] }, 'Saved');
});

// POST /:resource/delete  { key: {...} }
const remove = wrapAsync(async (req, res) => {
  const r = res_(req.params.resource);
  if (!r.del) throw new ErrorHandler(403, 'Deleting is not allowed here');
  const where = keyWhere(r, req.body?.key) + (r.delOnlyWhere ? `&${r.delOnlyWhere}` : '');
  const rows = await lfdb.remove(`${r.table}?${where}`, who(req));
  if (!rows?.length) throw new ErrorHandler(400, r.delOnlyWhere ? 'Only drafts can be deleted.' : 'Row not found');
  send(res, {}, 'Deleted');
});

// ── Actions that go through database functions ──
const pos = (v, label) => { const n = Number(v); if (!Number.isInteger(n) || n <= 0) throw new ErrorHandler(400, `Bad ${label}`); return n; };
const txt = (v, label) => { const s = String(v ?? '').trim(); if (!s) throw new ErrorHandler(400, `${label} is required`); return s; };

const ACTIONS = {
  // Admin
  test_reset: async (b, by) => { await lfdb.rpc('test_reset', { p_phone: txt(b.phone, 'Phone') }, by); return 'Test phone cleared'; },
  // Knowledge Base
  knowledge_publish: async (b, by) => { await lfdb.rpc('knowledge_publish', { p_item: pos(b.id, 'item'), p_by: by }, by); return 'Live — the AI uses it from now on'; },
  knowledge_retire: async (b, by) => {
    const rows = await lfdb.update(`knowledge_items?id=eq.${pos(b.id, 'item')}&status=eq.live`, { status: 'retired' }, by);
    if (!rows.length) throw new ErrorHandler(400, 'Only a live item can be retired');
    return 'Retired — the AI no longer uses it';
  },
  knowledge_new_version: async (b, by) => {
    const [k] = await lfdb.select(`knowledge_items?id=eq.${pos(b.id, 'item')}`, by);
    if (!k) throw new ErrorHandler(404, 'Item not found');
    const draft = await lfdb.select(`knowledge_items?item_key=eq.${enc(k.item_key)}&status=eq.draft&select=id`, by);
    if (draft.length) throw new ErrorHandler(400, `There is already a draft of this item (#${draft[0].id}). Edit that one.`);
    const [top] = await lfdb.select(`knowledge_items?item_key=eq.${enc(k.item_key)}&select=version&order=version.desc&limit=1`, by);
    const row = {};
    for (const f of ['item_key', 'scope', 'product_key', 'state', 'campaign_code', 'kind', 'topic', 'examples', 'content', 'overrides_key']) row[f] = k[f];
    const [saved] = await lfdb.insert('knowledge_items', [{ ...row, version: (top?.version || 0) + 1, status: 'draft', created_by: by }], by);
    return { message: `Draft version ${saved.version} made (#${saved.id}). Edit it, then make it live.`, row: saved };
  },
  review_mark: async (b, by) => {
    const status = ['good', 'dismissed', 'open'].includes(b.status) ? b.status : null;
    if (!status) throw new ErrorHandler(400, 'Pick good, dismissed or open');
    const rows = await lfdb.update(`review_items?id=eq.${pos(b.id, 'review item')}`, { status, reviewed_by: status === 'open' ? null : by, reviewed_at: status === 'open' ? null : new Date().toISOString() }, by);
    if (!rows.length) throw new ErrorHandler(404, 'Review item not found');
    return status === 'good' ? 'Marked good' : status === 'dismissed' ? 'Dismissed' : 'Reopened';
  },
  review_fix: async (b, by) => {
    const scope = ['all', 'product', 'state', 'campaign'].includes(b.scope) ? b.scope : 'product';
    const id = await lfdb.rpc('review_fix', { p_review: pos(b.id, 'review item'), p_topic: txt(b.topic, 'Topic'), p_answer: txt(b.answer, 'Better answer'), p_by: by, p_scope: scope }, by);
    return `Saved as draft knowledge item #${id}. Make it live on the Knowledge tab.`;
  },
  // Homeowners
  homeowner_opt_out: async (b, by) => {
    const rows = await lfdb.update(`homeowners?id=eq.${pos(b.id, 'homeowner')}&opted_out_at=is.null`, { opted_out_at: new Date().toISOString() }, by);
    if (!rows.length) throw new ErrorHandler(400, 'Already opted out (or not found)');
    return 'Opted out — they will not be texted again';
  },
};

const action = wrapAsync(async (req, res) => {
  const fn = ACTIONS[req.params.action];
  if (!fn) throw new ErrorHandler(404, 'Unknown action');
  const out = await fn(req.body || {}, who(req));
  if (typeof out === 'string') send(res, {}, out); else send(res, out, out.message);
});

// Homeowner search: phone (any format), or words matched against name / street / city.
const searchHomeowners = wrapAsync(async (req, res) => {
  const by = who(req);
  const q = String(req.query.q || '').trim();
  const sel = RESOURCES.homeowners.select;
  const f = [];
  for (const k of ['state', 'zip']) if (req.query[k]) f.push(`${k}=eq.${enc(String(req.query[k]).trim().toUpperCase())}`);
  if (req.query.opted_out === 'yes') f.push('opted_out_at=not.is.null');
  if (req.query.opted_out === 'no') f.push('opted_out_at=is.null');
  if (req.query.dnc === 'yes') f.push('dnc=is.true');
  const digits = q.replace(/\D/g, '');
  if (digits.length >= 10 && digits.length <= 11 && !/[a-z]/i.test(q)) {
    f.push(`phone=eq.${enc('+1' + digits.slice(-10))}`);
  } else if (q) {
    const parts = [];
    for (const word of q.split(/\s+/).slice(0, 4)) {
      const w = word.replace(/[^A-Za-z0-9@'-]/g, '');
      if (!w) continue;
      const p = `*${w}*`;
      parts.push(`or(first_name.ilike.${p},last_name.ilike.${p},street.ilike.${p},city.ilike.${p},email.ilike.${p})`);
    }
    if (parts.length) f.push(`and=${enc(`(${parts.join(',')})`)}`);
  }
  if (!f.length) throw new ErrorHandler(400, 'Type a phone, name, street or city, or pick a state or ZIP');
  const rows = await lfdb.select(`homeowners?select=${sel}&${f.join('&')}&order=id.desc&limit=51`, by);
  send(res, { rows: rows.slice(0, 50), more: rows.length > 50 });
});

// Everything about one homeowner: record, campaigns, files they came in on, texts, appointments.
const homeownerDetail = wrapAsync(async (req, res) => {
  const by = who(req);
  const id = pos(req.params.id, 'homeowner');
  const [[h], enrollments, rows, messages, appointments] = await Promise.all([
    lfdb.select(`homeowners?id=eq.${id}&select=*`, by),
    lfdb.select(`enrollments?homeowner_id=eq.${id}&select=id,campaign_code,product_key,status,is_open,stage,answers,first_texted_at,first_reply_at,last_reply_at,is_test,created_at&order=id.desc`, by),
    lfdb.select(`upload_rows?homeowner_id=eq.${id}&select=row_number,result,reason,uploads(id,name,status,received_at,lists(name))&order=id.desc&limit=50`, by),
    lfdb.select(`messages?homeowner_id=eq.${id}&select=id,campaign_code,direction,body,status,ai_reading,sent_at&order=id.desc&limit=100`, by),
    lfdb.select(`appointments?homeowner_id=eq.${id}&select=id,start_at,timezone,status,booked_by,booked_by_user,calendar&order=id.desc`, by),
  ]);
  if (!h) throw new ErrorHandler(404, 'Homeowner not found');
  send(res, { homeowner: h, enrollments, uploads: rows, messages, appointments });
});

// Totals for the Lists page: files and people per list.
const listTotals = wrapAsync(async (req, res) => {
  const ups = await lfdb.select('uploads?select=list_id,status,rows_loaded,rows_new&limit=10000', who(req));
  const t = {};
  for (const u of ups) {
    const x = (t[u.list_id] ||= { files: 0, live_files: 0, loaded: 0, new: 0 });
    x.files += 1;
    if (u.status === 'live') { x.live_files += 1; x.loaded += u.rows_loaded || 0; x.new += u.rows_new || 0; }
  }
  send(res, { totals: t });
});

module.exports = { list, create, update, remove, action, searchHomeowners, homeownerDetail, listTotals, RESOURCES };
