// Admin, Knowledge Base, Homeowners and Lists pages (new Lead Fusion database). Admin login required on every route.
const express = require('express');
const router = express.Router();
const C = require('../controllers/lfAdmin.controller');
const checkAuth = require('../middleware/check-auth');
const authorizedRoles = require('../middleware/authorized-roles.js');
const CONSTANT_ENUM = require('../helper/constant-enums.js');

router.use(express.json({ limit: '2mb' }));
router.use(checkAuth, authorizedRoles([CONSTANT_ENUM.USER_ROLE.ADMIN, CONSTANT_ENUM.USER_ROLE.SUPER_ADMIN]));

// Campaign Control
const CC = require('../controllers/campaignControl.controller');
router.get('/outreach-snapshot', require('../controllers/outreachSnapshot.controller').snapshot); // admin dashboard snapshot
router.get('/cc/overview', CC.overview);
router.get('/cc/appointments', CC.appointmentsToday);
router.get('/cc/sendivo-numbers', CC.sendivoNumbers);
router.get('/cc/campaign/:code', CC.detail);
router.patch('/cc/campaign/:code', CC.saveSetup);
router.post('/cc/campaign/:code/onoff', CC.setOnOff);
router.post('/cc/campaign/:code/generic-name', CC.approveGeneric);
router.post('/cc/campaign/:code/lists', CC.setList);
router.put('/cc/campaign/:code/booking', CC.saveBooking);
router.get('/cc/campaign/:code/test', CC.testView);
router.post('/cc/campaign/:code/test/:action', CC.testAction);
router.get('/cc/campaign/:code/conversations', CC.conversations);
router.get('/cc/thread/:enrollment', CC.thread);
router.get('/cc/campaign/:code/activity', CC.activity);
router.get('/cc/campaign/:code/history', CC.history);
// CRM webhook deliveries across all buyers (Dec 23 2026)
const CRM = require('../controllers/crmDeliveries.controller');
router.get('/crm/deliveries', CRM.list);
router.post('/crm/deliveries/:id/resend', CRM.resend);
router.get('/homeowners/search', C.searchHomeowners);
router.get('/homeowners/:id/detail', C.homeownerDetail);
router.get('/lists/totals', C.listTotals);
router.post('/actions/:action', C.action);
router.get('/r/:resource', C.list);
router.post('/r/:resource', C.create);
router.patch('/r/:resource', C.update);
router.post('/r/:resource/delete', C.remove);

module.exports = router;
