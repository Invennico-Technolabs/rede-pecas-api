import { db } from '../config/db.js';

export interface AiSettingsRow {
  enabled: boolean;
  monthlyBudgetUsd: number;
  alertThresholds: number[];
  model: string;
  updatedAt: string;
  updatedByName: string | null;
}

interface RawAiSettingsRow {
  enabled: boolean;
  monthly_budget_usd: string;
  alert_thresholds: number[];
  model: string;
  updated_at: Date;
  updated_by_name: string | null;
}

/** Maps a raw `ai_settings` row (joined with the editor's name) to AiSettingsRow. */
function toRow(r: RawAiSettingsRow): AiSettingsRow {
  return {
    enabled: Boolean(r.enabled),
    monthlyBudgetUsd: Number(r.monthly_budget_usd),
    alertThresholds: (r.alert_thresholds as number[]).map(Number),
    model: r.model,
    updatedAt: new Date(r.updated_at).toISOString(),
    updatedByName: r.updated_by_name ?? null,
  };
}

const SELECT_SETTINGS = `
  SELECT s.enabled, s.monthly_budget_usd, s.alert_thresholds, s.model, s.updated_at, a.name AS updated_by_name
  FROM ai_settings s
  LEFT JOIN admin_users a ON a.id = s.updated_by
  WHERE s.id = 1`;

/**
 * Returns the AI settings row, creating it from `defaults` the first time
 * (ON CONFLICT keeps a concurrent first read from failing).
 */
export async function getOrCreateAiSettings(defaults: {
  enabled: boolean;
  monthlyBudgetUsd: number;
  alertThresholds: number[];
  model: string;
}): Promise<AiSettingsRow> {
  const existing = await db.query<RawAiSettingsRow>(SELECT_SETTINGS);
  if (existing.rows[0]) return toRow(existing.rows[0]);

  await db.query(
    `INSERT INTO ai_settings (id, enabled, monthly_budget_usd, alert_thresholds, model)
     VALUES (1, $1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING`,
    [defaults.enabled, defaults.monthlyBudgetUsd, defaults.alertThresholds, defaults.model]
  );
  const created = await db.query<RawAiSettingsRow>(SELECT_SETTINGS);
  return toRow(created.rows[0]);
}

/** Saves the AI settings (all fields) and records which admin changed them. */
export async function saveAiSettings(
  values: { enabled: boolean; monthlyBudgetUsd: number; alertThresholds: number[]; model: string },
  adminId: number | null
): Promise<void> {
  await db.query(
    `UPDATE ai_settings
     SET enabled = $1, monthly_budget_usd = $2, alert_thresholds = $3, model = $4,
         updated_by = $5, updated_at = NOW()
     WHERE id = 1`,
    [values.enabled, values.monthlyBudgetUsd, values.alertThresholds, values.model, adminId]
  );
}
