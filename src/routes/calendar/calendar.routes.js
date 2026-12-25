// Public OAuth callbacks for calendar connect (Google / Calendly send the buyer back here).
const express = require('express');
const router = express.Router();
const ctrl = require('../../controllers/calendar/calendarConnect.controller');
router.get('/oauth/:provider/callback', ctrl.callback);
module.exports = router;
