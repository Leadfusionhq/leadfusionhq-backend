const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
require('dotenv').config();

const http = require('http');
const { initSocket } = require('./src/config/socket');

const app = express();
const server = http.createServer(app);
require('./src/config/mongoose').connect();

const path = require("path");

const config = require('./src/config/config');
const { ErrorHandler } = require('./src/utils/error-handler');
const { errors } = require('celebrate');

const authRoutes = require('./src/routes/auth/auth.routes');
const userRoutes = require('./src/routes/user-routes');
const adminRoutes = require('./src/routes/admin-routes');
const campaignRoutes = require('./src/routes/campaign/campaign.routes');
const leadRoutes = require('./src/routes/lead/lead.route');
const locationRoutes = require('./src/routes/location/location.routes');
const notificationRoutes = require('./src/routes/notification/notification.route');
const chatRoutes = require('./src/routes/chat/chat.routes');
const utilityRoutes = require('./src/routes/utility/utility.routes');
const ghlRoutes = require('./src/routes/ghl.route');
const faqRoutes = require('./src/routes/faq/faq.routes');
const feedbackRoutes = require('./src/routes/feedback/feedback.routes');
const billingRoutes = require('./src/routes/billing/billing.route');
const geocodingRouter = require(`./src/routes/geocoding/geocoding.routes`);
const testRoutes = require('./src/routes/test/email-routes');
const billingLogTestRoutes = require('./src/routes/test/billing-log-test');
const logsRoutes = require('./src/routes/logs/logs.routes');
const smsRoutes = require('./src/routes/sms/sms.route');
const boberDoRoutes = require('./src/routes/boberdo/boberdo.route');
const boberdoAdminRoutes = require('./src/routes/boberdo/boberdo-admin.route');
const n8nRoutes = require('./src/routes/n8n/n8n.route');
const n8nAdminRoutes = require('./src/routes/n8n/n8n-admin.route');
const googleSheetsRoutes = require('./src/routes/google-sheets/google-sheets.routes');
const inviteRoutes = require('./src/routes/invite/invite.routes');
const archiveRoutes = require('./src/routes/archive/archive.routes');


app.use(cors());
// Texting-list upload (new Lead Fusion database). Before bodyParser: it parses its own larger row chunks.
app.use(`/${config.server.route}/list-upload`, require('./src/routes/list-upload.routes'));
// Admin, Knowledge Base, Homeowners and Lists pages (new Lead Fusion database).
app.use(`/${config.server.route}/lf-admin`, require('./src/routes/lf-admin.routes'));
app.use(bodyParser.json());

app.get('/', (req, res) => {
  res.json({ message: 'Hey dev your api is running...' });

});

app.get('/my-type', (req, res) => {
  res.json({
    message: 'Environment ' + config.server.nodeEnv,
    debug: {
      db: config.server.db,
      port: config.server.port,
      backendLink: config.server.backendLink,
      route: config.server.route,
      smsSenderNumber: config.server.smsSenderId,
    }
  });

});

// serve uploads folder
app.use("/uploads", express.static(path.join(__dirname, "public/uploads")));



/** Example: if config.server.route = 'api' in .env → route becomes: /api/ */
app.use(`/${config.server.route}/auth`, authRoutes);
app.use(`/${config.server.route}/users`, userRoutes);
app.use(`/${config.server.route}/invites`, inviteRoutes);
app.use(`/${config.server.route}/archive`, archiveRoutes);
require('./src/jobs/autoArchive')(); // nightly; off unless AUTO_ARCHIVE_ENABLED=true
require('./src/jobs/calendarHealthCheck')(); // daily 6:12 AM ET calendar check + summary email
app.use(`/${config.server.route}/admins`, adminRoutes);
app.use(`/${config.server.route}/campaigns`, campaignRoutes);
app.use(`/${config.server.route}/n8n`, n8nRoutes);
app.use(`/${config.server.route}/calendar`, require('./src/routes/calendar/calendar.routes'));
app.use(`/${config.server.route}/leads`, leadRoutes);
app.use(`/${config.server.route}/locations`, locationRoutes);
app.use(`/${config.server.route}/notifications`, notificationRoutes);
app.use(`/${config.server.route}/chats`, chatRoutes);

app.use(`/${config.server.route}/utilities`, utilityRoutes);
app.use(`/${config.server.route}/ghl`, ghlRoutes);
app.use(`/${config.server.route}/test`, testRoutes);
app.use(`/${config.server.route}/test`, billingLogTestRoutes);


/** ::::::::::::::::::faq routes:::::::::::::::::: */
app.use(`/${config.server.route}/faqs`, faqRoutes);

/** ::::::::::::::::::faq routes:::::::::::::::::: */
app.use(`/${config.server.route}/feedback`, feedbackRoutes);

/** ::::::::::::::::::billing routes:::::::::::::::::: */
app.use(`/${config.server.route}/billing`, billingRoutes);


/** ::::::::::::::::::geocoding routes:::::::::::::::::: */
app.use(`/${config.server.route}/geocoding`, geocodingRouter);

/** ::::::::::::::::::logs routes:::::::::::::::::: */
app.use(`/${config.server.route}/logs`, logsRoutes);

/** ::::::::::::::::::logs routes:::::::::::::::::: */
app.use(`/${config.server.route}/sms`, smsRoutes);


// boberdo routes
// Add these routes
app.use(`/${config.server.route}/boberdo`, boberDoRoutes); // Public API for Boberdo
app.use(`/${config.server.route}/admin/boberdo`, boberdoAdminRoutes); // Admin management

// n8n routes
app.use(`/${config.server.route}/admin/n8n`, n8nAdminRoutes); // Admin management for n8n

// Google Sheets routes
app.use(`/${config.server.route}/sheets`, googleSheetsRoutes);

// Dashboard Routes
const dashboardRoutes = require('./src/routes/dashboard.routes');
app.use(`/${config.server.route}/dashboard`, dashboardRoutes);


app.use(errors());

/**  404 handler (after all routes)  */
app.use((req, res, next) => {
  next(new ErrorHandler(404, 'Route not found'));
});

app.use((err, req, res, next) => {
  if (err.joi) {
    return res.status(400).json({
      error: true,
      message: err.joi.message || 'Validation failed',
      details: err.joi.details,
    });
  }
  console.error(err);
  res.status(err.statusCode || 500).json({
    error: true,
    message: err.message || 'Something went wrong',
  });
});


// Initialize Socket.IO by passing the HTTP server
initSocket(server);
/**   Server start */
const PORT = process.env.PORT || 8080;
// app.listen(PORT, () => {
//   console.log(`Server running on http://localhost:${PORT}`);
// });
server.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
  // CRM webhook retries + catch-up for leads paid later (Dec 23 2026)
  require('./src/services/crmWebhook/crmWebhook.service').startWorker();
});
