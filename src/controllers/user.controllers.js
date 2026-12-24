const { wrapAsync } = require('../utils/wrap-async');
const config = require('../config/config');
const { sendResponse } = require('../utils/response');
const { ErrorHandler } = require('../utils/error-handler');
const UserServices = require('../services/user.service');
const N8nServices = require('../services/n8n/n8n.automation.service');
const { syncUserToBoberdooById, updatePartnerStatusInBoberdoo } = require('../services/boberdoo/boberdoo.service');
const MAIL_HANDLER = require('../mail/mails');
const CONSTANT_ENUM = require('../helper/constant-enums.js');
const AuthService = require('../services/auth/auth.service');
const path = require('path');
const fs = require("fs");
const Campaign = require('../models/campaign.model');
const CampaignServices = require('../services/campaign/campaign.service');
const { sendBalanceTopUpAlert } = require('../services/n8n/webhookService.js');
const { User } = require('../models/user.model');
const { billingLogger, logger } = require('../utils/logger');
const { getPaginationParams, extractFilters } = require('../utils/pagination');

const getAllUsers = wrapAsync(async (req, res) => {
  const { page, limit } = getPaginationParams(req.query);

  const allowedFilterKeys = ['company', 'status', 'email', 'isEmailVerified', 'isActive', 'state'];
  const filters = extractFilters(req.query, allowedFilterKeys);
  const search = req.query.search || "";
  const result = await UserServices.getAllUsersService(page, limit, filters, search);

  sendResponse(res, result, 'Users fetched successfully.', 200);
});


const getAllAdmins = wrapAsync(async (req, res) => {
  const { page, limit } = getPaginationParams(req.query);

  const allowedFilterKeys = ['company', 'status', 'email', 'isEmailVerified', 'isActive', 'state'];
  const filters = extractFilters(req.query, allowedFilterKeys);
  const search = req.query.search || "";
  const result = await UserServices.getAllAdminsService(page, limit, filters, search);
  sendResponse(res, result, 'Admin fetched successfully.', 200);
});
const addUser = wrapAsync(async (req, res) => {
  const userPayload = req.body;
  const plainPassword = req.body.password;
  // const { user } = await UserServices.addUserService(userPayload);
  const { user } = await AuthService.registerUser(userPayload);

  try {
    await MAIL_HANDLER.sendAccountCreationEmailWithVerification({
      to: user.email,
      name: user.name,
      token: user.verificationToken,
      password: plainPassword,
    });
  } catch (err) {
    console.error('Error sending account creation email:', err);
  }

  sendResponse(res, { user }, 'User has been created. They can log in after verifying their account.', 201);
});


const getMyProfile = wrapAsync(async (req, res) => {
  const userId = req.user._id; // From auth middleware
  const user = await UserServices.getUserByID(userId);

  sendResponse(res, { user }, 'Profile fetched successfully.', 200);
});

const updateMyProfile = wrapAsync(async (req, res) => {
  const userId = req.user._id; // From auth middleware
  const updateData = req.body;

  console.log("🟢 [updateMyProfile] Incoming profile update request:");
  console.log("➡️ User ID:", userId);
  console.log("➡️ Raw update data:", updateData);

  // Users cannot update these fields themselves
  delete updateData.password;
  delete updateData.role;
  delete updateData.isEmailVerified;
  delete updateData.isActive;
  delete updateData.balance;
  delete updateData.refundMoney;
  delete updateData.n8nUserId;

  console.log("🧹 [updateMyProfile] Sanitized update data:", updateData);

  const updatedUser = await UserServices.updateUserProfile(userId, updateData);

  // Company for texts: keep the texting database's campaigns in step (best effort).
  if (updateData.textingCompanyMode) { // per-campaign choice since Dec 24 2026; account-level only if still sent
    try {
      const { syncBuyerCompany } = require('../services/lfdbCompanySync');
      console.log('[updateMyProfile] texting company sync:', await syncBuyerCompany(updatedUser, updatedUser.name || updatedUser.email));
    } catch (e) {
      console.error('[updateMyProfile] texting company sync failed:', e.message);
    }
  }

  console.log("✅ [updateMyProfile] User updated successfully:", updatedUser);

  sendResponse(res, { user: updatedUser }, 'Profile updated successfully.', 200);
});


const changeMyPassword = wrapAsync(async (req, res) => {
  console.log('Incoming password change body:', req.body);

  const userId = req.user._id;
  const { currentPassword, newPassword } = req.body;

  await UserServices.changeUserPassword(userId, currentPassword, newPassword);

  sendResponse(res, {}, 'Password changed successfully. Please login again.', 200);
});

// ✅ Add this new controller
const uploadMyAvatar = wrapAsync(async (req, res) => {
  const userId = req.user._id; // Get from auth middleware

  if (!req.file) {
    return sendResponse(res, {}, "No file uploaded", 400);
  }

  const folder = "profile/user";
  const avatarPath = `/uploads/${folder}/${req.file.filename}`; // store without /public

  const user = await UserServices.getUserByID(userId, true);

  // Delete previous avatar
  if (user?.avatar) {
    const oldAvatarPath = path.join(process.cwd(), "public", user.avatar.replace(/^\/+/, ""));
    if (fs.existsSync(oldAvatarPath)) {
      fs.unlinkSync(oldAvatarPath);
    }
  }

  // Update user with new avatar
  const updatedUser = await UserServices.updateUserProfile(userId, { avatar: avatarPath });

  sendResponse(res, { user: updatedUser }, "Avatar uploaded successfully", 200);
});



const getUserById = wrapAsync(async (req, res) => {
  const { userId } = req.params;
  const data = await UserServices.getUserByID(userId);
  sendResponse(res, { data }, 'Users fetched successfully.', 200);
});

const updateUser = wrapAsync(async (req, res) => {
  const userPayload = req.body;
  // console.log('userPayload',userPayload)
  const { userId } = req.params;
  const plainPassword = req.body.password;
  const { user } = await UserServices.updateUser(userId, userPayload);


  sendResponse(res, { user }, 'User has been updated.', 201);
});

const toggleUserStatus = wrapAsync(async (req, res) => {
  const { userId } = req.params;

  const user = await UserServices.getUserByID(userId);
  if (!user) return sendResponse(res, null, "User not found", 404);

  const isActivating = user.isActive === false;  // if false → activate

  // 1️⃣ Update Boberdoo status if synced
  if (user.integrations?.boberdoo?.external_id) {
    const partnerId = user.integrations.boberdoo.external_id;
    const newStatus = isActivating ? 1 : 0;

    const bbResponse = await updatePartnerStatusInBoberdoo(partnerId, newStatus);

    if (!bbResponse.success) {
      return sendResponse(
        res,
        null,
        `Boberdoo status update failed: ${bbResponse.error}`,
        500
      );
    }
  }

  // 2️⃣ Local Soft Update
  const updatedUser = await User.findByIdAndUpdate(
    userId,
    {
      isActive: isActivating,
      isDeleted: !isActivating
    },
    { new: true }
  );

  return sendResponse(
    res,
    updatedUser,
    isActivating
      ? "User activated successfully"
      : "User deactivated successfully",
    200
  );
});



const acceptContract = wrapAsync(async (req, res) => {
  const { userId } = req.params;
  const { version, ipAddress } = req.body;

  const contractData = {
    version,
    ipAddress: ipAddress || req.ip // Get IP here in the controller
  };

  const updatedUser = await UserServices.updateContractAcceptance(userId, contractData);

  sendResponse(res, {
    contractAcceptance: updatedUser.contractAcceptance
  }, 'Contract accepted successfully.', 200);
});

// Get contract status
const getContractStatus = wrapAsync(async (req, res) => {
  const { userId } = req.params;
  const { version } = req.query;

  if (version) {
    const hasAccepted = await UserServices.hasAcceptedContract(userId, version);
    sendResponse(res, {
      hasAccepted,
      version
    }, 'Contract status retrieved.', 200);
  } else {
    const contractData = await UserServices.getContractAcceptance(userId);
    sendResponse(res, {
      contractAcceptance: contractData
    }, 'Contract acceptance data retrieved.', 200);
  }
});

// Check if user has accepted current contract
const checkContractAcceptance = wrapAsync(async (req, res) => {
  const { userId } = req.params;
  const { version } = req.body;

  const hasAccepted = await UserServices.hasAcceptedContract(userId, version);

  sendResponse(res, {
    hasAccepted,
    requiresAcceptance: !hasAccepted
  }, 'Contract acceptance check completed.', 200);
});

const resyncBoberdoo = wrapAsync(async (req, res) => {
  const { userId } = req.params;

  // Guard: allow self or admin
  if (
    req.user.role !== CONSTANT_ENUM.USER_ROLE.ADMIN &&
    String(req.user._id) !== String(userId)
  ) {
    throw new ErrorHandler(403, 'Forbidden');
  }

  const result = await syncUserToBoberdooById(userId);
  sendResponse(res, { result }, 'Boberdoo resync attempted', 200);
});

const sendBalanceTopUpWebhook = wrapAsync(async (req, res) => {
  const { userId } = req.params;

  // Guard: allow only self or admin
  if (
    req.user.role !== CONSTANT_ENUM.USER_ROLE.ADMIN &&
    String(req.user._id) !== String(userId)
  ) {
    throw new ErrorHandler(403, 'Forbidden');
  }

  const user = await UserServices.getUserByID(userId);
  if (!user) {
    throw new ErrorHandler(404, 'User not found');
  }

  const partner_id = user.integrations?.boberdoo?.external_id || null;

  // 🔵 LOG: Webhook trigger attempt
  billingLogger.info("Sending Balance Top-Up webhook", {
    user_id: user._id,
    email: user.email,
    partner_id
  });

  const result = await sendBalanceTopUpAlert({
    partner_id,
    email: user.email,
    amount: undefined,
    user_id: user._id  // ✅ ADD THIS
  });

  // 🔵 LOG: Webhook response details
  billingLogger.info("Balance Top-Up webhook response", {
    user_id: user._id,
    webhook_success: result?.success,
    webhook_result: result
  });

  // 🟢 Reset payment_error when webhook success
  if (result?.success === true) {
    billingLogger.info("Clearing payment_error because top-up webhook succeeded", {
      user_id: user._id,
      before: user.payment_error
    });

    user.payment_error = false;
    user.last_payment_error_message = null;
    await user.save();

    billingLogger.info("payment_error updated", {
      user_id: user._id,
      after: user.payment_error
    });
  }

  sendResponse(res, { result }, 'Balance top-up webhook sent', 200);
});

const verifyUserEmail = wrapAsync(async (req, res) => {
  const { userId } = req.params;

  console.log('🔹 [Admin] Verify Email Request for User:', userId);

  const user = await UserServices.getUserByID(userId);
  if (!user) {
    throw new ErrorHandler(404, 'User not found');
  }

  if (user.isEmailVerified) {
    return sendResponse(res, { user }, 'User email is already verified.', 200);
  }

  // 1. Trigger Boberdoo Sync FIRST (Atomic Verification)
  console.log('🚀 [Admin] Starting Boberdoo sync check before verification:', user._id);
  logger.info('[Admin] Starting Boberdoo sync check', { userId: user._id });

  let syncResult;
  try {
    syncResult = await syncUserToBoberdooById(user._id);
    console.log('✅ [Admin] Boberdoo sync result:', syncResult);
    logger.info('[Admin] Boberdoo sync (verify) completed', { userId: user._id, result: syncResult });
  } catch (err) {
    console.error('❌ [Admin] Boberdoo sync exception:', err.message);
    logger.error('[Admin] Boberdoo sync exception', err, { userId: user._id });
    // Abort if the sync throws an exception
    throw new ErrorHandler(400, `Verification Failed: Boberdoo sync error - ${err.message}`);
  }

  // 2. Check for Sync Success
  if (!syncResult.success) {
    // ABORT: Do not verify the user if Boberdoo rejected the data
    const errorMessage = syncResult.error || 'Unknown Boberdoo error';
    console.warn(`⚠️ [Admin] Verification aborted. Boberdoo rejected user: ${errorMessage}`);

    // Return 400 Bad Request with the specific error so Admin knows what to fix
    return sendResponse(res, { boberdoo: syncResult }, `Verification Aborted: ${errorMessage}`, 400);
  }

  // 3. Sync Success -> Mark Verified
  user.isEmailVerified = true;
  user.verificationToken = null;
  user.verificationTokenExpires = null;
  await user.save();

  console.log('✅ User email marked as verified by Admin:', user.email);
  logger.info('User email verified by Admin', { userId: user._id, adminId: req.user._id });

  sendResponse(res, { user, boberdoo: syncResult }, 'User email verified successfully and synced to Boberdoo.', 200);
});

const deleteUser = wrapAsync(async (req, res) => {
  const { userId } = req.params;

  const user = await UserServices.getUserByID(userId);
  if (!user) {
    return sendResponse(res, null, 'User not found.', 404);
  }
  if (user.n8nUserId) {
    try {
      await N8nServices.deleteSubAccountById(user.n8nUserId);
      console.log(`n8n user ${user.n8nUserId} deleted successfully.`);
    } catch (err) {
      console.error(`Failed to delete n8n user ${user.n8nUserId}:`, err.message);
    }
  }
  await UserServices.hardDeleteUser(userId);

  return sendResponse(res, null, 'User has been deleted.', 200);
});

module.exports = {
  getAllUsers,
  getAllAdmins,
  addUser,
  getUserById,
  updateUser,
  toggleUserStatus,
  acceptContract,
  getContractStatus,
  checkContractAcceptance,
  resyncBoberdoo,
  uploadMyAvatar,
  getMyProfile,
  updateMyProfile,
  changeMyPassword,
  sendBalanceTopUpWebhook,
  verifyUserEmail,
  deleteUser,
};
