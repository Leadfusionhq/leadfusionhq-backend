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

// Per-campaign choice (Dec 24 2026): Basic Information on each campaign. Updates the texting database row
// whose campaign_code is the website campaign ID. Returns { updated: 0 } when that row doesn't exist yet.
async function syncCampaignCompany(campaign, by = 'website') {
  if (!process.env.LF_DB_SERVICE_KEY || !campaign?.campaign_id) return { skipped: true };
  const mode = campaign.texting_company_mode;
  if (!['generic', 'custom'].includes(mode)) return { skipped: true };
  const patch = { company_mode: mode };
  if (mode === 'custom') {
    const name = String(campaign.texting_company_name || '').trim();
    if (!name) return { skipped: true, reason: 'custom without a name' };
    let [co] = await lfdb.select(`companies?name=eq.${enc(name)}&select=id`, by);
    if (!co) [co] = await lfdb.insert('companies', [{ name }], by);
    patch.company_id = co.id;
  }
  const rows = await lfdb.update(`campaigns?campaign_code=eq.${enc(campaign.campaign_id)}`, patch, by);
  return { updated: rows?.length || 0 };
}

// Best effort, never throws. On a new campaign the texting row is created by Saqib's Campaign Sync,
// so if it isn't there yet try once more a little later.
function syncCampaignCompanySoon(campaign, by = 'website') {
  const run = async (again) => {
    try {
      const r = await syncCampaignCompany(campaign, by);
      if (r && r.updated === 0 && again) setTimeout(() => run(false), 30000);
      else console.log('[campaign company sync]', campaign.campaign_id, JSON.stringify(r));
    } catch (e) { console.error('[campaign company sync] failed:', campaign.campaign_id, e.message); }
  };
  run(true);
}

module.exports = { syncBuyerCompany, syncCampaignCompany, syncCampaignCompanySoon };
