import express, { Request, Response } from 'express';
import { authMiddleware, type AuthenticatedRequest } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { aiValidation } from '../../validations/index.js';
import { catchAsync } from '../../utils/catchAsync.js';
import { getMonthlyAiUsageReport, setCreditBalance } from '../../services/aiUsage.service.js';
import { ALLOWED_MODELS, getAiSettings, updateAiSettings } from '../../services/aiSettings.service.js';
import { ApiError } from '../../utils/ApiError.js';

const router = express.Router();

/** Settings as the admin panel sees them, plus the models it may choose from. */
async function settingsPayload() {
  const settings = await getAiSettings();
  return { ...settings, allowedModels: ALLOWED_MODELS };
}

// AI on/off, model, monthly budget and alert thresholds — managed by admins
// from the panel (AI Usage → Settings); applied immediately, no deploy.
router.get(
  '/ai/settings',
  authMiddleware,
  catchAsync(async (_req: Request, res: Response) => {
    res.status(200).json({
      success: true,
      message: 'AI settings retrieved.',
      code: 200,
      data: await settingsPayload(),
      meta: { timestamp: new Date().toISOString() },
    });
  })
);

router.put(
  '/ai/settings',
  authMiddleware,
  validate(aiValidation.updateAiSettings),
  catchAsync(async (req: AuthenticatedRequest, res: Response) => {
    const { enabled, monthlyBudgetUsd, alertThresholds, model } = req.body;
    if (!ALLOWED_MODELS.some((m) => m.id === model)) {
      throw new ApiError(400, `Model must be one of: ${ALLOWED_MODELS.map((m) => m.id).join(', ')}`);
    }
    const adminId = Number.isInteger(req.user?.id) ? Number(req.user.id) : null;
    await updateAiSettings(
      { enabled, monthlyBudgetUsd: Number(monthlyBudgetUsd), alertThresholds: alertThresholds.map(Number), model },
      adminId
    );

    res.status(200).json({
      success: true,
      message: 'AI settings updated.',
      code: 200,
      data: await settingsPayload(),
      meta: { timestamp: new Date().toISOString() },
    });
  })
);

router.get(
  '/ai/usage',
  authMiddleware,
  validate(aiValidation.aiUsageQuery),
  catchAsync(async (req: Request, res: Response) => {
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    const report = await getMonthlyAiUsageReport(month);

    res.status(200).json({
      success: true,
      message: 'AI usage report retrieved.',
      code: 200,
      data: report,
      meta: { timestamp: new Date().toISOString() },
    });
  })
);

// Records the prepaid credit balance read off the Anthropic Console (there's
// no API for it), so the AI Usage page can show what's left.
router.put(
  '/ai/credit',
  authMiddleware,
  validate(aiValidation.setCreditBalance),
  catchAsync(async (req: AuthenticatedRequest, res: Response) => {
    const adminId = Number.isInteger(req.user?.id) ? Number(req.user.id) : null;
    await setCreditBalance(Number(req.body.balanceUsd), adminId);
    const report = await getMonthlyAiUsageReport();

    res.status(200).json({
      success: true,
      message: 'AI credit balance updated.',
      code: 200,
      data: report,
      meta: { timestamp: new Date().toISOString() },
    });
  })
);

export default router;
