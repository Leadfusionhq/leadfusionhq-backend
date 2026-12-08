const mongoose = require('mongoose');

// Pending user invitations. Kept separate from the User collection on purpose:
// nothing that loops over users (billing jobs, user lists, syncs) ever sees an
// invite. A real User is only created when the invitee accepts.
const inviteSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    token: { type: String, required: true, unique: true },
    expiresAt: { type: Date, required: true },
    status: {
      type: String,
      enum: ['PENDING', 'ACCEPTED', 'CANCELLED'],
      default: 'PENDING',
      index: true,
    },
    invitedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    lastSentAt: { type: Date, default: Date.now },
    sendCount: { type: Number, default: 1 },
    acceptedAt: { type: Date },
    acceptedUser: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

const Invite = mongoose.model('Invite', inviteSchema);

module.exports = Invite;
