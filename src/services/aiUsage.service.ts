import { config } from '../config/config.js';
import { logger } from '../config/logger.js';
import {
  claimBudgetAlert,
  getMonthBounds,
  getMonthSpendUsd,
  getMonthlyUsageBreakdown,
  insertAiUsageLog,
} from '../models/aiUsage.model.js';
import { createAlert } from '../models/alert.model.js';
import { notifyAdminsWithTemplate } from './whatsapp.service.js';

export interface AnthropicTokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

// Rates in USD per 1M tokens.
const MODEL_RATES_PER_MILLION: Record<string, { input: number; output: number }> = {
  'claude-haiku-4-5-20251001': { input: 1.0, output: 5.0 },
  'claude-3-5-haiku-20241022': { input: 0.8, output: 4.0 },
  'claude-sonnet-4-20250514': { input: 3.0, output: 15.0 },
  'claude-sonnet-4-5-20250929': { input: 3.0, output: 15.0 },
};

const DEFAULT_RATE = { input: 3.0, output: 15.0 };

/**
 * Estimates USD cost for a single Anthropic Messages API response, accounting
 * for prompt caching discounts (0.1x for cache reads, 1.25x for cache writes).
 */
export function estimateAnthropicCostUsd(model: string, usage?: AnthropicTokenUsage | null): number {
  if (!usage) return 0;
  const rate = MODEL_RATES_PER_MILLION[model] ?? DEFAULT_RATE;
  const inputTokens = usage.input_tokens ?? 0;
  const outputTokens = usage.output_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheCreate = usage.cache_creation_input_tokens ?? 0;

  const cost =
    (inputTokens * rate.input +
      outputTokens * rate.output +
      cacheRead * rate.input * 0.1 +
      cacheCreate * rate.input * 1.25) /
    1_000_000;

  return Math.round(cost * 1_000_000) / 1_000_000;
}

/**
 * Returns true if the current month's AI spend is strictly below the
 * configured `AI_MONTHLY_BUDGET_USD` cap.
 */
export async function isAiBudgetAvailable(): Promise<boolean> {
  const budget = config.anthropic.monthlyBudgetUsd;
  if (!Number.isFinite(budget) || budget <= 0) return false;

  try {
    const spend = await getMonthSpendUsd();
    return spend < budget;
  } catch (err) {
    logger.error('[AI USAGE] Failed to check monthly budget; failing open', err);
    return true;
  }
}

/**
 * Records an Anthropic API call's token usage & cost, and dispatches
 * once-per-month admin alerts (DB + WhatsApp) when configured budget
 * thresholds (default 80%, 90%, 100%) are crossed.
 */
export async function recordAiUsage(params: {
  phone?: string | null;
  model: string;
  callType: string;
  usage?: AnthropicTokenUsage | null;
}): Promise<void> {
  const usage = params.usage;
  if (!usage) return;

  const estimatedCostUsd = estimateAnthropicCostUsd(params.model, usage);
  try {
    await insertAiUsageLog({
      customerPhone: params.phone ?? null,
      model: params.model,
      callType: params.callType,
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheCreationTokens: usage.cache_creation_input_tokens ?? 0,
      estimatedCostUsd,
    });

    const budgetUsd = config.anthropic.monthlyBudgetUsd;
    if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) return;

    const { monthKey } = getMonthBounds();
    const spendUsd = await getMonthSpendUsd(monthKey);
    const pct = (spendUsd / budgetUsd) * 100;

    for (const threshold of config.anthropic.alertThresholds) {
      if (pct < threshold) continue;
      const claimed = await claimBudgetAlert(monthKey, threshold, spendUsd, budgetUsd);
      if (!claimed) continue;

      const isHardCap = threshold >= 100;
      const alertMsg = isHardCap
        ? `🚨 AI monthly budget limit reached (${spendUsd.toFixed(2)} / ${budgetUsd.toFixed(2)} USD for ${monthKey}). AI calls are paused until next month or a budget increase.`
        : `⚠️ AI monthly usage reached ${threshold}% (${spendUsd.toFixed(2)} / ${budgetUsd.toFixed(2)} USD for ${monthKey}).`;

      await createAlert('ai_budget_alert', null, alertMsg);
      await notifyAdminsWithTemplate(
        {
          templateName: 'admin_general_alert',
          bodyParams: ['AI Budget Alert', `${threshold}% (${monthKey})`, alertMsg],
          fallbackText: alertMsg,
        },
        'AI budget alert'
      );
    }
  } catch (err) {
    logger.error('[AI USAGE] Failed to record AI usage', err);
  }
}

/**
 * Returns the full monthly AI usage & budget report for the admin API.
 */
export async function getMonthlyAiUsageReport(monthKey?: string) {
  const budgetUsd = config.anthropic.monthlyBudgetUsd;
  const breakdown = await getMonthlyUsageBreakdown(monthKey);
  const remainingUsd = Math.max(0, Math.round((budgetUsd - breakdown.spendUsd) * 10000) / 10000);
  const percentUsed = budgetUsd > 0 ? Math.round((breakdown.spendUsd / budgetUsd) * 10000) / 100 : 100;

  return {
    month: breakdown.monthKey,
    budgetUsd,
    spendUsd: Math.round(breakdown.spendUsd * 10000) / 10000,
    remainingUsd,
    percentUsed,
    limitReached: breakdown.spendUsd >= budgetUsd,
    totalCalls: breakdown.totalCalls,
    tokens: {
      input: breakdown.inputTokens,
      output: breakdown.outputTokens,
      cacheRead: breakdown.cacheReadTokens,
    },
    byCallType: breakdown.byCallType,
    byModel: breakdown.byModel,
    daily: breakdown.daily,
    alertsSent: breakdown.alertsSent,
  };
}
