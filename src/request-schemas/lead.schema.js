const { Joi, Segments } = require('celebrate');
const { LEAD_STATUS, LEAD_TYPE, GENDER, LEAD_SOURCE } = require('../helper/constant-enums');

const createLead = {
  [Segments.BODY]: Joi.object({
    campaign_id: Joi.string().hex().length(24).required().messages({
      'any.required': 'Campaign ID is required',
    }),
    
    // Personal information
    first_name: Joi.string().min(1).max(50).required().messages({
      'string.base': 'First Name must be a string',
      'string.empty': 'First Name is required',
      'any.required': 'First Name is required',


      
    }),

    last_name: Joi.string().min(1).max(50).required().messages({
      'string.base': 'Last Name must be a string',
      'string.empty': 'Last Name is required',
      'any.required': 'Last Name is required',
    }),

    middle_name: Joi.string().max(50).allow('').optional(),
    suffix: Joi.string().max(10).allow('').optional(),
    gender: Joi.string().valid('M', 'F', 'Male', 'Female', 'Other', '').allow('').optional(),
    age: Joi.number().min(0).max(150).allow(null).optional(),

    // Contact information
    email: Joi.string().email().allow('').optional().messages({
      'string.base': 'Email must be a valid email address',
      'string.email': 'Please provide a valid email address',
    }),

    phone_number: Joi.string().required().messages({
      'string.base': 'Phone number must be a string',
      'any.required': 'Phone number is required',
    }),

    phone: Joi.string().allow('').optional(), // Legacy field

    // Property information
    homeowner_desc: Joi.string().allow('').optional(),
    dwelltype: Joi.string().allow('').optional(),
    house: Joi.string().allow('').optional(),

    // Address components
    predir: Joi.string().max(10).allow('').optional(),
    strtype: Joi.string().max(20).allow('').optional(),
    postdir: Joi.string().max(10).allow('').optional(),
    apttype: Joi.string().max(20).allow('').optional(),
    aptnbr: Joi.string().max(20).allow('').optional(),

    // Address object
    address: Joi.object({
      // full_address: Joi.string().min(1).max(500).required().messages({
      //   'string.base': 'Full Address must be a string',
      //   'string.empty': 'Full Address is required',
      //   'any.required': 'Full Address is required',
      // }),
      full_address: Joi.string().max(500).allow('').optional(),

      street: Joi.string().min(1).max(200).required().messages({
        'string.base': 'Street Address must be a string',
        'string.empty': 'Street Address is required',
        'any.required': 'Street Address is required',
      }),

      city: Joi.string().min(1).max(100).required().messages({
        'string.base': 'City must be a string',
        'string.empty': 'City is required',
        'any.required': 'City is required',
      }),

      state: Joi.string().hex().length(24).required().messages({
        'any.required': 'State is required',
        'string.hex': 'State must be a valid ObjectId',
        'string.length': 'State must be a valid ObjectId',
      }),

      zip_code: Joi.string().min(5).max(10).required().messages({
        'string.base': 'Zip Code must be a string',
        'string.empty': 'Zip Code is required',
        'any.required': 'Zip Code is required',
      }),

      zip: Joi.string().min(5).max(10).allow('').optional(),

      coordinates: Joi.object({
        lat: Joi.number().min(-90).max(90).required().messages({
          'number.base': 'Latitude must be a number',
        }),
        lng: Joi.number().min(-180).max(180).required().messages({
          'number.base': 'Longitude must be a number',
        }),
      }).optional().allow(null), // ✅ Allow null or complete object
      
      // 🔥 FIX: Allow place_id to be stored
      place_id: Joi.string().allow('', null).optional(),
    

    }).required(),

    // Additional information
    note: Joi.string().allow('').max(1000).optional(),
    source: Joi.string().valid('manual', 'csv_upload', 'api', 'import').default('manual'),
    status: Joi.string().valid('active', 'inactive', 'contacted', 'converted', 'invalid').default('active'),
  }),
};

const updateLead = {
  [Segments.PARAMS]: Joi.object({
    leadId: Joi.string().hex().length(24).required().messages({
      'any.required': 'Lead ID is required in URL',
    }),
  }),
  [Segments.BODY]: Joi.object({
    campaign_id: Joi.string().hex().length(24).optional().messages({
      'any.required': 'Campaign ID is required',
    }),
    
    // Personal information
    first_name: Joi.string().min(1).max(50).optional().messages({
      'string.base': 'First Name must be a string',
    }),

    last_name: Joi.string().min(1).max(50).optional().messages({
      'string.base': 'Last Name must be a string',
    }),

    middle_name: Joi.string().max(50).allow('').optional(),
    suffix: Joi.string().max(10).allow('').optional(),
    gender: Joi.string().valid('M', 'F', 'Male', 'Female', 'Other', '').allow('').optional(),
    age: Joi.number().min(0).max(150).allow(null).optional(),

    // Contact information
    email: Joi.string().email().allow('').optional().messages({
      'string.base': 'Email must be a valid email address',
      'string.email': 'Please provide a valid email address',
    }),

    phone_number: Joi.string().optional().messages({
      'string.base': 'Phone number must be a string',
    }),

    phone: Joi.string().allow('').optional(),

    // Property information
    homeowner_desc: Joi.string().allow('').optional(),
    dwelltype: Joi.string().allow('').optional(),
    house: Joi.string().allow('').optional(),

    // Address components
    predir: Joi.string().max(10).allow('').optional(),
    strtype: Joi.string().max(20).allow('').optional(),
    postdir: Joi.string().max(10).allow('').optional(),
    apttype: Joi.string().max(20).allow('').optional(),
    aptnbr: Joi.string().max(20).allow('').optional(),

    // Address object
    address: Joi.object({
      full_address: Joi.string().min(1).max(500).optional(),
      street: Joi.string().min(1).max(200).optional(),
      city: Joi.string().min(1).max(100).optional(),
      state: Joi.string().hex().length(24).optional(),
      zip_code: Joi.string().min(5).max(10).optional(),
      zip: Joi.string().min(5).max(10).allow('').optional(),
      coordinates: Joi.object({
        lat: Joi.number().min(-90).max(90).optional(),
        lng: Joi.number().min(-180).max(180).optional(),
      }).optional().allow(null),
      
      place_id: Joi.string().allow('', null).optional(),
    }).optional(),

    // Additional information
    note: Joi.string().allow('').max(1000).optional(),
    source: Joi.string().valid('manual', 'csv_upload', 'api', 'import').optional(),
    status: Joi.string().valid('active', 'inactive', 'contacted', 'converted', 'invalid').optional(),
  }),
};

const getLead = {
  [Segments.PARAMS]: Joi.object({
    leadId: Joi.string().hex().length(24).required().messages({
      'any.required': 'Lead ID is required',
    }),
  }),
};

const returnLead = {
  [Segments.BODY]: Joi.object({
    lead_id: Joi.string().hex().length(24).required().messages({
      'any.required': 'Lead ID is required',
    }),
    return_status: Joi.string()
      .valid('Pending') 
      .default('Pending')
      .messages({
        'any.only': 'Return status must be "Pending"',
      }),
      return_reason: Joi.string()
      .valid(
        'invalid_contact',
        'duplicate',
        'not_interested',
        'wrong_location',
        'poor_quality',
        'other'
      )
      .required(),
    return_comments: Joi.string()
      .max(1000)
      .allow('', null)
      .optional(),
  }),
};

const rejectReturnLead = {
  [Segments.BODY]: Joi.object({
    lead_id: Joi.string().hex().length(24).required().messages({
      'string.base': 'Lead ID must be a string',
      'string.length': 'Lead ID must be 24 characters long',
      'string.hex': 'Lead ID must only contain hexadecimal characters',
      'any.required': 'Lead ID is required',
    }),
    return_status: Joi.string()
      .valid('Rejected')
      .required()
      .messages({
        'any.only': 'Return status must be "Rejected"',
        'any.required': 'Return status is required',
      }),
  }),
};
const approveReturnLead = {
  [Segments.BODY]: Joi.object({
    lead_id: Joi.string().hex().length(24).required().messages({
      'string.base': 'Lead ID must be a string',
      'string.length': 'Lead ID must be 24 characters long',
      'string.hex': 'Lead ID must only contain hexadecimal characters',
      'any.required': 'Lead ID is required',
    }),
    return_status: Joi.string()
      .valid('Approved')
      .required()
      .messages({
        'any.only': 'Return status must be "Approved"',
        'any.required': 'Return status is required',
      }),
  }),
};

// New code

const postLead = {
    [Segments.BODY]: Joi.object({
        // ✅ Required: Boberdoo's filter_set_id (campaign identifier)
        // Optional for a lead-source key: the source's own campaign is used (Dec 28 2026). Required otherwise (checked in the controller).
        filter_set_id: Joi.string().optional(),
        
        // Lead details
        first_name: Joi.string().min(1).max(50).required(),
        last_name: Joi.string().min(1).max(50).required(),
        middle_name: Joi.string().max(50).allow('').optional(),
        suffix: Joi.string().max(10).allow('').optional(),
        
        // Contact
        phone_number: Joi.string().required(),
        email: Joi.string().allow('').optional(),

        
        // Address
        address: Joi.object({ 
            street: Joi.string().min(1).max(200).required(),
            city: Joi.string().min(1).max(100).required(),
            state_code: Joi.string().length(2).required(),
            zip_code: Joi.string().min(5).max(10).required(),
            full_address: Joi.string().max(500).optional(),
            coordinates: Joi.object({
                lat: Joi.number().min(-90).max(90).optional(),
                lng: Joi.number().min(-180).max(180).optional(),
            }).optional().allow(null),
            place_id: Joi.string().allow('', null).optional(),
        }).required(),
        
        // Optional fields
        age: Joi.number().min(0).max(150).allow(null).optional(),
        gender: Joi.string().valid('M', 'F', 'Male', 'Female', 'Other').allow('').optional(),
        note: Joi.string().max(1000).allow('').optional(),
        
        // Passed on to the buyer's CRM webhook (Dec 23 2026)
        product: Joi.string().max(50).allow('', null).optional(),
        appointment: Joi.object({
            starts_at: Joi.string().allow('', null).optional(),
            ends_at: Joi.string().allow('', null).optional(),
            timezone: Joi.string().allow('', null).optional(),
            type: Joi.string().allow('', null).optional(),
            set_by: Joi.string().allow('', null).optional(),
            set_by_role: Joi.string().allow('', null).optional(),
            originally_set_by: Joi.string().allow('', null).optional(),
            booking_id: Joi.alternatives(Joi.string(), Joi.number()).allow('', null).optional(),
            calendar_event_id: Joi.string().allow('', null).optional(),
        }).unknown(false).allow(null).optional(),
        extras: Joi.object({
            close_lead_id: Joi.string().allow('', null).optional(),
        }).unknown(false).allow(null).optional(),

        // Boberdoo / n8n metadata
        external_lead_id: Joi.string().max(100).optional(),
        source_info: Joi.string().max(200).optional(),

        // Optional API key / token when passed in body instead of headers
        api_key: Joi.string().optional(),
        apiKey: Joi.string().optional(),
        token: Joi.string().optional(),
        n8n_api_key: Joi.string().optional(),
    }),
};

module.exports = {
  createLead,
  updateLead,
  getLead,
  returnLead,
  rejectReturnLead,
  approveReturnLead,
  postLead,
};