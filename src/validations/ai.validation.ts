import Joi from 'joi';
import { ValidationSchema } from '../middlewares/validate.js';

export const aiUsageQuery: ValidationSchema = {
  query: Joi.object().keys({
    month: Joi.string().pattern(/^\d{4}-(0[1-9]|1[0-2])$/).messages({
      'string.pattern.base': 'Month must be in YYYY-MM format',
    }),
  }),
};

export const updateAiSettings: ValidationSchema = {
  body: Joi.object()
    .keys({
      enabled: Joi.boolean().required(),
      // A 0 budget would silently disable AI — use `enabled: false` for that.
      monthlyBudgetUsd: Joi.number().min(1).max(10000).precision(2).required(),
      alertThresholds: Joi.array()
        .items(Joi.number().integer().min(1).max(100))
        .min(1)
        .max(5)
        .unique()
        .required(),
      // Checked against ALLOWED_MODELS in the route (single source of truth).
      model: Joi.string().required(),
    })
    .required(),
};

export const setCreditBalance: ValidationSchema = {
  body: Joi.object()
    .keys({
      // The prepaid credit shown on the Anthropic Console's Billing page, in USD.
      balanceUsd: Joi.number().min(0).max(100000).precision(2).required(),
    })
    .required(),
};
