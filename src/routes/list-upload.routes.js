// Upload CSV + CSV Logs (texting lists in the new Lead Fusion database). Admin login required on every route.
// Mounted in app.js BEFORE the global body parser, so row chunks can be larger than its 100 KB limit.
const express = require('express');
const router = express.Router();
const C = require('../controllers/listUpload.controller');
const checkAuth = require('../middleware/check-auth');
const authorizedRoles = require('../middleware/authorized-roles.js');
const CONSTANT_ENUM = require('../helper/constant-enums.js');

router.use(express.json({ limit: '25mb' }));
router.use(checkAuth, authorizedRoles([CONSTANT_ENUM.USER_ROLE.ADMIN, CONSTANT_ENUM.USER_ROLE.SUPER_ADMIN]));

router.get('/options', C.options);
router.post('/suppliers', C.createSupplier);
router.post('/lists', C.createList);
router.post('/uploads', C.createUpload);
router.post('/uploads/:id/rows', C.addRows);
router.post('/uploads/:id/preview', C.preview);
router.post('/uploads/:id/preview-batch', C.previewBatch);
router.post('/uploads/:id/preview-finish', C.previewFinish);
router.post('/uploads/:id/commit', C.commit);
router.post('/uploads/:id/commit-batch', C.commitBatch);
router.post('/uploads/:id/commit-finish', C.commitFinish);
router.post('/uploads/:id/cancel', C.cancel);
router.get('/uploads', C.logs);
router.get('/uploads/:id/rejects', C.rejects);
router.post('/uploads/:id/pull', C.pull);

module.exports = router;
