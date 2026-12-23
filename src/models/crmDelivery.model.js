// One row per lead sent (or tried) to a buyer's CRM webhook. Tests are logged too (test: true).
const mongoose = require('mongoose');

const attemptSchema = new mongoose.Schema({
  at: { type: Date, default: Date.now },
  status_code: { type: Number },
  ms: { type: Number },
  error: { type: String },
  response: { type: String }, // first ~1 KB
}, { _id: false });

const crmDeliverySchema = new mongoose.Schema({
  test: { type: Boolean, default: false, index: true },
  lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead' },
  lead_id: { type: String },
  campaign: { type: mongoose.Schema.Types.ObjectId, ref: 'Campaign', index: true },
  campaign_code: { type: String },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', index: true },
  url: { type: String },
  // pending -> sending -> success | retrying -> ... -> failed
  status: { type: String, enum: ['pending', 'sending', 'success', 'retrying', 'failed'], default: 'pending', index: true },
  attempts: { type: Number, default: 0 },
  next_attempt_at: { type: Date, index: true },
  last_status_code: { type: Number },
  last_error: { type: String },
  last_response: { type: String },
  last_ms: { type: Number },
  history: { type: [attemptSchema], default: [] },
  resent_by: { type: String },
}, { timestamps: true });

// A live lead is delivered once; resends reuse the same row.
crmDeliverySchema.index({ lead: 1 }, { unique: true, partialFilterExpression: { test: false } });

module.exports = mongoose.model('CrmDelivery', crmDeliverySchema);
