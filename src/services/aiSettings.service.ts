import { config } from '../config/config.js';
import { logger } from '../config/logger.js';
import { getOrCreateAiSettings, saveAiSettings, type AiSettingsRow } from '../models/aiSettings.model.js';
import { clearBudgetAlertsForMonth, getMonthBounds } from '../models/aiUsage.model.js';

// The AI controls admins manage from the panel (AI Usage → Settings): AI
// on/off, model, monthly budget, alert thresholds. Read on every AI call, so
// they're cached in-process for a few seconds; a save clears the cache, so
// this API instance applies a change immediately. (Single-instance deploy —
// a second instance would pick it up within CACHE_MS.)

const CACHE_MS = 15_000;

/** Models an admin may pick. Anything else is rejected by the API. */
export const ALLOWED_MODELS = [
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', inputPerMTok: 0.1, outputPerMTok: 0.5 },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', inputPerMTok: 2, outputPerMTok: 10 },
] as const;

export type AiSettings = AiSettingsRow;

let cached: { value: AiSettings; at: number } | null = null;

/**
 * Current AI settings. If the database can't be read, falls back to the env
 * defaults (logged) rather than breaking every message — the budget check
 * still protects spend because it reads ai_usage_logs from the same DB.
 */
export async function getAiSettings(): Promise<AiSettings> {
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  try {
    const value = await getOrCreateAiSettings(config.anthropic.defaults);
    // A model removed from ALLOWED_MODELS since it was saved falls back to the default.
    if (!ALLOWED_MODELS.some((m) => m.id === value.model)) {
      logger.warn(`[AI SETTINGS] Saved model "${value.model}" is not allowed — using ${config.anthropic.defaults.model}`);
      value.model = config.anthropic.defaults.model;
    }
    cached = { value, at: Date.now() };
    return value;
  } catch (err) {
    logger.error('[AI SETTINGS] Could not read ai_settings — using env defaults', err);
    return { ...config.anthropic.defaults, updatedAt: new Date(0).toISOString(), updatedByName: null };
  }
}

/** Saves new AI settings from the admin panel and applies them immediately. */
export async function updateAiSettings(
  values: { enabled: boolean; monthlyBudgetUsd: number; alertThresholds: number[]; model: string },
  adminId: number | null
): Promise<AiSettings> {
  const alertThresholds = [...new Set(values.alertThresholds)].sort((a, b) => a - b);
  const before = await getAiSettings();
  await saveAiSettings({ ...values, alertThresholds }, adminId);
  cached = null;
  // A new budget re-arms this month's 80/90/100% alerts against it —
  // otherwise, after the 100% alert, a raised budget would never warn again.
  if (before.monthlyBudgetUsd !== values.monthlyBudgetUsd) {
    await clearBudgetAlertsForMonth(getMonthBounds().monthKey);
  }
  logger.info(
    `[AI SETTINGS] Updated by admin ${adminId ?? 'unknown'}: enabled=${values.enabled} model=${values.model} budget=$${values.monthlyBudgetUsd} thresholds=${alertThresholds.join(',')}`
  );
  return getAiSettings();
}
