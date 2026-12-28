// src/models/n8nApiKey.model.js
const mongoose = require('mongoose');
const crypto = require('crypto');

const n8nApiKeySchema = new mongoose.Schema({
    api_key: {
        type: String,
        required: true,
        unique: true,
        index: true
    },
    name: {
        type: String,
        default: 'n8n Global API Key'
    },
    is_active: {
        type: Boolean,
        default: true,
        index: true
    },
    created_at: {
        type: Date,
        default: Date.now
    },
    last_used_at: {
        type: Date
    },
    // Lead sources (Dec 28 2026): one key per outside source; name = the source. Set = every lead from this
    // source goes to this campaign (filter set id), whatever the sender puts, stamped with the source name.
    // Blank = n8n's own key: the sender picks the campaign.
    filter_set_id: {
        type: String,
        default: null
    },
    total_leads_received: {
        type: Number,
        default: 0
    }
});

// Static method to generate API key
n8nApiKeySchema.statics.generateApiKey = function() {
    return `n8n_${crypto.randomBytes(32).toString('hex')}`;
};

const N8nApiKey = mongoose.model('N8nApiKey', n8nApiKeySchema);

module.exports = N8nApiKey;
