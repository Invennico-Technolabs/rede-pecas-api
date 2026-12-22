import { db } from '../config/db.js';

export interface AiUsageLogInput {
  customerPhone?: string | null;
  model: string;
  callType: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheCreationTokens?: number;
  estimatedCostUsd: number;
}

/**
 * Resolves the UTC [start, end) date range for a `YYYY-MM` month key
 * (defaulting to the current UTC month).
 */
export function getMonthBounds(monthKey?: string): { monthKey: string; start: string; end: string } {
  const now = new Date();
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth() + 1;

  if (monthKey && /^\d{4}-\d{2}$/.test(monthKey)) {
    const [y, m] = monthKey.split('-').map(Number);
    if (m >= 1 && m <= 12) {
      year = y;
      month = m;
    }
  }

  const normalizedKey = `${year}-${String(month).padStart(2, '0')}`;
  const start = new Date(Date.UTC(year, month - 1, 1)).toISOString();
  const end = new Date(Date.UTC(year, month, 1)).toISOString();
  return { monthKey: normalizedKey, start, end };
}

/**
 * Inserts a single Anthropic API usage record into `ai_usage_logs`.
 */
export async function insertAiUsageLog(entry: AiUsageLogInput): Promise<void> {
  await db.query(
    `INSERT INTO ai_usage_logs (
       customer_phone, model, call_type, input_tokens, output_tokens,
       cache_read_tokens, cache_creation_tokens, estimated_cost_usd
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      entry.customerPhone ?? null,
      entry.model,
      entry.callType,
      entry.inputTokens,
      entry.outputTokens,
      entry.cacheReadTokens ?? 0,
      entry.cacheCreationTokens ?? 0,
      entry.estimatedCostUsd,
    ]
  );
}

/**
 * Returns total estimated USD spend for the given `YYYY-MM` month.
 */
export async function getMonthSpendUsd(monthKey?: string): Promise<number> {
  const { start, end } = getMonthBounds(monthKey);
  const { rows } = await db.query<{ total: string | null }>(
    `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS total
     FROM ai_usage_logs
     WHERE created_at >= $1 AND created_at < $2`,
    [start, end]
  );
  return Number(rows[0]?.total ?? 0);
}

/**
 * Forgets which budget alerts were already sent this month, so they fire
 * again against a new budget (e.g. raised mid-month after the 100% alert).
 */
export async function clearBudgetAlertsForMonth(monthKey: string): Promise<void> {
  await db.query('DELETE FROM ai_budget_alerts WHERE month_key = $1', [monthKey]);
}

/**
 * Idempotently claims a monthly budget-threshold alert so each threshold
 * (e.g. 80%, 90%, 100%) is sent at most once per calendar month.
 */
export async function claimBudgetAlert(
  monthKey: string,
  thresholdPct: number,
  spendUsd: number,
  budgetUsd: number
): Promise<boolean> {
  const { rows } = await db.query<{ id: number }>(
    `INSERT INTO ai_budget_alerts (month_key, threshold_pct, spend_usd, budget_usd)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (month_key, threshold_pct) DO NOTHING
     RETURNING id`,
    [monthKey, thresholdPct, spendUsd, budgetUsd]
  );
  return rows.length > 0;
}

/**
 * Aggregates monthly AI usage by call type, model, and day for admin reporting.
 */
export async function getMonthlyUsageBreakdown(monthKey?: string): Promise<{
  monthKey: string;
  totalCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  spendUsd: number;
  byCallType: { callType: string; calls: number; spendUsd: number }[];
  byModel: { model: string; calls: number; spendUsd: number }[];
  daily: { date: string; calls: number; spendUsd: number }[];
  alertsSent: { thresholdPct: number; spendUsd: number; sentAt: string }[];
}> {
  const bounds = getMonthBounds(monthKey);

  const [totalsRes, byTypeRes, byModelRes, dailyRes, alertsRes] = await Promise.all([
    db.query(
      `SELECT
         COUNT(*)::int AS total_calls,
         COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
         COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
         COALESCE(SUM(cache_read_tokens), 0)::bigint AS cache_read_tokens,
         COALESCE(SUM(estimated_cost_usd), 0) AS spend_usd
       FROM ai_usage_logs
       WHERE created_at >= $1 AND created_at < $2`,
      [bounds.start, bounds.end]
    ),
    db.query(
      `SELECT call_type, COUNT(*)::int AS calls, COALESCE(SUM(estimated_cost_usd), 0) AS spend_usd
       FROM ai_usage_logs
       WHERE created_at >= $1 AND created_at < $2
       GROUP BY call_type
       ORDER BY spend_usd DESC`,
      [bounds.start, bounds.end]
    ),
    db.query(
      `SELECT model, COUNT(*)::int AS calls, COALESCE(SUM(estimated_cost_usd), 0) AS spend_usd
       FROM ai_usage_logs
       WHERE created_at >= $1 AND created_at < $2
       GROUP BY model
       ORDER BY spend_usd DESC`,
      [bounds.start, bounds.end]
    ),
    db.query(
      `SELECT TO_CHAR(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS date,
              COUNT(*)::int AS calls,
              COALESCE(SUM(estimated_cost_usd), 0) AS spend_usd
       FROM ai_usage_logs
       WHERE created_at >= $1 AND created_at < $2
       GROUP BY 1
       ORDER BY 1 ASC`,
      [bounds.start, bounds.end]
    ),
    db.query(
      `SELECT threshold_pct, spend_usd, sent_at
       FROM ai_budget_alerts
       WHERE month_key = $1
       ORDER BY threshold_pct ASC`,
      [bounds.monthKey]
    ),
  ]);

  const totals = totalsRes.rows[0];
  return {
    monthKey: bounds.monthKey,
    totalCalls: Number(totals?.total_calls ?? 0),
    inputTokens: Number(totals?.input_tokens ?? 0),
    outputTokens: Number(totals?.output_tokens ?? 0),
    cacheReadTokens: Number(totals?.cache_read_tokens ?? 0),
    spendUsd: Number(totals?.spend_usd ?? 0),
    byCallType: byTypeRes.rows.map((r) => ({
      callType: r.call_type,
      calls: Number(r.calls),
      spendUsd: Number(r.spend_usd),
    })),
    byModel: byModelRes.rows.map((r) => ({
      model: r.model,
      calls: Number(r.calls),
      spendUsd: Number(r.spend_usd),
    })),
    daily: dailyRes.rows.map((r) => ({
      date: r.date,
      calls: Number(r.calls),
      spendUsd: Number(r.spend_usd),
    })),
    alertsSent: alertsRes.rows.map((r) => ({
      thresholdPct: Number(r.threshold_pct),
      spendUsd: Number(r.spend_usd),
      sentAt: r.sent_at,
    })),
  };
}
