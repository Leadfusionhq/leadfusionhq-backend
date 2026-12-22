// Copies a buyer's "company for texts" choice (Basic Information on leadfusionhq.com) into the NEW Lead Fusion
// database, so Campaign Control and the go-live check see it. Best effort: a failure here never stops the profile save.
// Generic: campaigns.company_mode = 'generic' (the name itself is approved in Campaign Control).
// Custom:  campaigns.company_mode = 'custom' and company_id = the company with the buyer's company name (name only).
const lfdb = require('./lfdb.service');

const enc = encodeURIComponent;

async function syncBuyerCompany(user, by = 'website') {
  if (!process.env.LF_DB_SERVICE_KEY || !user?._id) return { skipped: true };
  const mode = user.textingCompanyMode;
  if (!['generic', 'custom'].includes(mode)) return { skipped: true };
  const buyers = await lfdb.select(`buyers?lf_user_id=eq.${enc(String(user._id))}&select=id`, by);
  if (!buyers.length) return { skipped: true, reason: 'buyer not in texting database' };
  const ids = buyers.map((b) => b.id).join(',');
  const patch = { company_mode: mode };
  if (mode === 'custom') {
    const name = String(user.companyName || '').trim();
    if (!name) return { skipped: true, reason: 'custom without a name' };
    let [co] = await lfdb.select(`companies?name=eq.${enc(name)}&select=id`, by);
    if (!co) [co] = await lfdb.insert('companies', [{ name }], by);
    patch.company_id = co.id;
  }
  const rows = await lfdb.update(`campaigns?buyer_id=in.(${ids})`, patch, by);
  return { updated: rows?.length || 0 };
}

module.exports = { syncBuyerCompany };
