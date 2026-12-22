import { db } from '../config/db.js';

export interface AiCreditBalance {
  balanceUsd: number;
  asOf: string;
  setByName: string | null;
}

/**
 * Returns the most recent credit balance an admin entered, or null if none
 * has been entered yet.
 */
export async function getLatestCreditBalance(): Promise<AiCreditBalance | null> {
  const { rows } = await db.query(
    `SELECT b.balance_usd, b.as_of, a.name AS set_by_name
     FROM ai_credit_balances b
     LEFT JOIN admin_users a ON a.id = b.set_by
     ORDER BY b.as_of DESC, b.id DESC
     LIMIT 1`
  );
  const row = rows[0];
  if (!row) return null;
  return {
    balanceUsd: Number(row.balance_usd),
    asOf: new Date(row.as_of).toISOString(),
    setByName: row.set_by_name ?? null,
  };
}

/**
 * Records a new credit balance reading (taken now). Earlier readings are
 * kept as history; only the latest is used.
 */
export async function insertCreditBalance(balanceUsd: number, adminId: number | null): Promise<void> {
  await db.query(
    `INSERT INTO ai_credit_balances (balance_usd, set_by) VALUES ($1, $2)`,
    [balanceUsd, adminId]
  );
}

/**
 * Sums our own estimated AI spend (`ai_usage_logs`) logged in [from, to) —
 * `to` omitted means up to now. Used to fill the edges Anthropic's billed
 * data doesn't cover yet, or as the whole figure without an Admin API key.
 */
export async function getEstimatedSpendBetween(from: string, to?: string): Promise<number> {
  const { rows } = await db.query(
    `SELECT COALESCE(SUM(estimated_cost_usd), 0) AS spend_usd
     FROM ai_usage_logs
     WHERE created_at >= $1 AND ($2::timestamptz IS NULL OR created_at < $2)`,
    [from, to ?? null]
  );
  return Number(rows[0]?.spend_usd ?? 0);
}
