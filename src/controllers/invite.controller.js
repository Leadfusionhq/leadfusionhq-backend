const { wrapAsync } = require('../utils/wrap-async');
const { sendResponse } = require('../utils/response');
const InviteService = require('../services/invite.service');
const MAIL_HANDLER = require('../mail/mails');
const { logger } = require('../utils/logger');

const inviteLink = (token) => `${process.env.UI_LINK}/accept-invite?token=${token}`;

const sendInviteEmail = async (invite, invitedByName) => {
  try {
    await MAIL_HANDLER.sendUserInviteEmail({
      to: invite.email,
      name: invite.name,
      inviteUrl: inviteLink(invite.token),
      invitedByName,
      expiresAt: invite.expiresAt,
    });
    return true;
  } catch (err) {
    logger.error('Invite email failed', err, { inviteId: invite._id, email: invite.email });
    return false;
  }
};

const publicInvite = (invite) => ({
  _id: invite._id,
  name: invite.name,
  email: invite.email,
  status: invite.status,
  expiresAt: invite.expiresAt,
  lastSentAt: invite.lastSentAt,
  sendCount: invite.sendCount,
  createdAt: invite.createdAt,
});

const createInvite = wrapAsync(async (req, res) => {
  const { name, email } = req.body;
  const invite = await InviteService.createInvite({ name, email, invitedBy: req.user?._id });
  const emailed = await sendInviteEmail(invite, req.user?.name);
  logger.info('User invite created', { inviteId: invite._id, email: invite.email, by: req.user?._id, emailed });
  sendResponse(
    res,
    { invite: publicInvite(invite), emailed },
    emailed ? `Invite sent to ${invite.email}` : `Invite created, but the email to ${invite.email} failed. Try Resend.`,
    201
  );
});

const listInvites = wrapAsync(async (req, res) => {
  const invites = await InviteService.listPendingInvites();
  sendResponse(res, { data: invites }, 'Pending invites fetched successfully.');
});

const resendInvite = wrapAsync(async (req, res) => {
  const invite = await InviteService.resendInvite(req.params.inviteId);
  const emailed = await sendInviteEmail(invite, req.user?.name);
  sendResponse(
    res,
    { invite: publicInvite(invite), emailed },
    emailed ? `Invite resent to ${invite.email}` : `The email to ${invite.email} failed. Please try again.`
  );
});

const cancelInvite = wrapAsync(async (req, res) => {
  const invite = await InviteService.cancelInvite(req.params.inviteId);
  sendResponse(res, { invite: publicInvite(invite) }, `Invite to ${invite.email} cancelled`);
});

// Public: the accept page calls this to show who the invite is for.
const getInviteByToken = wrapAsync(async (req, res) => {
  const invite = await InviteService.getValidInviteByToken(req.params.token);
  sendResponse(res, { invite: { name: invite.name, email: invite.email, expiresAt: invite.expiresAt } }, 'Invite is valid');
});

// Public: invitee sets password and fills in the rest of their profile.
const acceptInvite = wrapAsync(async (req, res) => {
  const { user, invite } = await InviteService.acceptInvite(req.body);
  logger.info('User invite accepted', { inviteId: invite._id, userId: user._id, email: user.email });

  // Same admin "new user" notice a normal sign-up triggers once verified.
  try {
    const adminEmails = (process.env.ADMIN_NOTIFICATION_EMAILS || '')
      .split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
    if (adminEmails.length) {
      const now = new Date().toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' });
      await MAIL_HANDLER.sendNewUserRegistrationToAdmin({
        adminEmails,
        userName: user.name,
        userEmail: user.email,
        companyName: user.companyName || 'N/A',
        phoneNumber: user.phoneNumber || 'N/A',
        userRole: user.role || 'User',
        registrationDate: now,
        verificationDate: now,
        subject: `Invited user joined: ${user.name} (${user.email})`,
      });
    }
  } catch (err) {
    logger.error('Admin notification failed (invite accept)', err, { userId: user._id });
  }

  sendResponse(res, { user: { _id: user._id, name: user.name, email: user.email } }, 'Your account is ready. You can log in now.', 201);
});

module.exports = {
  createInvite,
  listInvites,
  resendInvite,
  cancelInvite,
  getInviteByToken,
  acceptInvite,
};
