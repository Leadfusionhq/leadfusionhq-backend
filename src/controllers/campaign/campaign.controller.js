const { wrapAsync } = require('../../utils/wrap-async');
const { sendResponse: rawSendResponse } = require('../../utils/response');
const CrmWebhook = require('../../services/crmWebhook/crmWebhook.service');
// Never send a CRM webhook secret back to a browser (Dec 23 2026)
const sendResponse = (res, data, ...rest) => {
  const plain = (v) => (v && typeof v.toObject === 'function' ? v.toObject() : v);
  let out = data;
  if (out && typeof out === 'object' && !Array.isArray(out)) {
    out = { ...out };
    for (const k of Object.keys(out)) out[k] = Array.isArray(out[k]) ? out[k].map(plain) : plain(out[k]);
  }
  return rawSendResponse(res, CrmWebhook.maskDeep(out), ...rest);
};
const CampaignServices = require('../../services/campaign/campaign.service');
const { sendToN8nWebhook } = require('../../services/n8n/webhookService.js');
const { ErrorHandler } = require('../../utils/error-handler');
const { randomNumberGenerate, isEmpty } = require('../../utils/utils');
const { getPaginationParams, extractFilters } = require('../../utils/pagination');
const CONSTANT_ENUM = require('../../helper/constant-enums.js');
const generateUniqueCampaignId = require('../../utils/generateCampaignId');

const createCampaign = wrapAsync(async (req, res) => {
  const user_id = req.user._id;
  const campaign_id = await generateUniqueCampaignId();
  const campaignData = { ...req.body, user_id, campaign_id };
  const result = await CampaignServices.createCampaign(campaignData);
  sendResponse(res, { result }, 'campaign has been create succefully', 201);
});

const createCampaignByAdmin = wrapAsync(async (req, res) => {
  const { userId } = req.params;
  const user_id = userId;

  const campaign_id = await generateUniqueCampaignId();
  const campaignData = { ...req.body, user_id, campaign_id, __isAdmin: true };
  const result = await CampaignServices.createCampaign(campaignData);
  sendResponse(res, { result }, 'campaign has been create succefully', 201);
});

const updateCampaign = wrapAsync(async (req, res) => {
  const { _id: user_id, role } = req.user;
  const { campaignId } = req.params;
  const campaignData = { ...req.body };

  const result = await CampaignServices.updateCampaign(campaignId, user_id, role, campaignData);

  sendResponse(res, { result }, 'Campaign has been updated successfully', 200);
});


const getCampaigns = wrapAsync(async (req, res) => {
  const { page, limit } = getPaginationParams(req.query);
  const user = req.user;
  const search = req.query.search || "";
  let data;

  if (user.role === CONSTANT_ENUM.USER_ROLE.ADMIN) {
    const allowedFilterKeys = ['status', 'state', 'lead_type', 'user_id'];
    const filters = extractFilters(req.query, allowedFilterKeys);

    data = await CampaignServices.getCampaigns(page, limit, filters, search);
  } else {
    data = await CampaignServices.getCampaignsByUserId(page, limit, user._id, search);
  }

  sendResponse(res, data, "Campaigns fetched successfully", 200);
});


const getCampaignById = wrapAsync(async (req, res) => {
  const user_id = req.user._id;
  const { campaignId } = req.params;
  const isAdmin = req.user.role === CONSTANT_ENUM.USER_ROLE.ADMIN;

  let data;
  if (isAdmin) {
    data = await CampaignServices.getCampaignByIdForAdmin(campaignId);
  } else {
    data = await CampaignServices.getCampaignById(campaignId, user_id);
  }

  sendResponse(res, { data }, 'Campaign fetched successfully', 200);
});

const searchCampaigns = wrapAsync(async (req, res) => {
  const { _id: user_id, role } = req.user;
  const { page, limit, q: searchQuery } = getPaginationParams(req.query);

  const allowedFilterKeys = ['status', 'state', 'lead_type', 'user_id'];
  const filters = extractFilters(req.query, allowedFilterKeys);

  const data = await CampaignServices.searchCampaigns(
    page,
    limit,
    user_id,
    role,
    searchQuery,
    filters
  );

  sendResponse(res, data, "Campaigns searched successfully", 200);
});
const quickSearchCampaigns = wrapAsync(async (req, res) => {
  const { _id: user_id, role } = req.user;
  const { page, limit } = getPaginationParams(req.query);
  const { q: searchQuery } = req.query;

  const data = await CampaignServices.quickSearchCampaigns(
    user_id,
    role,
    searchQuery,
    parseInt(limit)
  );

  sendResponse(res, { data }, "Quick search completed successfully", 200);
});
const deleteCampaign = wrapAsync(async (req, res) => {
  const { _id: user_id, role } = req.user;
  const { campaignId } = req.params;

  const result = await CampaignServices.deleteCampaign(campaignId, user_id, role);

  sendResponse(res, { result }, result.message, 200);
});


// CRM webhook (Dec 23 2026)
const testCrmWebhook = wrapAsync(async (req, res) => {
  const isAdmin = req.user.role === CONSTANT_ENUM.USER_ROLE.ADMIN;
  const { campaignId, crm } = req.body || {};
  if (!crm || !crm.webhook_url) throw new ErrorHandler(400, 'Enter the webhook URL first');
  const result = await CrmWebhook.testWebhook({ crm, campaignId: campaignId || null, user: req.user, isAdmin });
  rawSendResponse(res, { result }, result.ok ? 'Webhook answered OK' : 'Webhook test failed', 200);
});

const crmDeliveries = wrapAsync(async (req, res) => {
  const isAdmin = req.user.role === CONSTANT_ENUM.USER_ROLE.ADMIN;
  const Campaign = require('../../models/campaign.model.js');
  const filter = { _id: req.params.campaignId };
  if (!isAdmin) filter.user_id = req.user._id;
  const campaign = await Campaign.findOne(filter).select('_id').lean();
  if (!campaign) throw new ErrorHandler(404, 'Campaign not found or access denied');
  const CrmDelivery = require('../../models/crmDelivery.model.js');
  const rows = await CrmDelivery.find({ campaign: campaign._id }).sort({ createdAt: -1 }).limit(20)
    .select('test lead_id status attempts last_status_code last_error last_ms next_attempt_at createdAt updatedAt').lean();
  rawSendResponse(res, { rows }, 'Deliveries fetched', 200);
});

module.exports = {
  testCrmWebhook,
  crmDeliveries,
  createCampaign,
  createCampaignByAdmin,
  getCampaigns,
  getCampaignById,
  updateCampaign,
  searchCampaigns,
  quickSearchCampaigns,
  deleteCampaign
};
