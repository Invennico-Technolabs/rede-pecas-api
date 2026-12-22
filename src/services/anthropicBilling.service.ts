import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config/config.js';
import { logger } from '../config/logger.js';
import { getJSON, setJSON } from './cache.service.js';

// Anthropic's real billed cost (Cost API, Admin API key). Only feeds the AI
// Usage page — the $30 hard cap keeps using our own per-call estimate, since
// billed data lags by hours and a cap has to react immediately.

const adminClient = config.anthropic.adminApiKey
  ? new Anthropic({ apiKey: config.anthropic.adminApiKey })
  : null;

// The Cost API asks for polling at about once a minute; its data lags by
// hours anyway, so 10 minutes loses nothing.
const CACHE_TTL_SECONDS = 10 * 60;
const MAX_RANGE_MS = 31 * 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

export interface BilledCost {
  totalUsd: number;
  daily: { date: string; usd: number }[];
  /** Anthropic's data is complete up to this time; null if not reported. */
  dataRefreshedAt: string | null;
}

/** True when an Admin API key is configured, so real billed cost can be read. */
export function isBillingAvailable(): boolean {
  return adminClient !== null;
}

/**
 * Rounds a timestamp down to its UTC hour — the API rounds range ends down
 * anyway, and a stable `endingAt` is what lets the 10-minute cache hit.
 */
export function floorToHour(iso: string): string {
  const ms = new Date(iso).getTime();
  return new Date(Math.floor(ms / HOUR_MS) * HOUR_MS).toISOString();
}

/** Rounds a timestamp up to the next full UTC hour (unchanged if already on one). */
export function ceilToHour(iso: string): string {
  const ms = new Date(iso).getTime();
  return new Date(Math.ceil(ms / HOUR_MS) * HOUR_MS).toISOString();
}

/**
 * Fetches one Cost API window (≤ 31 days). With `daily`, rows come back per
 * UTC day; without, a single row aggregates the window. `amount` is in
 * cents as a decimal string.
 */
async function fetchWindow(
  client: Anthropic,
  startingAt: string,
  endingAt: string,
  daily: boolean
): Promise<BilledCost> {
  const firstPage = await client.beta.organization.analytics.cost.list({
    starting_at: startingAt,
    ending_at: endingAt,
    ...(daily ? { time_bucket_width: '1d' as const, limit: 1000 } : {}),
  });

  const byDate = new Map<string, number>();
  let totalCents = 0;
  for await (const page of firstPage.iterPages()) {
    for (const row of page.data) {
      const cents = Number(row.cost.amount) || 0;
      totalCents += cents;
      const date = row.starting_at.slice(0, 10);
      byDate.set(date, (byDate.get(date) ?? 0) + cents);
    }
  }

  return {
    totalUsd: totalCents / 100,
    daily: [...byDate.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, cents]) => ({ date, usd: cents / 100 })),
    // Normalised to toISOString() so it compares as a string with our own timestamps.
    dataRefreshedAt: firstPage.data_refreshed_at ? new Date(firstPage.data_refreshed_at).toISOString() : null,
  };
}

/**
 * Returns Anthropic's billed cost for [startingAt, endingAt), splitting the
 * range into the API's 31-day windows. Cached for 10 minutes. Returns null
 * when no Admin API key is configured or Anthropic can't be reached — the
 * caller falls back to our own estimate.
 */
export async function getBilledCost(startingAt: string, endingAt: string, daily = false): Promise<BilledCost | null> {
  if (!adminClient) return null;
  if (new Date(startingAt).getTime() >= new Date(endingAt).getTime()) {
    return { totalUsd: 0, daily: [], dataRefreshedAt: null };
  }

  const cacheKey = `ai_billing:${daily ? 'daily' : 'total'}:${startingAt}:${endingAt}`;
  const cached = await getJSON<BilledCost>(cacheKey);
  if (cached) return cached;

  try {
    const result: BilledCost = { totalUsd: 0, daily: [], dataRefreshedAt: null };
    let windowStart = new Date(startingAt).getTime();
    const end = new Date(endingAt).getTime();

    while (windowStart < end) {
      const windowEnd = Math.min(windowStart + MAX_RANGE_MS, end);
      const part = await fetchWindow(
        adminClient,
        new Date(windowStart).toISOString(),
        new Date(windowEnd).toISOString(),
        daily
      );
      result.totalUsd += part.totalUsd;
      result.daily.push(...part.daily);
      // The oldest refresh time across windows is what's safe to rely on.
      if (part.dataRefreshedAt && (!result.dataRefreshedAt || part.dataRefreshedAt < result.dataRefreshedAt)) {
        result.dataRefreshedAt = part.dataRefreshedAt;
      }
      windowStart = windowEnd;
    }

    result.totalUsd = Math.round(result.totalUsd * 10000) / 10000;
    await setJSON(cacheKey, result, CACHE_TTL_SECONDS);
    return result;
  } catch (err) {
    logger.error('[AI BILLING] Failed to read billed cost from Anthropic Cost API', err);
    return null;
  }
}
