const mongoose = require('mongoose');
const { User } = require('../models/user.model');
const Campaign = require('../models/campaign.model');
const Lead = require('../models/lead.model');
const Transaction = require('../models/transaction.model');
const CONSTANT_ENUM = require('../helper/constant-enums');
const { ErrorHandler } = require('../utils/error-handler');
const redisClient = require('../config/redis');

// Rules agreed with Brett (Dec 8 2026):
// - a USER is inactive if no lead was delivered to them AND no billing transaction in the last 90 days
// - a CAMPAIGN is inactive if no lead came in on it in the last 90 days
// - archive = stop it (campaign -> PAUSED, user -> isActive false) and hide it; restorable; nothing deleted
const INACTIVE_DAYS = 90;
// A restored item gets a fresh 90 days before it can be archived again.

// [stated by Brett Dec 9 2026] Never archive his own accounts or their campaigns.
const EXEMPT_EMAIL = /^(brett@leadfusionhq\.com|bcooper@.+)$/i;
const EXEMPT_NAME = /^brett cooper$/i;
const exemptUserFilter = { $nor: [{ email: EXEMPT_EMAIL }, { name: EXEMPT_NAME }] };
const exemptUserIds = async () =>
  (await User.find({ $or: [{ email: EXEMPT_EMAIL }, { name: EXEMPT_NAME }] }).select('_id').lean()).map((u) => u._id);

const cutoffDate = () => new Date(Date.now() - INACTIVE_DAYS * 24 * 60 * 60 * 1000);

const invalidateUserCache = async (userId) => {
  try {
    if (redisClient.isOpen) await redisClient.del(`auth:user:${userId}`);
  } catch (err) {
    console.error('[AutoArchive] Redis invalidation error:', err.message);
  }
};

const notRecentlyRestored = (cutoff) => ({
  $or: [{ archiveRestoredAt: null }, { archiveRestoredAt: { $exists: false } }, { archiveRestoredAt: { $lt: cutoff } }],
});

const findInactiveCampaigns = async () => {
  const cutoff = cutoffDate();
  const [activeIds, protectedOwners] = await Promise.all([
    Lead.distinct('campaign_id', { createdAt: { $gte: cutoff }, campaign_id: { $ne: null } }),
    exemptUserIds(),
  ]);
  return Campaign.find({
    isArchived: { $ne: true },
    user_id: { $nin: protectedOwners },
    createdAt: { $lt: cutoff },
    _id: { $nin: activeIds },
    ...notRecentlyRestored(cutoff),
  })
    .select('name campaign_id status user_id createdAt')
    .populate('user_id', 'name email')
    .lean();
};

const findInactiveUsers = async () => {
  const cutoff = cutoffDate();
  const [leadUserIds, billingUserIds] = await Promise.all([
    Lead.distinct('user_id', { createdAt: { $gte: cutoff }, user_id: { $ne: null } }),
    Transaction.distinct('userId', { createdAt: { $gte: cutoff }, userId: { $ne: null } }),
  ]);
  const activeIds = [...leadUserIds, ...billingUserIds];
  return User.find({
    role: CONSTANT_ENUM.USER_ROLE.USER, // never admins
    isArchived: { $ne: true },
    ...exemptUserFilter,
    createdAt: { $lt: cutoff },
    _id: { $nin: activeIds },
    ...notRecentlyRestored(cutoff),
  })
    .select('name email companyName isActive createdAt')
    .lean();
};

// Dry run: what WOULD be archived right now. Changes nothing.
const previewArchive = async () => {
  const [campaigns, users] = await Promise.all([findInactiveCampaigns(), findInactiveUsers()]);
  return { inactiveDays: INACTIVE_DAYS, cutoff: cutoffDate(), campaigns, users };
};

const runArchive = async ({ triggeredBy = 'cron' } = {}) => {
  const now = new Date();
  const [campaigns, users] = await Promise.all([findInactiveCampaigns(), findInactiveUsers()]);

  for (const c of campaigns) {
    await Campaign.updateOne(
      { _id: c._id, isArchived: { $ne: true } },
      { $set: { isArchived: true, archivedAt: now, archivedBy: triggeredBy, archivePrevStatus: c.status, status: CONSTANT_ENUM.STATUS.PAUSED } }
    );
  }
  for (const u of users) {
    await User.updateOne(
      { _id: u._id, isArchived: { $ne: true } },
      { $set: { isArchived: true, archivedAt: now, archivedBy: triggeredBy, archivePrevIsActive: u.isActive !== false, isActive: false } }
    );
    await invalidateUserCache(u._id);
  }
  return { archivedCampaigns: campaigns.length, archivedUsers: users.length, campaigns, users };
};

const listArchivedCampaigns = async () =>
  Campaign.find({ isArchived: true })
    .sort({ archivedAt: -1 })
    .select('name campaign_id status archivePrevStatus archivedAt user_id createdAt')
    .populate('user_id', 'name email')
    .lean();

const listArchivedUsers = async () =>
  User.find({ isArchived: true })
    .sort({ archivedAt: -1 })
    .select('name email companyName archivedAt archivePrevIsActive createdAt')
    .lean();

const assertObjectId = (id) => {
  if (!mongoose.Types.ObjectId.isValid(id)) throw new ErrorHandler(400, 'Invalid id');
};

const restoreCampaign = async (id) => {
  assertObjectId(id);
  const c = await Campaign.findOne({ _id: id, isArchived: true }).lean();
  if (!c) throw new ErrorHandler(404, 'Archived campaign not found');
  await Campaign.updateOne(
    { _id: id },
    { $set: { isArchived: false, status: c.archivePrevStatus || CONSTANT_ENUM.STATUS.PAUSED, archiveRestoredAt: new Date() } }
  );
  return Campaign.findById(id).select('name status').lean();
};

const restoreUser = async (id) => {
  assertObjectId(id);
  const u = await User.findOne({ _id: id, isArchived: true }).lean();
  if (!u) throw new ErrorHandler(404, 'Archived user not found');
  await User.updateOne(
    { _id: id },
    { $set: { isArchived: false, isActive: u.archivePrevIsActive !== false, archiveRestoredAt: new Date() } }
  );
  await invalidateUserCache(id);
  return User.findById(id).select('name email isActive').lean();
};

module.exports = {
  INACTIVE_DAYS,
  previewArchive,
  runArchive,
  listArchivedCampaigns,
  listArchivedUsers,
  restoreCampaign,
  restoreUser,
};
