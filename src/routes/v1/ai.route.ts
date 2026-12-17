import express, { Request, Response } from 'express';
import { authMiddleware } from '../../middlewares/auth.js';
import { catchAsync } from '../../utils/catchAsync.js';
import { getMonthlyAiUsageReport } from '../../services/aiUsage.service.js';

const router = express.Router();

router.get(
  '/ai/usage',
  authMiddleware,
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

export default router;
