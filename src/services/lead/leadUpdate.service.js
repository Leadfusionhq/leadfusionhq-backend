// One lead per sale (Dec 30 2026, Pro Energy CRM rule): a buyer's CRM identifies a lead by vendor + our lead_id.
// The same lead_id is an adjustment and is updated in place; a new lead_id is a second sale (own cost, own commission).
// So an appointment posted again with the SAME booking_id on the SAME campaign is an update of the lead we already
// sold: nothing is charged, no new lead is made, the appointment/note are updated and the buyer CRM gets it again.
// A different booking_id (e.g. the homeowner re-sold months later) or another campaign (moved buyer) is a new sale.
const Lead = require('../../models/lead.model.js');
const Campaign = require('../../models/campaign.model.js');
const { leadLogger } = require('../../utils/logger');

const KEEP_FROM_OLD = ['calendar_event_id', 'event_by_website'];

async function findSameSale(leadData) {
  const id = leadData && leadData.appointment && leadData.appointment.booking_id;
  if (id === undefined || id === null || String(id).trim() === '') return null;
  const campaign = await Campaign.findOne({ boberdoo_filter_set_id: String(leadData.filter_set_id) }).select('_id campaign_id').lean();
  if (!campaign) return null;
  return Lead.findOne({ campaign_id: campaign._id, 'appointment.booking_id': { $in: [String(id), Number(id)].filter((v) => v === v) } })
    .sort({ createdAt: -1 }).lean();
}

// Writes only what was sent. Returns { lead, changed: [...fields], moved: bool }.
async function applyUpdate(existing, leadData) {
  const set = {};
  const changed = [];
  const oldA = existing.appointment || {};
  const newA = Object.assign({}, leadData.appointment);
  for (const k of KEEP_FROM_OLD) if (oldA[k] && !newA[k]) newA[k] = oldA[k];
  const moved = String(oldA.starts_at || '') !== String(newA.starts_at || '') || String(oldA.ends_at || '') !== String(newA.ends_at || '');
  if (JSON.stringify(oldA) !== JSON.stringify(newA)) { set.appointment = newA; changed.push('appointment'); }
  for (const f of ['first_name', 'last_name', 'email', 'note', 'product']) {
    if (leadData[f] !== undefined && leadData[f] !== null && String(leadData[f]) !== String(existing[f] || '')) { set[f] = leadData[f]; changed.push(f); }
  }
  if (leadData.extras && JSON.stringify(leadData.extras) !== JSON.stringify(existing.extras || {})) { set.extras = Object.assign({}, existing.extras, leadData.extras); changed.push('extras'); }
  if (changed.length) await Lead.updateOne({ _id: existing._id }, { $set: set });
  leadLogger.info('Lead updated in place (same booking_id)', { lead_id: existing.lead_id, booking_id: String(newA.booking_id), changed });
  return { lead: await Lead.findById(existing._id).populate('campaign_id', 'campaign_id').lean(), changed, moved };
}

module.exports = { findSameSale, applyUpdate };
