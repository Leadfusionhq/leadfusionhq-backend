const express = require('express');
const { celebrate, Joi, Segments } = require('celebrate');
const inviteRouter = express.Router();
const InviteController = require('../../controllers/invite.controller');
const checkAuth = require('../../middleware/check-auth');
const authorizedRoles = require('../../middleware/authorized-roles.js');
const CONSTANT_ENUM = require('../../helper/constant-enums.js');

const ADMINS = [CONSTANT_ENUM.USER_ROLE.ADMIN, CONSTANT_ENUM.USER_ROLE.SUPER_ADMIN];
const inviteIdParam = { [Segments.PARAMS]: Joi.object({ inviteId: Joi.string().hex().length(24).required() }) };

// ---- Public (the invitee has no account yet) ----
inviteRouter.get(
  '/token/:token',
  celebrate({ [Segments.PARAMS]: Joi.object({ token: Joi.string().hex().length(64).required() }) }),
  InviteController.getInviteByToken
);

inviteRouter.post(
  '/accept',
  celebrate({
    [Segments.BODY]: Joi.object({
      token: Joi.string().hex().length(64).required(),
      password: Joi.string().min(8).required().messages({ 'string.min': 'Password must be at least 8 characters' }),
      confirmPassword: Joi.string().valid(Joi.ref('password')).required().messages({ 'any.only': 'Passwords do not match' }),
      companyName: Joi.string().trim().required(),
      phoneNumber: Joi.string().pattern(/^\d{10}$/).required().messages({ 'string.pattern.base': 'Phone number must be exactly 10 digits' }),
      address: Joi.object().unknown(true).required(),
      terms: Joi.boolean().optional(),
    }),
  }),
  InviteController.acceptInvite
);

// ---- Admin only ----
inviteRouter.get('/', checkAuth, authorizedRoles(ADMINS), InviteController.listInvites);

inviteRouter.post(
  '/',
  checkAuth,
  authorizedRoles(ADMINS),
  celebrate({
    [Segments.BODY]: Joi.object({
      name: Joi.string().trim().min(2).max(100).required(),
      email: Joi.string().trim().email().required(),
    }),
  }),
  InviteController.createInvite
);

inviteRouter.post('/:inviteId/resend', checkAuth, authorizedRoles(ADMINS), celebrate(inviteIdParam), InviteController.resendInvite);

inviteRouter.delete('/:inviteId', checkAuth, authorizedRoles(ADMINS), celebrate(inviteIdParam), InviteController.cancelInvite);

module.exports = inviteRouter;
