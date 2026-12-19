/**
 * Filter set IDs for campaigns (Dec 19 2026).
 *
 * Boberdoo used to hand out a campaign's filter set ID when the campaign was
 * created. Boberdoo is gone, so new campaigns were getting none - and the lead
 * post API, billing and the stop-campaign webhook all find a campaign by that
 * ID. Lead Fusion now hands them out itself:
 *
 *  - the next ID is one above the highest ID ever handed out (1327 -> 1328),
 *  - it is stored in the existing boberdoo_filter_set_id field, so everything
 *    that reads that field keeps working unchanged,
 *  - an ID is never reused, even after its campaign is deleted: a counter in
 *    the "counters" collection only ever goes up, and is never below the
 *    highest ID found on any campaign.
 *
 * No Boberdoo call is made.
 */
const mongoose = require('mongoose');
const Campaign = require('../../models/campaign.model');

const COUNTER_ID = 'campaign_filter_set_id';

/** Highest numeric filter set ID on any campaign (0 if none). */
async function highestInUse() {
  const rows = await Campaign.aggregate([
    { $match: { boberdoo_filter_set_id: { $regex: /^\d+$/ } } },
    { $group: { _id: null, max: { $max: { $toLong: '$boberdoo_filter_set_id' } } } },
  ]);
  return rows.length ? Number(rows[0].max) || 0 : 0;
}

/** Reserves and returns the next filter set ID, as a string. */
async function nextFilterSetId() {
  const counters = mongoose.connection.collection('counters');
  // Never below an ID already on a campaign (covers IDs Boberdoo handed out).
  await counters.updateOne(
    { _id: COUNTER_ID },
    { $max: { seq: await highestInUse() } },
    { upsert: true }
  );
  // Atomic: two campaigns created at the same moment get different IDs.
  const res = await counters.findOneAndUpdate(
    { _id: COUNTER_ID },
    { $inc: { seq: 1 } },
    { returnDocument: 'after' }
  );
  const doc = res && res.value !== undefined && res.ok !== undefined ? res.value : res;
  if (!doc || !doc.seq) throw new Error('Could not reserve a filter set ID');
  return String(doc.seq);
}

/**
 * Makes sure a campaign has a filter set ID. Leaves an existing one alone.
 * Only sets the field if it is still empty, so it can never overwrite one.
 * Returns the filter set ID.
 */
async function ensureFilterSetId(campaignId) {
  const existing = await Campaign.findById(campaignId).select('boberdoo_filter_set_id').lean();
  if (!existing) throw new Error('Campaign not found');
  if (existing.boberdoo_filter_set_id) return existing.boberdoo_filter_set_id;

  const id = await nextFilterSetId();
  const updated = await Campaign.findOneAndUpdate(
    {
      _id: campaignId,
      $or: [{ boberdoo_filter_set_id: { $exists: false } }, { boberdoo_filter_set_id: null }, { boberdoo_filter_set_id: '' }],
    },
    { $set: { boberdoo_filter_set_id: id } },
    { new: true }
  )
    .select('boberdoo_filter_set_id')
    .lean();
  if (updated) return updated.boberdoo_filter_set_id;
  // Someone else set it in the meantime; theirs stands (ours is simply unused).
  const again = await Campaign.findById(campaignId).select('boberdoo_filter_set_id').lean();
  return again && again.boberdoo_filter_set_id;
}

module.exports = { nextFilterSetId, ensureFilterSetId, highestInUse };
