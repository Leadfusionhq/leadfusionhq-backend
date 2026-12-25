// Calendar connect per campaign (see services/calendarConnect). Buyers manage their own campaigns; admins any.
const { wrapAsync } = require('../../utils/wrap-async');
const { ErrorHandler } = require('../../utils/error-handler');
const CONSTANT_ENUM = require('../../helper/constant-enums.js');
const svc = require('../../services/calendarConnect/calendarConnect.service');

const send = (res, data, message = 'OK') => res.status(200).json({ success: true, message, data, ...data });
const who = (req) => req.user?.name || req.user?.email || 'website';

async function loadCampaign(req) {
  const Campaign = require('../../models/campaign.model.js');
  const filter = { _id: req.params.campaignId };
  if (req.user.role !== CONSTANT_ENUM.USER_ROLE.ADMIN) filter.user_id = req.user._id;
  const c = await Campaign.findOne(filter).select('_id campaign_id name user_id').lean();
  if (!c) throw new ErrorHandler(404, 'Campaign not found or access denied');
  if (!c.campaign_id) throw new ErrorHandler(400, 'Save the campaign first');
  return c;
}

const status = wrapAsync(async (req, res) => { const c = await loadCampaign(req); send(res, { calendar: await svc.status(c.campaign_id, who(req)) }); });
const connect = wrapAsync(async (req, res) => {
  const c = await loadCampaign(req);
  send(res, { url: svc.startUrl({ campaign: c, user: req.user, p: String(req.body?.provider || '') }) });
});
const choices = wrapAsync(async (req, res) => { const c = await loadCampaign(req); send(res, { choices: await svc.choices(c.campaign_id, who(req)) }); });
const choose = wrapAsync(async (req, res) => {
  const c = await loadCampaign(req);
  const id = String(req.body?.choice_id || '');
  if (!id) throw new ErrorHandler(400, 'Pick a calendar');
  send(res, { calendar: await svc.choose(c.campaign_id, id, who(req)) }, 'Calendar saved');
});
const disconnect = wrapAsync(async (req, res) => { const c = await loadCampaign(req); send(res, { calendar: await svc.disconnect(c.campaign_id, who(req)) }, 'Calendar disconnected'); });

// Provider sends the buyer back here (no login header) → back to the campaign page on the website.
const callback = async (req, res) => {
  const p = req.params.provider;
  const back = (cid, q) => res.redirect(`${svc.SITE_URL}/calendar-connected?${new URLSearchParams({ campaign: cid || '', ...q }).toString()}`);
  let cid = '';
  try {
    if (req.query.error) return back('', { calendar: 'error', message: String(req.query.error_description || req.query.error).slice(0, 200) });
    const r = await svc.finish({ p, code: String(req.query.code || ''), state: String(req.query.state || '') });
    cid = r.campaignId;
    return back(cid, { calendar: 'connected' });
  } catch (e) {
    return back(cid, { calendar: 'error', message: String(e.message || 'Could not connect').slice(0, 200) });
  }
};

// n8n / booking app: fresh access token + what to book into (n8n API key).
const token = wrapAsync(async (req, res) => {
  const code = String(req.query.campaign_code || '');
  if (!code) throw new ErrorHandler(400, 'campaign_code is required');
  send(res, { calendar: await svc.tokenFor(code, 'booking app') });
});

module.exports = { status, connect, choices, choose, disconnect, callback, token };
