import { db } from '../config/db.js';
import { getMessages, type Messages } from '../i18n/messages.js';

export interface AdminAlert {
  id: number;
  type: string;
  order_number: string | null;
  message: string; // English
  message_pt: string | null; // Portuguese; null on alerts from before it was stored
  read_at: Date | null;
  created_at: Date;
}

/**
 * Inserts a new row into `admin_alerts` for the in-panel notification feed —
 * called on payment-proof-received, in-person-payment-requested, order-status
 * and supplier-inquiry events. `orderNumber` is null for alerts not tied to
 * an order (a supplier inquiry happens before any order exists). `build` runs
 * once per language, so the panel can show the alert in the admin's own.
 */
export async function createAlert(type: string, orderNumber: string | null, build: (m: Messages, locale: 'pt' | 'en') => string): Promise<void> {
  await db.query(
    `INSERT INTO admin_alerts (type, order_number, message, message_pt) VALUES ($1, $2, $3, $4)`,
    [type, orderNumber, build(getMessages('en'), 'en'), build(getMessages('pt'), 'pt')]
  );
}

/**
 * Fetches the newest 100 rows from `admin_alerts`, most recent first, for the
 * admin panel's alert feed.
 */
export async function getAlerts(): Promise<AdminAlert[]> {
  const { rows } = await db.query(
    `SELECT * FROM admin_alerts ORDER BY created_at DESC LIMIT 100`
  );
  return rows;
}

/**
 * Stamps `read_at` on the given `admin_alerts` row so it's treated as
 * dismissed by the panel.
 */
export async function markAlertRead(id: number): Promise<void> {
  await db.query(`UPDATE admin_alerts SET read_at = NOW() WHERE id = $1 AND read_at IS NULL`, [id]);
}

/** Stamps `read_at` on every unread alert, for the panel's "mark all read". */
export async function markAllAlertsRead(): Promise<void> {
  await db.query(`UPDATE admin_alerts SET read_at = NOW() WHERE read_at IS NULL`);
}

/** Counts unread alerts, for the panel's bell badge (the list itself is capped at 100). */
export async function countUnreadAlerts(): Promise<number> {
  const { rows } = await db.query(`SELECT COUNT(*)::int AS count FROM admin_alerts WHERE read_at IS NULL`);
  return rows[0].count;
}
