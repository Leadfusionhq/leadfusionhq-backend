const cron = require('node-cron');
const { runCheck } = require('../services/calendarConnect/calendarHealth.service');

// Daily calendar health check (Dec 30 2026): every morning, before the day's bookings, test every
// campaign's connected calendar and email one summary (see calendarHealth.service.js).
// Time can be changed with CALENDAR_CHECK_CRON (Eastern time); set CALENDAR_CHECK_ENABLED=false to stop it.
module.exports = () => {
  if (process.env.CALENDAR_CHECK_ENABLED === 'false') {
    console.log('[CalendarCheck] Disabled (CALENDAR_CHECK_ENABLED=false)');
    return;
  }
  const when = process.env.CALENDAR_CHECK_CRON || '12 6 * * *'; // 6:12 AM Eastern, daily
  cron.schedule(when, async () => {
    try { await runCheck({ email: true }); }
    catch (err) { console.error('[CalendarCheck] Run failed:', err.message); }
  }, { timezone: 'America/New_York' });
  console.log(`[CalendarCheck] Scheduled daily at "${when}" (Eastern)`);
};
