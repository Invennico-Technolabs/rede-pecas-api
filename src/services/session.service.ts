import { createHash } from 'crypto';
import { Product } from '../models/product.model.js';
import {
  setString,
  getString,
  setJSON,
  getJSON,
  setFlag,
  setPersistentFlag,
  hasKey,
  claimKey,
  getTTL,
  setStringKeepTTL,
  deleteKey
} from './cache.service.js';
import { logCustomerMessage } from '../models/conversation.model.js';
import { logger } from '../config/logger.js';

// Re-exported so existing `import { redisReady } from './session.service.js'`
// call sites keep working — the client itself now lives in cache.service.ts.
export { redisReady } from './cache.service.js';

// --- Pending product search-results list -----------------------------------

/**
 * Stores the product search-results list a customer was just shown, so a
 * subsequent list-tap or typed digit can be resolved back to a specific product.
 */
export const savePendingOptions = (phone: string, options: any[]): Promise<void> => setJSON(`options:${phone}`, options);

/**
 * Retrieves the pending product search-results list for a phone, if any is still cached.
 */
export const getPendingOptions = (phone: string): Promise<any[] | null> => getJSON(`options:${phone}`);

/**
 * Removes the pending product search-results list once it's been resolved or superseded.
 */
export const clearPendingOptions = (phone: string): Promise<void> => deleteKey(`options:${phone}`);

// --- Multi-product basket ---------------------------------------------------

export interface BasketItemDraft {
  product: Product;
  service: { name: string; price: number } | null;
  // The search phrase this product was picked from — saved on the order so
  // an alternatives search re-runs it if admin marks the product unavailable.
  query?: string;
}

export interface UnmatchedBasketItem {
  query: string;                  // the raw phrase that didn't match any in-stock product
  candidateId: number | null;     // an out-of-stock (zero-qty) product that matched, if any — waitlist-eligible
  candidateName: string | null;
}

export interface PendingBasket {
  queue: string[];           // product-name phrases not yet searched/resolved
  items: BasketItemDraft[];  // resolved so far
  // The one part-type choice (OEM/Aftermarket/New/Second Hand) for this
  // order, asked once before search and applied to every item in it — never
  // asked again per item. Empty string until the part-type step resolves it.
  partType: string;
  // Phrases that found no in-stock match while working through the queue —
  // accumulated silently (no per-item message) so the customer gets one
  // consolidated notice/waitlist-offer once the whole queue is drained,
  // instead of a repeated back-and-forth per failed item.
  unmatched: UnmatchedBasketItem[];
  // The phrase whose results list is currently on screen — copied onto the
  // item the customer picks from it (BasketItemDraft.query).
  currentQuery?: string;
}

// --- Vehicle read from a document photo, awaiting the customer's Sim/Não ----

/** The vehicle the photo flow just saved and asked the customer to confirm. */
export interface PendingVehicleConfirm {
  vehicleId: number;
  description: string;
}

/**
 * Remembers which saved vehicle the Sim/Não buttons refer to, so the sales
 * agent can remove exactly that row if the customer says it's wrong.
 */
export const savePendingVehicleConfirm = (phone: string, pending: PendingVehicleConfirm): Promise<void> =>
  setJSON(`vehicleConfirm:${phone}`, pending);

/**
 * Retrieves the vehicle awaiting the customer's confirmation, if any.
 */
export const getPendingVehicleConfirm = (phone: string): Promise<PendingVehicleConfirm | null> =>
  getJSON(`vehicleConfirm:${phone}`);

/**
 * Removes the pending vehicle confirmation once answered.
 */
export const clearPendingVehicleConfirm = (phone: string): Promise<void> => deleteKey(`vehicleConfirm:${phone}`);

// --- Vehicle the customer is buying for --------------------------------------

/**
 * Remembers which saved vehicle the customer is buying for. Set through
 * vehicle.service's selectVehicle, which also drops the previous car's results.
 */
export const saveSelectedVehicleId = (phone: string, vehicleId: number): Promise<void> =>
  setJSON(`selectedVehicle:${phone}`, vehicleId);

/**
 * Retrieves the id of the vehicle the customer is buying for, if one was chosen.
 */
export const getSelectedVehicleId = (phone: string): Promise<number | null> => getJSON(`selectedVehicle:${phone}`);

/** Deletes the last search's offers and out-of-stock match (and the offers' timestamp). */
export async function clearSearchLeftovers(phone: string): Promise<void> {
  await Promise.all([
    deleteKey(`ai_last_offers:${phone}`),
    deleteKey(`ai_last_offers_at:${phone}`),
    deleteKey(`ai_last_oos:${phone}`),
    deleteKey(`ai_last_shown:${phone}`),
  ]);
}

// --- Vehicle document photo the customer chose to send ----------------------

/**
 * Remembers that the customer chose to add a vehicle by photo. Only then is a
 * photo read as a vehicle document. No time limit: it ends when a vehicle is
 * saved, or the customer picks VIN, manual entry or a payment method.
 */
export const expectVehiclePhoto = (phone: string): Promise<void> => setPersistentFlag(`vehiclePhoto:${phone}`);

/**
 * True while the vehicle document photo the customer chose to send is awaited.
 */
export const isVehiclePhotoExpected = (phone: string): Promise<boolean> => hasKey(`vehiclePhoto:${phone}`);

/**
 * Stops waiting for the vehicle photo: it was read, or the customer moved on.
 */
export const clearVehiclePhotoExpected = (phone: string): Promise<void> => deleteKey(`vehiclePhoto:${phone}`);

// --- Shared delivery location -----------------------------------------------

/** A WhatsApp location pin, kept until the sales agent saves the address it belongs to. */
export interface SharedLocationPin {
  latitude: number;
  longitude: number;
}

// Long enough for "send pin → bot asks a landmark → customer answers",
// short enough that an old pin can't attach itself to a much later address.
const SHARED_LOCATION_TTL = 60 * 30;

/**
 * Remembers the customer's latest shared location pin, so the coordinates can
 * be stored alongside the readable address when save_customer_profile saves it.
 */
export const saveSharedLocation = (phone: string, pin: SharedLocationPin): Promise<void> =>
  setJSON(`sharedLocation:${phone}`, pin, SHARED_LOCATION_TTL);

/**
 * Retrieves the customer's latest shared location pin, if still fresh.
 */
export const getSharedLocation = (phone: string): Promise<SharedLocationPin | null> => getJSON(`sharedLocation:${phone}`);

/**
 * Removes the shared location pin once its address has been saved.
 */
export const clearSharedLocation = (phone: string): Promise<void> => deleteKey(`sharedLocation:${phone}`);

/** Counts the location-pin requests sent for the address being collected. */
export async function countPinRequest(phone: string): Promise<void> {
  await setJSON(`pinRequests:${phone}`, (await getPinRequests(phone)) + 1);
}

/** How many times the location pin was asked for since the last saved address. */
export const getPinRequests = async (phone: string): Promise<number> => (await getJSON<number>(`pinRequests:${phone}`)) ?? 0;

/** Starts the count again once an address is saved. */
export const clearPinRequests = (phone: string): Promise<void> => deleteKey(`pinRequests:${phone}`);

// --- Alternatives for unavailable order lines -------------------------------

export interface PendingAlternativeOffer {
  orderNumber: string;
  // The unavailable line item on a multi-item order. Absent for a
  // single-product order — the order's own product is what gets swapped.
  itemId?: number;
}

/**
 * Stores which order/item an alternative-products list currently on screen
 * belongs to, so the customer's list-tap/typed-digit reply resolves back to
 * the right unavailable product on the existing order instead of starting a new one.
 */
export const savePendingAlternativeOffer = (phone: string, offer: PendingAlternativeOffer): Promise<void> =>
  setJSON(`altOffer:${phone}`, offer);

/**
 * Retrieves the pending alternative-products offer for a phone, if one is still awaiting a reply.
 */
export const getPendingAlternativeOffer = (phone: string): Promise<PendingAlternativeOffer | null> => getJSON(`altOffer:${phone}`);

/**
 * Removes the pending alternative-products offer for a phone once it's been resolved.
 */
export const clearPendingAlternativeOffer = (phone: string): Promise<void> => deleteKey(`altOffer:${phone}`);

export interface PendingAlternativeResolution {
  orderNumber: string;
  queue: number[]; // itemIds still needing an alternative offered
}

/**
 * Stores the queue of an existing multi-item order's rejected line items
 * still waiting to be offered alternatives, one at a time, after admin
 * marks some items unavailable.
 */
export const savePendingAlternativeResolution = (phone: string, resolution: PendingAlternativeResolution): Promise<void> =>
  setJSON(`altResolution:${phone}`, resolution);

/**
 * Retrieves the in-progress alternative-resolution queue for a phone, if one is still active.
 */
export const getPendingAlternativeResolution = (phone: string): Promise<PendingAlternativeResolution | null> =>
  getJSON(`altResolution:${phone}`);

/**
 * Removes the alternative-resolution queue for a phone once every rejected
 * item has been offered an alternative (picked or skipped).
 */
export const clearPendingAlternativeResolution = (phone: string): Promise<void> => deleteKey(`altResolution:${phone}`);

// --- Waitlist / restock / service / stock-unavailable offers ---------------

export type PendingWaitlistOffer = {
  productId: number;
  productName: string;
  query?: string;
  // Set when the offer is for an unavailable line of a multi-item order: the
  // order waits for the answer, then continues without that line.
  orderItem?: { orderNumber: string; itemId: number };
};

/**
 * Stores the out-of-stock product a customer was just offered to join the waitlist for, awaiting their yes/no reply.
 */
export const savePendingWaitlistOffer = (phone: string, offer: PendingWaitlistOffer): Promise<void> => setJSON(`waitlist:${phone}`, offer);

/**
 * Retrieves the pending waitlist offer for a phone, if one is still awaiting a reply.
 */
export const getPendingWaitlistOffer = (phone: string): Promise<PendingWaitlistOffer | null> => getJSON(`waitlist:${phone}`);

/**
 * Removes the pending waitlist offer for a phone once the customer has replied.
 */
export const clearPendingWaitlistOffer = (phone: string): Promise<void> => deleteKey(`waitlist:${phone}`);

type RestockOrderOffer = { productId: number; productName: string };

/**
 * Stores the restocked product a waitlisted customer was just offered to order, awaiting their yes/no reply.
 */
export const savePendingRestockOrderOffer = (phone: string, offer: RestockOrderOffer): Promise<void> =>
  setJSON(`restockOrder:${phone}`, offer);

/**
 * Retrieves the pending restock-order offer for a phone, if one is still awaiting a reply.
 */
export const getPendingRestockOrderOffer = (phone: string): Promise<RestockOrderOffer | null> => getJSON(`restockOrder:${phone}`);

/**
 * Removes the pending restock-order offer for a phone once the customer has replied.
 */
export const clearPendingRestockOrderOffer = (phone: string): Promise<void> => deleteKey(`restockOrder:${phone}`);

export interface PendingStockUnavailableOffer {
  orderNumber: string;
  productId: number;
  productName: string;
}

/**
 * Stores the order whose stock just turned out to be unavailable,
 * awaiting the customer's choice between an alternative search or the waitlist.
 */
export const savePendingStockUnavailableOffer = (phone: string, offer: PendingStockUnavailableOffer): Promise<void> =>
  setJSON(`stockUnavailable:${phone}`, offer);

/**
 * Retrieves the pending stock-unavailable offer for a phone, if one is still awaiting a reply.
 */
export const getPendingStockUnavailableOffer = (phone: string): Promise<PendingStockUnavailableOffer | null> =>
  getJSON(`stockUnavailable:${phone}`);

/**
 * Removes the pending stock-unavailable offer for a phone once the customer has replied.
 */
export const clearPendingStockUnavailableOffer = (phone: string): Promise<void> => deleteKey(`stockUnavailable:${phone}`);

// --- Locale and humanize-layer context --------------------------------------

/**
 * Caches the detected conversation locale for a phone, so subsequent
 * customer-facing replies this session use the same language.
 */
export const saveLocale = (phone: string, locale: 'pt' | 'en'): Promise<void> => setString(`locale:${phone}`, locale);

/**
 * Retrieves the cached conversation locale for a phone, or null if none has been detected yet this session.
 */
export async function getLocale(phone: string): Promise<'pt' | 'en' | null> {
  const data = await getString(`locale:${phone}`);
  return data === 'pt' || data === 'en' ? data : null;
}

// --- Auth token revocation --------------------------------------------------

/**
 * Builds the cache key for a revoked-token blacklist entry, hashing the
 * raw token so it's never stored in plain text.
 */
function revokedTokenKey(token: string): string {
  return `revokedToken:${createHash('sha1').update(token).digest('hex')}`;
}

/**
 * Blacklists a JWT (access or refresh) for the remainder of its natural
 * lifetime, so a logged-out token can no longer be used.
 */
export async function revokeToken(token: string, ttlSeconds: number): Promise<void> {
  if (ttlSeconds <= 0) return;
  await setFlag(revokedTokenKey(token), ttlSeconds);
}

/**
 * Checks whether a JWT has been blacklisted via revokeToken.
 */
export const isTokenRevoked = (token: string): Promise<boolean> => hasKey(revokedTokenKey(token));

// --- Webhook idempotency ----------------------------------------------------

// Meta retries a webhook delivery it didn't see acknowledged in time, and can
// occasionally deliver the same message twice regardless. A day comfortably
// covers its retry window without the keyspace growing unbounded.
const INBOUND_MESSAGE_DEDUPE_TTL = 60 * 60 * 24;

/**
 * Atomically records an inbound WhatsApp message id as processed. Returns
 * true the first time a given id is seen, false for any duplicate delivery —
 * the caller should drop duplicates without running the pipeline again.
 */
export const claimInboundMessage = (messageId: string): Promise<boolean> =>
  claimKey(`inboundMsg:${messageId}`, INBOUND_MESSAGE_DEDUPE_TTL);

// --- Admin alert throttling -------------------------------------------------

// A deactivated customer often keeps messaging; without a throttle every
// single message pushed a WhatsApp alert to every admin.
const INACTIVE_CUSTOMER_ALERT_TTL = 60 * 60 * 6;

/**
 * Returns true at most once per INACTIVE_CUSTOMER_ALERT_TTL window per
 * phone — gates the "inactive customer tried to message" admin push.
 */
export const claimInactiveCustomerAlert = (phone: string): Promise<boolean> =>
  claimKey(`inactiveAlert:${phone}`, INACTIVE_CUSTOMER_ALERT_TTL);

// While the AI assistant is down, a customer often sends several messages in
// a row; they get the "our team will reply" notice (and admins one push) once
// per window, not once per message.
const AGENT_UNAVAILABLE_NOTICE_TTL = 60 * 60;

/**
 * Returns true at most once per AGENT_UNAVAILABLE_NOTICE_TTL window per
 * phone — gates the customer notice and admin push when the AI can't answer.
 */
export const claimAgentUnavailableNotice = (phone: string): Promise<boolean> =>
  claimKey(`agentUnavailable:${phone}`, AGENT_UNAVAILABLE_NOTICE_TTL);

// Search state wiped by resetSearchSession when an order is approved: the last
// results list and a waitlist offer. Order-in-progress keys (altOffer,
// altResolution, stockUnavailable, restockOrder) and the conversation-wide
// ones (locale, chatlog) are deliberately kept.
/**
 * Clears the finished search, so a stale results list or waitlist offer from
 * it can't catch the customer's next message. A waitlist offer for a line of
 * an open order stays: that order is waiting for its answer.
 */
export async function resetSearchSession(phone: string): Promise<void> {
  await clearPendingOptions(phone);
  const waitlistOffer = await getPendingWaitlistOffer(phone);
  if (!waitlistOffer?.orderItem) await clearPendingWaitlistOffer(phone);
}

// --- Chat transcript --------------------------------------------------------

export interface ChatLogEntry {
  direction: 'in' | 'out';
  text: string;
  at: string;
}

const CHAT_LOG_TTL = 60 * 60 * 25;

/**
 * Appends a message (inbound customer text or outbound bot reply) to the
 * phone's chat transcript. The 25h TTL is a fixed window from the FIRST
 * message that started it, not a sliding one — later messages in the same
 * window are appended without touching the expiry, so the whole log expires
 * exactly 25h after it started regardless of how active the conversation
 * stays. Once it expires, the next message starts a brand-new 25h window.
 */
export async function appendChatMessage(phone: string, direction: 'in' | 'out', text: string): Promise<void> {
  const key = `chatlog:${phone}`;
  const entry: ChatLogEntry = { direction, text, at: new Date().toISOString() };

  // -2 = key missing, -1 = no TTL (shouldn't happen) — either way, start a fresh window.
  if ((await getTTL(key)) < 0) {
    await setJSON(key, [entry], CHAT_LOG_TTL);
  } else {
    const messages = (await getJSON<ChatLogEntry[]>(key)) ?? [];
    messages.push(entry);
    await setStringKeepTTL(key, JSON.stringify(messages), CHAT_LOG_TTL);
  }

  // Mirror to PostgreSQL for durable user-wise conversation history.
  try {
    await logCustomerMessage({
      phone,
      direction,
      senderType: direction === 'in' ? 'customer' : 'ai',
      content: text,
    });
  } catch (err: any) {
    // Ignore FK error if this is a brand-new customer before getOrCreateCustomer runs.
    if (err?.code !== '23503') {
      logger.warn(`[SESSION] Failed to persist chat message to DB for ${phone}`, err);
    }
  }
}

/**
 * Installation services offered per part once stock is settled
 * (serviceOffer.service.ts): the order and, in order, every available part
 * that still has a service question to answer. queue[0] is the question
 * currently on the customer's screen.
 */
export interface PendingServiceOffer {
  orderNumber: string;
  queue: Array<{
    itemId: number | null; // null = a single-product order
    productName: string;
    services: Array<{ id: number; name: string; price: number }>;
  }>;
}

export const savePendingServiceOffer = (phone: string, offer: PendingServiceOffer): Promise<void> =>
  setJSON(`svcOffer:${phone}`, offer);

export const getPendingServiceOffer = (phone: string): Promise<PendingServiceOffer | null> => getJSON(`svcOffer:${phone}`);

export const clearPendingServiceOffer = (phone: string): Promise<void> => deleteKey(`svcOffer:${phone}`);
