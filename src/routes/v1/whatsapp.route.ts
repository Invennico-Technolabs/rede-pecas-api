import express from 'express';
import { verifyWebhook, receiveWebhookMessage } from '../../controllers/whatsapp.controller.js';
import { verifyWhatsAppSignature } from '../../middlewares/whatsappSignature.js';
import { config } from '../../config/config.js';

const router = express.Router();

router.get('/', verifyWebhook);
router.post('/', verifyWhatsAppSignature, receiveWebhookMessage);

// Registered only in dry-run mode (never in production — config.ts refuses
// that combination). scripts/agent-replay.js calls it first and refuses to
// replay unless it answers, so a forgotten WHATSAPP_DRY_RUN can't make a test
// run send real WhatsApp messages. Answers 404 like any unknown path otherwise.
if (config.whatsapp.dryRun) {
  router.get('/dry/run', (_req, res) => {
    res.status(200).json({ dryRun: true });
  });
}

export default router;
