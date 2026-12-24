import express from 'express';
import {
  deleteWaitlistRequestHandler,
  getWaitlistHandler,
  notifyWaitlistRequestHandler,
} from '../../controllers/waitlist.controller.js';
import { authMiddleware } from '../../middlewares/auth.js';
import { validate } from '../../middlewares/validate.js';
import { adminValidation } from '../../validations/index.js';

const router = express.Router();

router.get('/waitlist', authMiddleware, validate(adminValidation.waitlistQuery), getWaitlistHandler);
router.post('/waitlist/:id/notify', authMiddleware, validate(adminValidation.waitlistParams), notifyWaitlistRequestHandler);
router.delete('/waitlist/:id', authMiddleware, validate(adminValidation.waitlistParams), deleteWaitlistRequestHandler);

export default router;
