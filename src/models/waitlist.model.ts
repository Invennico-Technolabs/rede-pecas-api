import type { PoolClient } from 'pg';
import { db } from '../config/db.js';

// Lifecycle of a waitlist request (see the waitlist_requests note in db/schema.sql).
export type WaitlistStatus = 'waiting' | 'notified' | 'ordered' | 'declined';
export const WAITLIST_STATUSES: WaitlistStatus[] = ['waiting', 'notified', 'ordered', 'declined'];

/** One waitlist request as the admin panel lists it. */
export interface WaitlistRequestRow {
  id: number;
  status: WaitlistStatus;
  created_at: Date;
  notified_at: Date | null;
  responded_at: Date | null;
  customer_phone: string;
  customer_name: string | null;
  product_id: number; // the offer (product_suppliers.id)
  product_name: string;
  reference: string | null;
  supplier: string | null;
  price: number;
  quantity: number; // current stock of the offer
  active: boolean; // offer and product both active
  vehicle: string | null; // the customer's most recent vehicle, "Make Model Year"
}

/**
 * Puts a customer on the waitlist for an offer. A new request starts as
 * 'waiting'; an existing one that was already notified/answered goes back to
 * 'waiting' so the customer is told again on the next restock (the old
 * ON CONFLICT DO NOTHING silently skipped them). Returns true when the
 * request is newly waiting, false when it was already waiting.
 */
export async function addToWaitlist(productId: number, phone: string): Promise<boolean> {
  const { rowCount } = await db.query(
    `INSERT INTO waitlist_requests (product_id, customer_phone, status)
     VALUES ($1, $2, 'waiting')
     ON CONFLICT (product_id, customer_phone) DO UPDATE
       SET status = 'waiting', notified_at = NULL, responded_at = NULL, created_at = NOW()
       WHERE waitlist_requests.status <> 'waiting'`,
    [productId, phone]
  );
  return (rowCount ?? 0) > 0;
}

/** Number of customers currently waiting for an offer. */
export async function countWaiting(productId: number): Promise<number> {
  const { rows } = await db.query(
    `SELECT COUNT(*)::int AS count FROM waitlist_requests WHERE product_id = $1 AND status = 'waiting'`,
    [productId]
  );
  return rows[0].count;
}

/**
 * Marks every waiting request for a restocked offer as notified and returns
 * their phones, so each customer is told exactly once. Takes the import's
 * transaction client when called from inside one.
 */
export async function claimWaitingForRestock(productId: number, client: PoolClient | typeof db = db): Promise<string[]> {
  const { rows } = await client.query(
    `UPDATE waitlist_requests
     SET status = 'notified', notified_at = NOW()
     WHERE product_id = $1 AND status = 'waiting'
     RETURNING customer_phone`,
    [productId]
  );
  return rows.map((r: { customer_phone: string }) => r.customer_phone);
}

/** Records the customer's answer to the restock message. */
export async function setWaitlistResponse(productId: number, phone: string, status: 'ordered' | 'declined'): Promise<void> {
  await db.query(
    `UPDATE waitlist_requests SET status = $3, responded_at = NOW()
     WHERE product_id = $1 AND customer_phone = $2`,
    [productId, phone, status]
  );
}

/** Lists waitlist requests (optionally one status), newest first, capped at 500. */
export async function listWaitlistRequests(status?: WaitlistStatus): Promise<WaitlistRequestRow[]> {
  const { rows } = await db.query(
    `SELECT
       w.id, w.status, w.created_at, w.notified_at, w.responded_at, w.customer_phone,
       c.name AS customer_name,
       ps.id AS product_id, p.name AS product_name, p.reference, s.name AS supplier,
       ps.price, ps.quantity, (ps.active AND p.active) AS active,
       v.summary AS vehicle
     FROM waitlist_requests w
     JOIN product_suppliers ps ON ps.id = w.product_id
     JOIN products p ON p.id = ps.product_id
     LEFT JOIN suppliers s ON s.id = ps.supplier_id
     LEFT JOIN customers c ON c.phone = w.customer_phone
     LEFT JOIN LATERAL (
       SELECT concat_ws(' ', make, model, year) AS summary
       FROM vehicles
       WHERE phone = w.customer_phone AND (status IS NULL OR status = 'complete')
       ORDER BY updated_at DESC
       LIMIT 1
     ) v ON true
     WHERE ($1::text IS NULL OR w.status = $1)
     ORDER BY w.created_at DESC
     LIMIT 500`,
    [status ?? null]
  );
  return rows;
}

/** Number of requests per status, for the page tabs and the dashboard card. */
export async function countWaitlistByStatus(): Promise<Record<WaitlistStatus, number>> {
  const { rows } = await db.query(`SELECT status, COUNT(*)::int AS count FROM waitlist_requests GROUP BY status`);
  const counts: Record<WaitlistStatus, number> = { waiting: 0, notified: 0, ordered: 0, declined: 0 };
  for (const row of rows) {
    if (row.status in counts) counts[row.status as WaitlistStatus] = row.count;
  }
  return counts;
}

/** One request by id, with what the admin "notify now" action needs. */
export async function getWaitlistRequest(id: number): Promise<{
  id: number;
  product_id: number;
  customer_phone: string;
  status: WaitlistStatus;
} | null> {
  const { rows } = await db.query(
    `SELECT id, product_id, customer_phone, status FROM waitlist_requests WHERE id = $1`,
    [id]
  );
  return rows[0] ?? null;
}

/** Marks one request notified (admin "notify now"), clearing any earlier answer. */
export async function markWaitlistRequestNotified(id: number): Promise<void> {
  await db.query(
    `UPDATE waitlist_requests SET status = 'notified', notified_at = NOW(), responded_at = NULL WHERE id = $1`,
    [id]
  );
}

/** Deletes one request (admin "remove"). Returns false when it did not exist. */
export async function deleteWaitlistRequest(id: number): Promise<boolean> {
  const { rowCount } = await db.query(`DELETE FROM waitlist_requests WHERE id = $1`, [id]);
  return (rowCount ?? 0) > 0;
}
