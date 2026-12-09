const cron = require('node-cron');
const ArchiveService = require('../services/archive.service');
const { logger } = require('../utils/logger');

// Nightly auto-archive. OFF unless AUTO_ARCHIVE_ENABLED=true is set in the server's .env,
// so it never runs before the first list has been reviewed.
module.exports = () => {
  if (process.env.AUTO_ARCHIVE_ENABLED !== 'true') {
    console.log('[AutoArchive] Disabled (set AUTO_ARCHIVE_ENABLED=true to enable)');
    return;
  }
  cron.schedule(
    '17 3 * * *', // 3:17 AM Eastern, daily
    async () => {
      try {
        const result = await ArchiveService.runArchive({ triggeredBy: 'cron' });
        logger.info('[AutoArchive] Nightly run complete', { users: result.archivedUsers, campaigns: result.archivedCampaigns });
        console.log(`[AutoArchive] Archived ${result.archivedUsers} user(s), ${result.archivedCampaigns} campaign(s)`);
      } catch (err) {
        logger.error('[AutoArchive] Nightly run failed', err);
        console.error('[AutoArchive] Nightly run failed:', err.message);
      }
    },
    { timezone: 'America/New_York' }
  );
  console.log('[AutoArchive] Enabled: runs daily at 3:17 AM America/New_York');
};
