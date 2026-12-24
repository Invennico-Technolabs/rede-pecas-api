import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.join(__dirname, '../../.env') });

const requiredEnvVars = [
  'DATABASE_URL',
  'ANTHROPIC_API_KEY',
  'WHATSAPP_TOKEN',
  'WHATSAPP_PHONE_NUMBER_ID',
  'WHATSAPP_VERIFY_TOKEN',
  'JWT_SECRET'
];

for (const envVar of requiredEnvVars) {
  if (!process.env[envVar]) {
    throw new Error(`Config validation error: environment variable ${envVar} is missing.`);
  }
}

// The webhook signature check is mandatory in production. Locally it's
// optional so a dev can drive the webhook with curl/Postman without signing
// payloads — whatsappSignature.ts skips verification when this is unset
// (index.ts logs a boot warning in that case).
if (!process.env.WHATSAPP_APP_SECRET && process.env.NODE_ENV === 'production') {
  throw new Error('Config validation error: environment variable WHATSAPP_APP_SECRET is missing.');
}

export const config = {
  env: process.env.NODE_ENV || 'development',
  port: parseInt(process.env.PORT || '4000', 10),
  appUrl: process.env.APP_URL || 'http://localhost:4000',
  // Root folder for files we keep on disk: customer documents (vehicle
  // photos, payment proofs, proforma/invoice PDFs) and the catalog image
  // library. On Railway set STORAGE_DIR to a mounted Volume's path, or every
  // redeploy wipes these files. Defaults to <project>/storage for local dev.
  storageDir: process.env.STORAGE_DIR
    ? path.resolve(process.env.STORAGE_DIR)
    : path.join(__dirname, '../../storage'),
  db: {
    url: process.env.DATABASE_URL
  },
  redis: {
    url: process.env.REDIS_URL || 'redis://localhost:6379'
  },
  anthropic: {
    apiKey: process.env.ANTHROPIC_API_KEY,
    // Optional Admin API key (sk-ant-admin…) — only used to read real billed
    // cost from Anthropic's Cost API for the AI Usage page. Unset = estimate only.
    adminApiKey: process.env.ANTHROPIC_ADMIN_API_KEY || null,
    // FIRST-BOOT DEFAULTS ONLY. The live values (AI on/off, model, budget,
    // alert thresholds) live in the ai_settings table and are edited from the
    // admin panel — read them via aiSettings.service.ts's getAiSettings(),
    // never from here. These only seed that row the first time it's read.
    defaults: {
      enabled: process.env.AI_ENABLED !== 'false',
      model: process.env.AI_MODEL || 'claude-haiku-5-5',
      monthlyBudgetUsd: parseFloat(process.env.AI_MONTHLY_BUDGET_USD || '30'),
      alertThresholds: (process.env.AI_ALERT_THRESHOLDS || '80,90,100')
        .split(',')
        .map((s) => parseInt(s.trim(), 10))
        .filter((n) => Number.isFinite(n) && n > 0 && n <= 100),
    },
  },
  whatsapp: {
    token: process.env.WHATSAPP_TOKEN,
    phoneNumberId: process.env.WHATSAPP_PHONE_NUMBER_ID,
    verifyToken: process.env.WHATSAPP_VERIFY_TOKEN,
    appSecret: process.env.WHATSAPP_APP_SECRET,
    graphApiUrl: process.env.WHATSAPP_GRAPH_API_URL || 'https://graph.facebook.com/v19.0',
  },
  jwt: {
    secret: process.env.JWT_SECRET,
    accessExpirationMinutes: parseInt(process.env.JWT_ACCESS_EXPIRATION_MINUTES || '60', 10),
    refreshExpirationDays: parseInt(process.env.JWT_REFRESH_EXPIRATION_DAYS || '30', 10)
  },
  nhtsa: {
    apiUrl: process.env.NHTSA_API_URL || 'https://vpic.nhtsa.dot.gov/api/vehicles/decodevin'
  }
};
