const Invite = require('../models/invite.model');
const { User } = require('../models/user.model');
const { ErrorHandler } = require('../utils/error-handler');
const { generateVerificationToken, getTokenExpiration } = require('../utils/token.utils');
const AuthService = require('./auth/auth.service');

const INVITE_VALID_HOURS = 7 * 24; // 7 days

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

const createInvite = async ({ name, email, invitedBy }) => {
  const normalizedEmail = normalizeEmail(email);

  const existingUser = await User.findOne({ email: normalizedEmail }).select('_id').lean();
  if (existingUser) {
    throw new ErrorHandler(409, 'A user with this email already exists');
  }

  // One live invite per email: re-inviting replaces the old link.
  await Invite.updateMany(
    { email: normalizedEmail, status: 'PENDING' },
    { $set: { status: 'CANCELLED' } }
  );

  const invite = await Invite.create({
    name: String(name).trim(),
    email: normalizedEmail,
    token: generateVerificationToken(),
    expiresAt: getTokenExpiration(INVITE_VALID_HOURS),
    invitedBy,
  });

  return invite;
};

const listPendingInvites = async () => {
  return Invite.find({ status: 'PENDING' })
    .sort({ createdAt: -1 })
    .populate('invitedBy', 'name email')
    .select('-token')
    .lean();
};

const resendInvite = async (inviteId) => {
  const invite = await Invite.findById(inviteId);
  if (!invite || invite.status !== 'PENDING') {
    throw new ErrorHandler(404, 'Pending invite not found');
  }
  // Fresh link and fresh 7 days on every resend.
  invite.token = generateVerificationToken();
  invite.expiresAt = getTokenExpiration(INVITE_VALID_HOURS);
  invite.lastSentAt = new Date();
  invite.sendCount = (invite.sendCount || 1) + 1;
  await invite.save();
  return invite;
};

const cancelInvite = async (inviteId) => {
  const invite = await Invite.findById(inviteId);
  if (!invite || invite.status !== 'PENDING') {
    throw new ErrorHandler(404, 'Pending invite not found');
  }
  invite.status = 'CANCELLED';
  await invite.save();
  return invite;
};

const getValidInviteByToken = async (token) => {
  if (!token) throw new ErrorHandler(400, 'Invite token is required');
  const invite = await Invite.findOne({ token, status: 'PENDING' });
  if (!invite) throw new ErrorHandler(404, 'This invite link is invalid or has already been used');
  if (invite.expiresAt < new Date()) {
    throw new ErrorHandler(410, 'This invite link has expired. Ask your Lead Fusion contact to resend it.');
  }
  return invite;
};

// Creates the account through the SAME registration code a normal sign-up uses,
// then marks the email verified: the invitee proved they own the inbox by
// opening the link we emailed them.
const acceptInvite = async ({ token, password, confirmPassword, companyName, phoneNumber, address }) => {
  const invite = await getValidInviteByToken(token);

  const { user } = await AuthService.registerUser({
    name: invite.name,
    email: invite.email,
    password,
    confirmPassword,
    companyName,
    phoneNumber,
    address,
  });

  await User.updateOne(
    { _id: user._id },
    { $set: { isEmailVerified: true, verificationToken: null, verificationTokenExpires: null } }
  );

  invite.status = 'ACCEPTED';
  invite.acceptedAt = new Date();
  invite.acceptedUser = user._id;
  await invite.save();

  const freshUser = await User.findById(user._id).select('-password').lean();
  return { user: freshUser, invite };
};

module.exports = {
  createInvite,
  listPendingInvites,
  resendInvite,
  cancelInvite,
  getValidInviteByToken,
  acceptInvite,
};
