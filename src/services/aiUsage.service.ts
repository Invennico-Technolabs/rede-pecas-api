import { logger } from '../config/logger.js';
import {
  claimBudgetAlert,
  getMonthBounds,
  getMonthSpendUsd,
  getMonthlyUsageBreakdown,
  insertAiUsageLog,
} from '../models/aiUsage.model.js';
import { createAlert } from '../models/alert.model.js';
import {
  getEstimatedSpendBetween,
  getLatestCreditBalance,
  insertCreditBalance,
  type AiCreditBalance,
} from '../models/aiCredit.model.js';
import { notifyAdminsWithTemplate } from './whatsapp.service.js';
import { getAiSettings } from './aiSettings.service.js';
import { ceilToHour, floorToHour, getBilledCost, isBillingAvailable } from './anthropicBilling.service.js';

export interface AnthropicTokenUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

// Rates in USD per 1M tokens. `long` is a second rate card some models switch
// to when the whole prompt (input + cache read + cache write) is above a size.
interface ModelRate {
  input: number;
  output: number;
  long?: { abovePromptTokens: number; input: number; output: number };
  /** Cache-read price as a fraction of input; 0.1 unless the model differs. */
  cacheReadMultiplier?: number;
}

const MODEL_RATES_PER_MILLION: Record<string, ModelRate> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, long: { abovePromptTokens: 100_000, input: 0.5, output: 2.5 } },
  // Sonnet 5.5's cache reads are $0.10/MTok (0.05x input), not the usual 0.1x.
  'claude-sonnet-5-5': { input: 2.0, output: 10.0, cacheReadMultiplier: 0.05 },
  'claude-haiku-4-5-20251001': { input: 1.0, output: 5.0 },
  'claude-3-5-haiku-20241022': { input: 0.8, output: 4.0 },
  'claude-sonnet-4-20250514': { input: 3.0, output: 15.0 },
  'claude-sonnet-4-5-20250929': { input: 3.0, output: 15.0 },
};

const DEFAULT_RATE: ModelRate = { input: 3.0, output: 15.0 };

/**
 * Estimates USD cost for a single Anthropic Messages API response, accounting
 * for prompt caching discounts (0.1x for cache reads, 1.25x for cache writes).
 */
export function estimateAnthropicCostUsd(model: string, usage?: AnthropicTokenUsage | null): number {
  if (!usage) return 0;
  const modelRate = MODEL_RATES_PER_MILLION[model] ?? DEFAULT_RATE;
  const inputTokens = usage.input_tokens ?? 0;
  const outputTokens = usage.output_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const cacheCreate = usage.cache_creation_input_tokens ?? 0;

  const promptTokens = inputTokens + cacheRead + cacheCreate;
  const rate =
    modelRate.long && promptTokens > modelRate.long.abovePromptTokens ? modelRate.long : modelRate;

  const cost =
    (inputTokens * rate.input +
      outputTokens * rate.output +
      cacheRead * rate.input * (modelRate.cacheReadMultiplier ?? 0.1) +
      cacheCreate * rate.input * 1.25) /
    1_000_000;

  return Math.round(cost * 1_000_000) / 1_000_000;
}

/**
 * True when AI may be used right now: switched on in the admin panel's AI
 * Settings AND this month's spend is below the monthly budget set there.
 * Every Claude call site checks this first, so switching AI off (or hitting
 * the cap) degrades them all the same way — back to the scripted flow.
 */
export async function isAiBudgetAvailable(): Promise<boolean> {
  const { enabled, monthlyBudgetUsd: budget } = await getAiSettings();
  if (!enabled) return false;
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

    const { monthlyBudgetUsd: budgetUsd, alertThresholds } = await getAiSettings();
    if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) return;

    const { monthKey } = getMonthBounds();
    const spendUsd = await getMonthSpendUsd(monthKey);
    const pct = (spendUsd / budgetUsd) * 100;

    for (const threshold of alertThresholds) {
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
  const { monthlyBudgetUsd: budgetUsd } = await getAiSettings();
  const bounds = getMonthBounds(monthKey);
  const nowHour = floorToHour(new Date().toISOString());
  const monthEnd = bounds.end < nowHour ? bounds.end : nowHour;

  const [breakdown, billed, balance] = await Promise.all([
    getMonthlyUsageBreakdown(monthKey),
    getBilledCost(bounds.start, monthEnd, true),
    getLatestCreditBalance(),
  ]);
  const credit = balance ? await computeRemainingCredit(balance, nowHour) : null;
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
    // Anthropic's own billed figures for the month (null = no Admin API key,
    // or Anthropic unreachable — the page then shows our estimate only).
    billing: {
      available: isBillingAvailable(),
      billedUsd: billed?.totalUsd ?? null,
      daily: billed?.daily ?? [],
      dataRefreshedAt: billed?.dataRefreshedAt ?? null,
    },
    credit,
  };
}

/**
 * Remaining prepaid credit = the balance an admin last entered minus what
 * was spent since. Uses Anthropic's billed cost for the hours it covers and
 * our own estimate for the edges it doesn't: the part-hour right after the
 * reading (the billed range starts on the next full hour so that spend isn't
 * counted twice) and the time since Anthropic's data was last refreshed.
 * Without an Admin API key the whole figure is our estimate.
 */
async function computeRemainingCredit(balance: AiCreditBalance, nowHour: string) {
  const billedStart = ceilToHour(balance.asOf);
  const billed = await getBilledCost(billedStart, nowHour);

  let spentUsd: number;
  let source: 'anthropic' | 'estimate';
  if (billed) {
    const refreshedUntil = billed.dataRefreshedAt && billed.dataRefreshedAt < nowHour ? billed.dataRefreshedAt : nowHour;
    const coveredUntil = refreshedUntil > billedStart ? refreshedUntil : billedStart;
    const [beforeBilled, afterBilled] = await Promise.all([
      getEstimatedSpendBetween(balance.asOf, billedStart),
      getEstimatedSpendBetween(coveredUntil),
    ]);
    spentUsd = billed.totalUsd + beforeBilled + afterBilled;
    source = 'anthropic';
  } else {
    spentUsd = await getEstimatedSpendBetween(balance.asOf);
    source = 'estimate';
  }

  return {
    enteredBalanceUsd: balance.balanceUsd,
    enteredAt: balance.asOf,
    enteredBy: balance.setByName,
    spentSinceUsd: Math.round(spentUsd * 10000) / 10000,
    remainingUsd: Math.max(0, Math.round((balance.balanceUsd - spentUsd) * 100) / 100),
    source,
  };
}

/** Records the prepaid credit balance an admin read off the Anthropic Console. */
export async function setCreditBalance(balanceUsd: number, adminId: number | null): Promise<void> {
  await insertCreditBalance(balanceUsd, adminId);
  logger.info(`[AI USAGE] Credit balance set to $${balanceUsd} by admin ${adminId ?? 'unknown'}`);
}
