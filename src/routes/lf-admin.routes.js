// Admin, Knowledge Base, Homeowners and Lists pages (new Lead Fusion database). Admin login required on every route.
const express = require('express');
const router = express.Router();
const C = require('../controllers/lfAdmin.controller');
const checkAuth = require('../middleware/check-auth');
const authorizedRoles = require('../middleware/authorized-roles.js');
const CONSTANT_ENUM = require('../helper/constant-enums.js');

router.use(express.json({ limit: '2mb' }));
router.use(checkAuth, authorizedRoles([CONSTANT_ENUM.USER_ROLE.ADMIN, CONSTANT_ENUM.USER_ROLE.SUPER_ADMIN]));

router.get('/homeowners/search', C.searchHomeowners);
router.get('/homeowners/:id/detail', C.homeownerDetail);
router.get('/lists/totals', C.listTotals);
router.post('/actions/:action', C.action);
router.get('/r/:resource', C.list);
router.post('/r/:resource', C.create);
router.patch('/r/:resource', C.update);
router.post('/r/:resource/delete', C.remove);

module.exports = router;
