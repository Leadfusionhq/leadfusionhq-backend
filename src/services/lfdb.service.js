// Client for the NEW Lead Fusion database (Supabase project "Lead Fusion", hepiouynljfwqspraauk).
// Server only. The key lives in the backend .env (LF_DB_SERVICE_KEY) and never reaches the website.
// Every request carries X-Changed-By (the signed-in admin's name) so the database change log records who did it.
const { ErrorHandler } = require('../utils/error-handler');

const BASE = (process.env.LF_DB_URL || 'https://hepiouynljfwqspraauk.supabase.co').replace(/\/+$/, '');

function key() {
  const k = process.env.LF_DB_SERVICE_KEY;
  if (!k) throw new ErrorHandler(503, 'The list database key is not set on the server yet (LF_DB_SERVICE_KEY in .env).');
  return k;
}

function headers(by, extra = {}) {
  const k = key();
  const h = { apikey: k, 'Content-Type': 'application/json', 'X-Changed-By': String(by || 'website').normalize('NFKD').replace(/[^\x20-\x7E]/g, '').slice(0, 120) || 'website', ...extra };
  if (k.startsWith('eyJ')) h.Authorization = `Bearer ${k}`; // legacy JWT service key; new sb_secret_ keys go in apikey only
  return h;
}

// Turns a database refusal into the plain message the database wrote (e.g. "Match the Phone field first.").
async function fail(res) {
  let body = {};
  try { body = await res.json(); } catch (_) { /* not JSON */ }
  const msg = body.message || body.error || `List database error ${res.status}`;
  const status = res.status >= 500 ? 502 : 400;
  throw new ErrorHandler(status, msg);
}

async function request(method, path, { by, body, prefer, count } = {}) {
  const extra = {};
  const p = [];
  if (prefer) p.push(prefer);
  if (count) p.push('count=exact');
  if (p.length) extra.Prefer = p.join(',');
  const res = await fetch(`${BASE}/rest/v1/${path}`, { method, headers: headers(by, extra), body: body === undefined ? undefined : JSON.stringify(body) });
  if (!res.ok) await fail(res);
  const total = count ? Number((res.headers.get('content-range') || '').split('/')[1]) : undefined;
  if (method === 'HEAD' || res.status === 204) return { data: null, total };
  const text = await res.text();
  return { data: text ? JSON.parse(text) : null, total };
}

const lfdb = {
  select: async (path, by) => (await request('GET', path, { by })).data,
  count: async (path, by) => (await request('HEAD', path, { by, count: true })).total,
  insert: async (table, rows, by, { returning = true, upsertOn } = {}) => {
    const prefer = [returning ? 'return=representation' : 'return=minimal'];
    if (upsertOn) prefer.push('resolution=merge-duplicates');
    const path = upsertOn ? `${table}?on_conflict=${upsertOn}` : table;
    return (await request('POST', path, { by, body: rows, prefer: prefer.join(',') })).data;
  },
  update: async (path, patch, by) => (await request('PATCH', path, { by, body: patch, prefer: 'return=representation' })).data,
  remove: async (path, by) => (await request('DELETE', path, { by, prefer: 'return=representation' })).data,
  rpc: async (fn, args, by) => (await request('POST', `rpc/${fn}`, { by, body: args })).data,
};

module.exports = lfdb;
