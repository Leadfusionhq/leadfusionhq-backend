// Upload CSV (texting lists) and CSV Logs — talks to the NEW Lead Fusion database only.
// Flow: create upload (status 'preview') -> send raw rows in chunks -> upload_preview(map, filter) -> upload_commit -> (later) upload_pull.
// The database does the cleaning, duplicate checks and counts; this file only passes data through and checks input.
const { wrapAsync } = require('../utils/wrap-async');
const { ErrorHandler } = require('../utils/error-handler');
const lfdb = require('../services/lfdb.service');

const FIELDS = ['phone', 'first_name', 'last_name', 'full_name', 'email', 'street', 'city', 'county', 'state', 'zip', 'utility', 'dnc'];
const FORMAT_NAME = 'Saved match';
const MAX_ROWS_PER_CHUNK = 5000;

const who = (req) => req.user?.name || req.user?.email || 'admin';
const id = (v) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw new ErrorHandler(400, 'Bad id');
  return n;
};
const enc = encodeURIComponent;
const send = (res, data, message = '') => res.json({ ...data, message });

async function getUpload(uploadId, by) {
  const [u] = await lfdb.select(`uploads?id=eq.${uploadId}&select=id,list_id,name,file_name,status,column_map,filters,lists(id,name,supplier_id,data_type)`, by);
  if (!u) throw new ErrorHandler(404, 'Upload not found');
  return u;
}

// Only our known fields, each pointing at a column name; plus default_state.
function cleanMap(map) {
  const out = {};
  if (map && typeof map === 'object') {
    for (const f of FIELDS) if (typeof map[f] === 'string' && map[f].trim()) out[f] = map[f];
    if (typeof map.default_state === 'string' && map.default_state.trim()) out.default_state = map.default_state.trim().toUpperCase().slice(0, 2);
  }
  if (!out.phone) throw new ErrorHandler(400, 'Match the Phone field first.');
  return out;
}

function cleanFilter(filter) {
  const out = {};
  const states = Array.isArray(filter?.states) ? [...new Set(filter.states.map((s) => String(s).trim().toUpperCase()).filter((s) => /^[A-Z]{2}$/.test(s)))] : [];
  const zips = Array.isArray(filter?.zips) ? [...new Set(filter.zips.map((z) => String(z).replace(/\D/g, '').padStart(5, '0')).filter((z) => /^\d{5}$/.test(z)))] : [];
  if (states.length) out.states = states;
  if (zips.length) out.zips = zips;
  return out;
}

// ── Pickers ──
const options = wrapAsync(async (req, res) => {
  const by = who(req);
  const [suppliers, lists, products, formats] = await Promise.all([
    lfdb.select('suppliers?select=id,name,billing_type,is_active&order=name', by),
    lfdb.select('lists?select=id,name,supplier_id,product_key,data_type,status&order=name', by),
    lfdb.select('products?select=key,name&is_active=eq.true&order=name', by),
    lfdb.select('supplier_formats?select=id,supplier_id,name,column_map', by),
  ]);
  send(res, { suppliers, lists, products, formats, fields: FIELDS });
});

const createSupplier = wrapAsync(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  if (!name) throw new ErrorHandler(400, 'Supplier name is required');
  const billing = ['raw', 'aged'].includes(req.body?.billing_type) ? req.body.billing_type : null;
  const [s] = await lfdb.insert('suppliers', [{ name, billing_type: billing }], who(req));
  send(res, { supplier: s }, `Supplier "${name}" added`);
});

const createList = wrapAsync(async (req, res) => {
  const name = String(req.body?.name || '').trim();
  const dataType = req.body?.data_type;
  if (!name) throw new ErrorHandler(400, 'List name is required');
  if (!['raw', 'aged'].includes(dataType)) throw new ErrorHandler(400, 'Pick raw or aged');
  const row = { name, data_type: dataType, supplier_id: id(req.body?.supplier_id), product_key: req.body?.product_key || null };
  const [l] = await lfdb.insert('lists', [row], who(req));
  send(res, { list: l }, `List "${name}" added`);
});

// ── Upload ──
const createUpload = wrapAsync(async (req, res) => {
  const by = who(req);
  const listId = id(req.body?.list_id);
  const fileName = String(req.body?.file_name || '').trim().slice(0, 200);
  if (!fileName) throw new ErrorHandler(400, 'File name is required');
  const [list] = await lfdb.select(`lists?id=eq.${listId}&select=id,name,status`, by);
  if (!list) throw new ErrorHandler(404, 'List not found');
  const day = new Date().toLocaleDateString('en-US', { timeZone: 'America/New_York' });
  const [u] = await lfdb.insert('uploads', [{ list_id: listId, name: `${list.name} – ${day} – ${fileName}`, file_name: fileName, status: 'preview', uploaded_by: by }], by);
  send(res, { upload: { id: u.id, name: u.name } });
});

const addRows = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const rows = req.body?.rows;
  const first = Number(req.body?.first_row_number);
  if (!Array.isArray(rows) || rows.length === 0) throw new ErrorHandler(400, 'No rows sent');
  if (rows.length > MAX_ROWS_PER_CHUNK) throw new ErrorHandler(400, `Send at most ${MAX_ROWS_PER_CHUNK} rows at a time`);
  if (!Number.isInteger(first) || first < 1) throw new ErrorHandler(400, 'first_row_number is required');
  const u = await getUpload(uploadId, by);
  if (u.status !== 'preview') throw new ErrorHandler(400, 'This file is already loaded or cancelled.');
  const payload = rows.map((r, i) => {
    const raw = {};
    if (r && typeof r === 'object') for (const [k, v] of Object.entries(r)) raw[String(k)] = v === null || v === undefined ? '' : String(v);
    return { upload_id: uploadId, row_number: first + i, raw };
  });
  await lfdb.insert('upload_rows', payload, by, { returning: false });
  send(res, { added: payload.length });
});

async function samples(uploadId, by) {
  const base = `upload_rows?upload_id=eq.${uploadId}&order=row_number`;
  const [good, rejected, dupes, filtered] = await Promise.all([
    lfdb.select(`${base}&result=in.(ready,fixed)&select=row_number,result,cleaned&limit=10`, by),
    lfdb.select(`${base}&result=eq.rejected&select=row_number,reason,raw&limit=25`, by),
    lfdb.select(`${base}&result=eq.duplicate&select=row_number,reason,cleaned&limit=10`, by),
    lfdb.select(`${base}&result=eq.filtered&select=row_number,reason,cleaned&limit=10`, by),
  ]);
  return { good, rejected, duplicates: dupes, filtered };
}

const preview = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const map = cleanMap(req.body?.map);
  const filter = cleanFilter(req.body?.filter);
  const counts = await lfdb.rpc('upload_preview', { p_upload: uploadId, p_map: map, p_filter: filter }, by);
  send(res, { counts, samples: await samples(uploadId, by), map, filter });
});

// Big files go in pieces of row numbers (from..to), in order, so no single call runs long.
const rowRange = (body) => {
  const from = Number(body?.from), to = Number(body?.to);
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 1 || to < from || to - from > 50000) throw new ErrorHandler(400, 'Bad row range');
  return { from, to };
};

const previewBatch = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const { from, to } = rowRange(req.body);
  const counts = await lfdb.rpc('upload_preview_batch', { p_upload: uploadId, p_map: cleanMap(req.body?.map), p_filter: cleanFilter(req.body?.filter), p_from: from, p_to: to }, by);
  send(res, { counts });
});

const previewFinish = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const map = cleanMap(req.body?.map);
  const filter = cleanFilter(req.body?.filter);
  const totals = await lfdb.rpc('upload_preview_finish', { p_upload: uploadId, p_map: map, p_filter: filter }, by);
  send(res, { totals, samples: await samples(uploadId, by), map, filter });
});

const commitBatch = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const { from, to } = rowRange(req.body);
  const r = await lfdb.rpc('upload_commit_batch', { p_upload: uploadId, p_by: by, p_from: from, p_to: to, p_first: req.body?.first === true }, by);
  send(res, r || {});
});

const commitFinish = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const u = await getUpload(uploadId, by);
  const loaded = await lfdb.rpc('upload_commit_finish', { p_upload: uploadId, p_by: by }, by);
  let formatSaved = false;
  try {
    const supplierId = u.lists?.supplier_id;
    if (supplierId && u.column_map) {
      const [f] = await lfdb.insert('supplier_formats', [{ supplier_id: supplierId, name: FORMAT_NAME, column_map: u.column_map }], by, { upsertOn: 'supplier_id,name' });
      if (f?.id) await lfdb.update(`uploads?id=eq.${uploadId}`, { supplier_format_id: f.id }, by);
      formatSaved = true;
    }
  } catch (e) {
    console.error('[list-upload] saving supplier format failed', e.message);
  }
  const [after] = await lfdb.select(`uploads?id=eq.${uploadId}&select=rows_new`, by);
  send(res, { loaded, new: after?.rows_new ?? null, formatSaved }, `Loaded ${loaded} homeowner${loaded === 1 ? '' : 's'} into ${u.lists?.name || 'the list'}`);
});

const commit = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const u = await getUpload(uploadId, by);
  if (u.status !== 'preview' || !u.column_map) throw new ErrorHandler(400, 'Preview the file first.');
  const loaded = await lfdb.rpc('upload_commit', { p_upload: uploadId, p_by: by }, by);
  // Save the column match for this supplier so the next file from them is matched for us.
  let formatSaved = false;
  try {
    const supplierId = u.lists?.supplier_id;
    if (supplierId) {
      const [f] = await lfdb.insert('supplier_formats', [{ supplier_id: supplierId, name: FORMAT_NAME, column_map: u.column_map }], by, { upsertOn: 'supplier_id,name' });
      if (f?.id) await lfdb.update(`uploads?id=eq.${uploadId}`, { supplier_format_id: f.id }, by);
      formatSaved = true;
    }
  } catch (e) {
    console.error('[list-upload] saving supplier format failed', e.message);
  }
  send(res, { loaded, formatSaved }, `Loaded ${loaded} homeowner${loaded === 1 ? '' : 's'} into ${u.lists?.name || 'the list'}`);
});

const cancel = wrapAsync(async (req, res) => {
  const uploadId = id(req.params.id);
  const rows = await lfdb.update(`uploads?id=eq.${uploadId}&status=eq.preview`, { status: 'cancelled' }, who(req));
  if (!rows?.length) throw new ErrorHandler(400, 'Only a file that has not been loaded can be cancelled.');
  send(res, {}, '');
});

// ── CSV Logs ──
async function newCount(u, by) {
  // upload_commit runs in one transaction, so every homeowner it created has created_at = the time the upload went live.
  const [ev] = await lfdb.select(`change_log?table_name=eq.uploads&row_key=eq.${u.id}&new_values->>status=eq.live&select=at&order=at.desc&limit=1`, by);
  if (!ev) return null;
  return lfdb.count(`upload_rows?upload_id=eq.${u.id}&select=id,homeowners!inner(created_at)&homeowners.created_at=eq.${enc(ev.at)}`, by);
}

const logs = wrapAsync(async (req, res) => {
  const by = who(req);
  const page = Math.max(1, Number(req.query.page) || 1);
  const size = Math.min(100, Math.max(5, Number(req.query.limit) || 25));
  const statuses = req.query.all === '1' ? 'live,pulled,replaced,preview,cancelled' : 'live,pulled,replaced';
  const q = `uploads?status=in.(${statuses})&order=id.desc&limit=${size}&offset=${(page - 1) * size}`
    + '&select=id,name,file_name,received_at,uploaded_by,rows_in,rows_loaded,rows_fixed,rows_rejected,rows_new,rows_duplicate,rows_filtered,status,notes,lists(id,name,data_type,suppliers(name))';
  const [uploads, total] = await Promise.all([lfdb.select(q, by), lfdb.count(`uploads?status=in.(${statuses})&select=id`, by)]);
  const rows = await Promise.all(uploads.map(async (u) => {
    const [duplicate, filtered, fresh] = await Promise.all([
      u.rows_duplicate ?? lfdb.count(`upload_rows?upload_id=eq.${u.id}&result=eq.duplicate&select=id`, by),
      u.rows_filtered ?? lfdb.count(`upload_rows?upload_id=eq.${u.id}&result=eq.filtered&select=id`, by),
      u.status === 'preview' || u.status === 'cancelled' ? null : (u.rows_new ?? newCount(u, by)),
    ]);
    return {
      id: u.id, name: u.name, file_name: u.file_name, received_at: u.received_at, uploaded_by: u.uploaded_by, status: u.status, notes: u.notes,
      list: u.lists?.name, data_type: u.lists?.data_type, supplier: u.lists?.suppliers?.name,
      rows_in: u.rows_in, loaded: u.rows_loaded, new: fresh, fixed: u.rows_fixed, duplicate, filtered, rejected: u.rows_rejected,
    };
  }));
  send(res, { uploads: rows, page, limit: size, total });
});

const csvCell = (v) => {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

const rejects = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const u = await getUpload(uploadId, by);
  const all = [];
  for (let off = 0; ; off += 1000) {
    const part = await lfdb.select(`upload_rows?upload_id=eq.${uploadId}&result=eq.rejected&select=row_number,reason,raw&order=row_number&limit=1000&offset=${off}`, by);
    all.push(...part);
    if (part.length < 1000) break;
  }
  const cols = [];
  for (const r of all) for (const k of Object.keys(r.raw || {})) if (!cols.includes(k)) cols.push(k);
  const lines = [['Row', 'Reason', ...cols].map(csvCell).join(',')];
  for (const r of all) lines.push([r.row_number, r.reason, ...cols.map((c) => r.raw?.[c])].map(csvCell).join(','));
  const fname = `rejected rows - ${u.file_name.replace(/\.[^.]+$/, '')}.csv`.replace(/[^\w .-]/g, '');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
  res.send('\uFEFF' + lines.join('\r\n'));
});

const pull = wrapAsync(async (req, res) => {
  const by = who(req);
  const uploadId = id(req.params.id);
  const why = String(req.body?.reason || '').trim();
  if (!why) throw new ErrorHandler(400, 'Say why the file is being pulled');
  const stopped = await lfdb.rpc('upload_pull', { p_upload: uploadId, p_by: by, p_why: why.slice(0, 500) }, by);
  send(res, { stopped }, `File pulled. ${stopped} homeowner${stopped === 1 ? '' : 's'} not texted yet were stopped.`);
});

module.exports = { options, createSupplier, createList, createUpload, addRows, preview, previewBatch, previewFinish, commit, commitBatch, commitFinish, cancel, logs, rejects, pull };
