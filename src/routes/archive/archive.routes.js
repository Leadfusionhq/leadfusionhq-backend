const express = require('express');
const archiveRouter = express.Router();
const ArchiveController = require('../../controllers/archive.controller');
const checkAuth = require('../../middleware/check-auth');
const authorizedRoles = require('../../middleware/authorized-roles.js');
const CONSTANT_ENUM = require('../../helper/constant-enums.js');

const ADMINS = [CONSTANT_ENUM.USER_ROLE.ADMIN, CONSTANT_ENUM.USER_ROLE.SUPER_ADMIN];

archiveRouter.use(checkAuth, authorizedRoles(ADMINS));

archiveRouter.get('/preview', ArchiveController.preview);
archiveRouter.post('/run', ArchiveController.runNow);
archiveRouter.get('/', ArchiveController.listArchived);
archiveRouter.post('/users/:id/restore', ArchiveController.restoreUser);
archiveRouter.post('/campaigns/:id/restore', ArchiveController.restoreCampaign);

module.exports = archiveRouter;
