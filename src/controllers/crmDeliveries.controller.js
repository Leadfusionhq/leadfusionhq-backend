// Admin: CRM webhook deliveries for every buyer, with Resend (Dec 23 2026).
const { wrapAsync } = require('../utils/wrap-async');
const { sendResponse } = require('../utils/response');
const { ErrorHandler } = require('../utils/error-handler');
const CrmDelivery = require('../models/crmDelivery.model.js');
const CrmWebhook = require('../services/crmWebhook/crmWebhook.service');

const list = wrapAsync(async (req, res) => {
  const { status = 'problems', page = 1 } = req.query;
  const filter = { test: false };
  if (status === 'problems') filter.status = { $in: ['failed', 'retrying'] };
  else if (status !== 'all') filter.status = status;
  const limit = 50;
  const skip = (Math.max(1, Number(page)) - 1) * limit;
  const [rows, total] = await Promise.all([
    CrmDelivery.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit)
      .populate('user', 'name email companyName')
      .select('lead lead_id campaign campaign_code user url status attempts last_status_code last_error last_response last_ms next_attempt_at resent_by createdAt updatedAt')
      .lean(),
    CrmDelivery.countDocuments(filter),
  ]);
  sendResponse(res, { rows, total, page: Number(page), limit }, 'Deliveries fetched', 200);
});

const resend = wrapAsync(async (req, res) => {
  const by = req.user?.name || req.user?.email || 'admin';
  try {
    const result = await CrmWebhook.resend(req.params.id, by);
    sendResponse(res, { result }, result.ok ? 'Delivered' : 'Still failing; it will retry on its own', 200);
  } catch (e) {
    throw new ErrorHandler(e.statusCode || 500, e.message);
  }
});

module.exports = { list, resend };
