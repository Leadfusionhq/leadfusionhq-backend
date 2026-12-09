const { wrapAsync } = require('../utils/wrap-async');
const { sendResponse } = require('../utils/response');
const ArchiveService = require('../services/archive.service');
const { logger } = require('../utils/logger');

const preview = wrapAsync(async (req, res) => {
  const data = await ArchiveService.previewArchive();
  sendResponse(res, data, `Would archive ${data.users.length} user(s) and ${data.campaigns.length} campaign(s)`);
});

const runNow = wrapAsync(async (req, res) => {
  const result = await ArchiveService.runArchive({ triggeredBy: `admin:${req.user?._id}` });
  logger.info('Manual archive run', { by: req.user?._id, users: result.archivedUsers, campaigns: result.archivedCampaigns });
  sendResponse(res, result, `Archived ${result.archivedUsers} user(s) and ${result.archivedCampaigns} campaign(s)`);
});

const listArchived = wrapAsync(async (req, res) => {
  const [users, campaigns] = await Promise.all([ArchiveService.listArchivedUsers(), ArchiveService.listArchivedCampaigns()]);
  sendResponse(res, { users, campaigns }, 'Archived items fetched');
});

const restoreUser = wrapAsync(async (req, res) => {
  const user = await ArchiveService.restoreUser(req.params.id);
  logger.info('User restored from archive', { userId: req.params.id, by: req.user?._id });
  sendResponse(res, { user }, `${user?.name || 'User'} restored`);
});

const restoreCampaign = wrapAsync(async (req, res) => {
  const campaign = await ArchiveService.restoreCampaign(req.params.id);
  logger.info('Campaign restored from archive', { campaignId: req.params.id, by: req.user?._id });
  sendResponse(res, { campaign }, `${campaign?.name || 'Campaign'} restored as ${campaign?.status}`);
});

module.exports = { preview, runNow, listArchived, restoreUser, restoreCampaign };
