import * as XLSX from 'xlsx';
import { logger } from '../config/logger.js';
import { ApiError } from '../utils/ApiError.js';
import {
  searchProductsInInventory,
  alternativeSearchNames,
  getProductById,
  getProductByIdAnyStatus,
  decrementOfferStock,
  Product
} from '../models/product.model.js';
import {
  importProductsBatch,
  ImportItem,
  RestockNotification
} from '../models/supplier.model.js';
import { findMissingImages, parseImageNames } from './catalogImage.service.js';
import {
  createOrder,
  generateOrderNumber,
  updateOrderStatus,
  getOrderByNumber,
  getOrderRaw,
  getOrderAmount,
  setOrderItemAvailability,
  setPendingItemsAvailability,
  replaceOrderItemWithAlternative,
  replaceOrderProductWithAlternative,
  declineOrderItem,
  OrderItemEntry,
  getOrdersAwaitingCourtesyMessage,
  markCourtesyMessageSent,
  getOrdersAwaitingAdminReminder,
  markAdminReminderSent,
  getLatestOrderByStatus
} from '../models/order.model.js';
import { resolveOrderedVehicle } from './vehicle.service.js';
import { addToWaitlist, claimWaitingForRestock, setWaitlistResponse } from '../models/waitlist.model.js';
import { getCustomerByPhone } from '../models/customer.model.js';
import { resolveMessages, resolveLocale } from './customer.service.js';
import { sendWhatsAppMessage, sendWhatsAppTemplate, notifyAdminsWithTemplate } from './whatsapp.service.js';
import { resolveAdminMessages } from './adminMessages.service.js';
import { sendReply, sendReplyButtons, sendReplyList } from './reply.service.js';
import { extractBoldTerms } from './humanize.service.js';
import { generateProformaPDF, uploadProformaPDF } from './pdf.service.js';
import { askPaymentMethod } from './payment.service.js';
import { startServiceOffers } from './serviceOffer.service.js';
import {
  savePendingOptions,
  clearPendingOptions,
  savePendingWaitlistOffer,
  clearPendingWaitlistOffer,
  savePendingStockUnavailableOffer,
  clearPendingStockUnavailableOffer,
  savePendingRestockOrderOffer,
  getPendingRestockOrderOffer,
  clearPendingRestockOrderOffer,
  savePendingAlternativeOffer,
  getPendingAlternativeOffer,
  clearPendingAlternativeOffer,
  getPendingOptions,
  getPendingStockUnavailableOffer,
  getPendingWaitlistOffer,
  savePendingAlternativeResolution,
  getPendingAlternativeResolution,
  clearPendingAlternativeResolution,
  PendingStockUnavailableOffer,
  PendingAlternativeOffer,
  PendingWaitlistOffer
} from './session.service.js';
import { formatPrice } from '../utils/helpers.js';
import { getMessages } from '../i18n/messages.js';

/**
 * Truncates a string to a maximum length, appending an ellipsis when it
 * had to cut text off.
 */
function truncate(text: string, max: number): string {
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
}

/**
 * Converts a list of matched products into WhatsApp List Message rows,
 * each carrying a selectable option id, truncated title, and reference/price/supplier description.
 */
function buildProductListRows(options: Product[]): { id: string; title: string; description: string }[] {
  return options.map((item, i) => {
    const parts = [
      item.reference ? `Ref: ${item.reference}` : null,
      item.brand ? `Brand: ${item.brand}` : null,
      formatPrice(item.price),
      item.delivery_time ? `Delivery: ${item.delivery_time}` : null,
      item.supplier || null,
    ].filter(Boolean);

    return {
      id: `${ALT_PICK_PREFIX}${i + 1}`,
      title: productRowTitle(item),
      description: truncate(parts.join(' • '), 72),
    };
  });
}

const LIST_ROW_TITLE_MAX = 24;

/**
 * A list-row title (WhatsApp max 24 chars) that says WHAT the product is and
 * still tells rows apart: the full name when it fits, else the start of the
 * name + the reference ("Air Filter … 28113-L1000", "Oil Filter Afterma…
 * Z452"). Plain truncation made rows that all read "Oil Filter Aftermarket
 * …"; the reference alone hid whether a row was an air or a cabin filter.
 */
function productRowTitle(item: Product): string {
  const name = item.name.trim();
  if ([...name].length <= LIST_ROW_TITLE_MAX) return name;

  const ref = (item.reference ?? '').trim();
  const head = ref ? name.replace(ref, '').replace(/\s+/g, ' ').trim() : name;
  const room = LIST_ROW_TITLE_MAX - [...ref].length - 1; // space before the reference
  if (ref && room >= 6) {
    const chars = [...head];
    const shortHead = chars.length <= room ? head : chars.slice(0, room - 1).join('').trimEnd() + '…';
    return `${shortHead} ${ref}`;
  }
  return truncate(name, LIST_ROW_TITLE_MAX);
}

/**
 * Resolves which product-search result the customer picked, from either a
 * tapped list row's option id or a typed digit, returning null if neither matches.
 */
function resolveOptionIndex(customerText: string | null, listReplyId: string | null): number | null {
  const idMatch = listReplyId?.match(/^option_(\d+)$/);
  if (idMatch) return parseInt(idMatch[1], 10) - 1;

  const digitMatch = customerText?.trim().match(/^(\d+)$/);
  if (digitMatch) return parseInt(digitMatch[1], 10) - 1;

  return null;
}

/**
 * Moves an order into awaiting_stock_confirmation, tells the customer
 * stock is being checked, and notifies admins to confirm or reject availability.
 */
export async function requestStockConfirmation(
  phone: string,
  orderNumber: string
): Promise<void> {
  const messages = await resolveMessages(phone);
  await updateOrderStatus(orderNumber, 'awaiting_stock_confirmation');
  const order = await getOrderRaw(orderNumber);

  // Several items: show the customer what was ordered before the wait.
  if (order?.items && order.items.length > 1) {
    const lines = order.items.map(
      (i) => `• ${i.productName} (Ref ${i.reference}) — ${formatPrice(i.unitPrice * i.quantity)}`
    );
    const total = order.items.reduce((sum, i) => sum + i.unitPrice * i.quantity, 0);
    await sendWhatsAppMessage(phone, messages.agent.orderItemsSummary(lines, formatPrice(total)));
  }
  await sendReply(phone, messages.agent.confirmingAvailability());

  if (order?.items) {
    await notifyAdminsItemStockConfirmationNeeded(orderNumber, order.items);
  } else {
    await notifyAdminsStockConfirmationNeeded(orderNumber);
  }
}

/**
 * Pushes a stock-confirmation request with Confirm/Unavailable buttons to
 * every admin for an order that needs its stock verified.
 */
async function notifyAdminsStockConfirmationNeeded(orderNumber: string): Promise<void> {
  const order = await getOrderByNumber(orderNumber);
  if (!order) {
    logger.error(`[ADMIN STOCK] notifyAdminsStockConfirmationNeeded: order ${orderNumber} not found`);
    return;
  }

  const customer = await getCustomerByPhone(order.customer_phone);
  const customerName = customer?.name?.split(' ')[0] || 'Cliente';
  const total = Number(order.unit_price) + Number(order.service_price || 0);

  await notifyAdminsWithTemplate(
    ({ admin: m }) => ({
      templateName: 'admin_stock_confirmation',
      bodyParams: [
        orderNumber,
        `${order.product_name} (${order.reference})`,
        `${order.supplier_name} · ${formatPrice(total)} · ${customerName} (${order.customer_phone})`,
      ],
      buttonPayloads: [`admin_confirm_${orderNumber}`, `admin_unavailable_${orderNumber}`],
      fallbackText: m.stockConfirmationNeeded(
        orderNumber,
        order.product_name,
        order.reference,
        order.supplier_name,
        formatPrice(total),
        customerName,
        order.customer_phone
      ),
      fallbackButtons: {
        titles: [m.confirmButtonLabel(), m.unavailableButtonLabel()],
        ids: [`admin_confirm_${orderNumber}`, `admin_unavailable_${orderNumber}`],
      },
    }),
    `stock confirmation ${orderNumber}`
  );
}

/**
 * Pushes one item's Confirm/Unavailable buttons to every admin — the shared
 * per-item sender behind both the initial bulk notification
 * (`notifyAdminsItemStockConfirmationNeeded`, one call per item) and the
 * single re-notification after a customer swaps a rejected item for an
 * alternative (`startAlternativeResolution`'s pick branch), since both need
 * the exact same button/message shape for one item at a time.
 */
async function notifyAdminsForItem(orderNumber: string, customerPhone: string, customerName: string, item: OrderItemEntry): Promise<void> {
  const totalStr = formatPrice(item.unitPrice + (item.servicePrice || 0));
  await notifyAdminsWithTemplate(
    ({ admin: m }) => ({
      templateName: 'admin_stock_confirmation',
      bodyParams: [
        orderNumber,
        `${item.productName} (${item.reference})`,
        `${item.supplierName} · ${totalStr} · ${customerName} (${customerPhone})`,
      ],
      buttonPayloads: [`admin_item_confirm_${orderNumber}_${item.itemId}`, `admin_item_unavailable_${orderNumber}_${item.itemId}`],
      fallbackText: m.stockConfirmationNeeded(
        orderNumber,
        item.productName,
        item.reference,
        item.supplierName,
        totalStr,
        customerName,
        customerPhone
      ),
      fallbackButtons: {
        titles: [m.confirmButtonLabel(), m.unavailableButtonLabel()],
        ids: [`admin_item_confirm_${orderNumber}_${item.itemId}`, `admin_item_unavailable_${orderNumber}_${item.itemId}`],
      },
    }),
    `basket item ${item.itemId} on ${orderNumber}`
  );
}

/**
 * Pushes a stock-confirmation request with Confirm/Unavailable buttons to
 * every admin, one WhatsApp message per line item, for a multi-item
 * "basket" order — the WhatsApp-native equivalent of
 * `notifyAdminsStockConfirmationNeeded` for the multi-product case. Button
 * ids carry both the order number and the item id
 * (`admin_item_confirm_<orderNumber>_<itemId>`), since items aren't rows in
 * their own table — see `processAdminItemStockReply`.
 */
async function notifyAdminsItemStockConfirmationNeeded(orderNumber: string, items: OrderItemEntry[]): Promise<void> {
  const order = await getOrderByNumber(orderNumber);
  if (!order) {
    logger.error(`[ADMIN STOCK][BASKET] notifyAdminsItemStockConfirmationNeeded: order ${orderNumber} not found`);
    return;
  }

  const customer = await getCustomerByPhone(order.customer_phone);
  const customerName = customer?.name?.split(' ')[0] || 'Cliente';

  logger.debug(`[ADMIN STOCK][BASKET] Notifying admins about ${items.length} item(s) on order ${orderNumber}`);
  for (const item of items) {
    await notifyAdminsForItem(orderNumber, order.customer_phone, customerName, item);
  }
}

/**
 * Handles an admin's tap on a per-item Confirm/Unavailable button for a
 * multi-item "basket" order: records that one item's availability, and —
 * once every item on the order has moved past 'pending' — finalizes the
 * whole order (proforma for the available items + payment flow, or a plain
 * "not available" notice if every item turned out unavailable).
 */
export async function processAdminItemStockReply(adminPhone: string, buttonReplyId: string | null): Promise<boolean> {
  const match = buttonReplyId?.match(/^admin_item_(confirm|unavailable)_(.+)_(\d+)$/);
  if (!match) return false;

  const { admin: adminMessages } = await resolveAdminMessages(adminPhone);
  const [, action, orderNumber, itemIdStr] = match;
  const itemId = parseInt(itemIdStr, 10);
  logger.info(`[ADMIN STOCK][BASKET] Admin ${adminPhone} tapped "${action}" for item ${itemId} on order ${orderNumber}`);

  const order = await getOrderRaw(orderNumber);
  if (!order?.items || order.status !== 'awaiting_stock_confirmation') {
    logger.debug(`[ADMIN STOCK][BASKET] Order ${orderNumber} already handled or not found (status=${order?.status ?? 'not found'}) — telling ${adminPhone}`);
    await sendWhatsAppMessage(adminPhone, adminMessages.alreadyHandled(orderNumber));
    return true;
  }

  await setOrderItemAvailability(orderNumber, itemId, action === 'confirm');
  // Finalize before acking the admin — sendWhatsAppMessage rethrows on
  // failure (e.g. sandbox/rate-limit error), and if that happened first, the
  // item would already be past 'pending' with no retry path left to ever
  // trigger finalization. Same ordering as processAdminStockReply below.
  await finalizeMultiItemOrderIfComplete(orderNumber);

  // confirmedAck/unavailableAck ("proforma sent" / "customer notified") were
  // written for the single-item flow, where a stock decision is always the
  // whole order's decision. Reusing them here unconditionally was wrong: on
  // a multi-item basket, this tap might be only one of several items still
  // needed before finalizeMultiItemOrderIfComplete does anything at all, or
  // finalization might have gone down the alternate-search branch instead of
  // sending a proforma. Re-check the order's actual resulting state so the
  // admin is told what really happened, not what's true for a single item.
  const updated = await getOrderRaw(orderNumber);
  const items: OrderItemEntry[] | undefined = updated?.items;
  const stillPending = items?.some((i) => i.availabilityStatus === 'pending');

  let ack: string;
  if (stillPending) {
    ack = adminMessages.itemRecordedWaitingOnOthers(orderNumber);
  } else if (updated?.status === 'stock_unavailable') {
    ack = adminMessages.itemRecordedAllUnavailable(orderNumber);
  } else if (updated?.status === 'awaiting_customer_details') {
    ack = action === 'confirm' ? adminMessages.confirmedAck(orderNumber) : adminMessages.unavailableAck(orderNumber);
  } else {
    // Not pending, not stock_unavailable, not sent to payment — every item
    // has a decision but at least one was unavailable, so finalization
    // started the alternative-resolution sub-flow instead of a proforma.
    ack = adminMessages.itemRecordedAlternativeSearch(orderNumber);
  }
  await sendWhatsAppMessage(adminPhone, ack);
  return true;
}

/**
 * Checks whether every item on a multi-item order now has an admin
 * decision (none left `pending`) and, if so, finalizes it — shared by both
 * the WhatsApp per-item button flow above and the admin-panel REST
 * endpoint (`POST /orders/:number/confirm/stock` with an `items` body),
 * which can apply several items' availability in one request.
 */
export async function finalizeMultiItemOrderIfComplete(orderNumber: string): Promise<void> {
  const order = await getOrderRaw(orderNumber);
  if (!order?.items) return;

  const items: OrderItemEntry[] = order.items;
  if (items.some((i) => i.availabilityStatus === 'pending')) return;

  // No item is 'pending', but one can still be 'unavailable' while genuinely
  // awaiting the CUSTOMER's own alternative pick, not the admin — e.g. two
  // items were rejected in the same round; the admin has just confirmed the
  // first swapped-in alternative while the second item's alternatives list
  // is still sitting unanswered in the customer's WhatsApp. Re-running
  // finalizeMultiItemOrder here would treat that leftover 'unavailable' item
  // as a brand-new rejection and kick off a second, duplicate alternative
  // search for it, silently overwriting the list the customer already has in
  // front of them. Bail out and let the in-flight resolution finish on its
  // own — advanceAlternativeResolution calls back into this function once
  // every item is truly settled (see below).
  const [resolution, offer] = await Promise.all([
    getPendingAlternativeResolution(order.customer_phone),
    getPendingAlternativeOffer(order.customer_phone),
  ]);
  const resolutionInProgress =
    (resolution?.orderNumber === orderNumber && resolution.queue.length > 0) ||
    offer?.orderNumber === orderNumber;
  if (resolutionInProgress) return;

  await finalizeMultiItemOrder(orderNumber, items);
}

/**
 * Once every item on a multi-item order has an admin decision: if any item
 * came back 'unavailable' (rejected, not yet resolved by the customer),
 * pauses here and starts the alternative-resolution sub-flow instead of
 * finalizing — the order only proceeds to a proforma once every rejected
 * item has either been swapped for an alternative (and re-confirmed by
 * admin) or explicitly declined by the customer.
 */
async function finalizeMultiItemOrder(orderNumber: string, items: OrderItemEntry[]): Promise<void> {
  const order = await getOrderByNumber(orderNumber);
  if (!order) throw new ApiError(404, `Order ${orderNumber} not found`);

  const phone = order.customer_phone;
  const messages = await resolveMessages(phone);
  const customer = await getCustomerByPhone(phone);
  const firstName = customer?.name?.split(' ')[0] || messages.common.customerFallbackName;

  const available = items.filter((i) => i.availabilityStatus === 'available');
  const unavailable = items.filter((i) => i.availabilityStatus === 'unavailable');
  const declined = items.filter((i) => i.availabilityStatus === 'declined');

  if (unavailable.length > 0) {
    await sendReply(
      phone,
      available.length > 0
        ? messages.agent.basketPartialAvailability(available.map((i) => i.productName), unavailable.map((i) => i.productName))
        : messages.agent.basketNoneAvailableYet(unavailable.map((i) => i.productName))
    );
    // Every currently-known item has an admin decision, but the order isn't
    // actually done — it's waiting on the customer to pick a substitute (or
    // skip) for each unavailable item. Moving off 'awaiting_stock_confirmation'
    // here means a stray duplicate WhatsApp button tap for an already-decided
    // item correctly gets "already handled" from processAdminItemStockReply's
    // status check, instead of silently re-recording it. The order stays
    // visible in the admin panel's stock-confirmation view either way —
    // getOrdersPendingStockConfirmation fetches both statuses — just rendered
    // as "waiting on customer" instead of actionable (see the frontend fix in
    // rede-pecas-admin). Moves back to 'awaiting_stock_confirmation' once a
    // swapped-in alternative needs its own admin confirmation (see
    // processAlternativeSelection below).
    await updateOrderStatus(orderNumber, 'awaiting_alternative_resolution');
    await savePendingAlternativeResolution(phone, { orderNumber, queue: unavailable.map((i) => i.itemId) });
    await searchAlternativesForNextItem(orderNumber, phone);
    return;
  }

  if (available.length === 0) {
    await updateOrderStatus(orderNumber, 'stock_unavailable');
    await sendReply(phone, messages.agent.basketAllUnavailable());
    logger.info(`[ADMIN STOCK][BASKET] Order ${orderNumber} — every item unavailable or declined, customer notified`);
    return;
  }

  if (declined.length > 0) {
    await sendReply(phone, messages.agent.basketDeclinedNotice(declined.map((i) => i.productName)));
  }

  // Committed to this order the moment admin confirms — see the same
  // reasoning in confirmStockAndFinalizeOrder.
  for (const item of available) {
    await decrementOfferStock(item.productId, item.quantity || 1);
  }

  const confirmedIntro = messages.agent.stockConfirmedIntro(available.map((i) => i.productName), firstName);
  // preserve the bold product names so a humanized rewrite keeps the list
  // instead of folding it back into one comma-joined sentence.
  await sendReply(phone, confirmedIntro, { preserve: extractBoldTerms(confirmedIntro) });
  // Installation services per part next, then address/NIF; the proforma +
  // payment follow once those are in (sendProformaAndAskPayment).
  await startServiceOffers(phone, orderNumber);

  logger.info(`[ADMIN STOCK][BASKET] Order ${orderNumber} stock settled — ${available.length} available, ${declined.length} declined; collecting customer details`);
}

type ProformaLineItem = { description: string; reference: string; price: number; supplierNote?: string | null; isService?: boolean };

/**
 * Builds an order's proforma line items — a multi-item order's 'available'
 * items (each with its attached service, if any), or a single-product
 * order's product + optional service.
 */
async function buildProformaLineItems(orderNumber: string, locale: 'pt' | 'en'): Promise<ProformaLineItem[]> {
  const messages = getMessages(locale);
  const raw = await getOrderRaw(orderNumber);
  const lines: ProformaLineItem[] = [];

  if (raw?.items) {
    const available = (raw.items as OrderItemEntry[]).filter((i) => i.availabilityStatus === 'available');
    for (const item of available) {
      const itemUnitPrice = Number(item.unitPrice ?? (item as any).price ?? (item as any).unit_price ?? 0);
      lines.push({
        description: item.productName,
        reference: item.reference || '—',
        price: isNaN(itemUnitPrice) ? 0 : itemUnitPrice,
        supplierNote: messages.pdf.proforma.supplierLabel(item.supplierName || 'Rede Peças'),
      });
      if (item.serviceName) {
        const itemSvcPrice = Number(item.servicePrice ?? (item as any).service_price ?? 0);
        lines.push({
          description: item.serviceName,
          reference: '—',
          price: isNaN(itemSvcPrice) ? 0 : itemSvcPrice,
          supplierNote: null,
          isService: true,
        });
      }
    }
    return lines;
  }

  const order = await getOrderByNumber(orderNumber);
  if (!order) throw new ApiError(404, `Order ${orderNumber} not found`);
  const rawProdPrice = Number(order.unit_price ?? (order as any).price ?? 0);
  lines.push({
    description: order.product_name,
    reference: order.reference || '—',
    price: isNaN(rawProdPrice) ? 0 : rawProdPrice,
    supplierNote: messages.pdf.proforma.supplierLabel(order.supplier_name || 'Rede Peças'),
  });
  if (order.service_price) {
    const rawSvcPrice = Number(order.service_price);
    lines.push({ description: order.service_name, reference: '—', price: isNaN(rawSvcPrice) ? 0 : rawSvcPrice, supplierNote: null, isService: true });
  }
  return lines;
}

/**
 * Handles the "✅ Yes, use this" tap on the saved-details question
 * (startOrderProfileCapture): the saved type/NIF/address are kept and the
 * summary, proforma and payment question go out straight away — in code, not
 * left to the agent. Returns false when there is no order waiting for details
 * or the saved details are incomplete (the agent then asks for them).
 */
export async function handleUseSavedProfileTap(phone: string): Promise<boolean> {
  const order = await getLatestOrderByStatus(phone, ['awaiting_customer_details']);
  if (!order) {
    const messages = await resolveMessages(phone);
    await sendReply(phone, messages.agent.choiceExpired());
    return true;
  }
  const customer = await getCustomerByPhone(phone);
  const complete =
    !!customer?.customer_type && !!customer?.address && (customer.customer_type === 'individual' || !!customer.nif);
  if (!complete) return false;
  await sendProformaAndAskPayment(phone, order.number);
  return true;
}

/**
 * The last step before payment, once stock is confirmed and the customer's
 * address/NIF are in: sends a last-look order summary (items, total,
 * customer type/NIF, delivery address), then the payment question with the
 * proforma PDF attached. One message on purpose: sent separately, WhatsApp
 * delivered the buttons before the PDF.
 */
export async function sendProformaAndAskPayment(phone: string, orderNumber: string): Promise<void> {
  const locale = await resolveLocale(phone);
  const messages = getMessages(locale);
  const lineItems = await buildProformaLineItems(orderNumber, locale);
  const total = await getOrderAmount(orderNumber);

  // The sales agent saves type/NIF/address (save_customer_profile) before
  // calling here — send_proforma_and_payment_options checks they're on file —
  // so the profile read back is this order's details.
  const customer = await getCustomerByPhone(phone);
  // Raw send, not sendReply: the humanize rewrite must never reword or drop
  // a line of a summary the customer is meant to check.
  await sendWhatsAppMessage(
    phone,
    messages.orderProfile.orderReviewSummary(
      orderNumber,
      lineItems.map((l) => ({ description: l.description, reference: l.reference, price: formatPrice(l.price) })),
      formatPrice(total),
      customer?.customer_type === 'company' ? 'company' : 'individual',
      customer?.nif ?? null,
      customer?.address ?? '—'
    )
  );

  const proformaPath = await generateProformaPDF(orderNumber, phone, lineItems, locale);
  const proformaMediaId = await uploadProformaPDF(proformaPath, orderNumber);
  await askPaymentMethod(phone, orderNumber, total, proformaMediaId);
}

/**
 * Converts alternative product candidates into WhatsApp List Message rows,
 * appending a final "skip this item" row — same UX pattern as
 * `buildServiceListRows`, reusing the `option_N` id scheme
 * `resolveOptionIndex` already expects.
 */
function buildAlternativeListRows(options: Product[], skipLabel: string): { id: string; title: string; description: string }[] {
  const rows = buildProductListRows(options);
  rows.push({ id: `${ALT_PICK_PREFIX}${options.length + 1}`, title: truncate(skipLabel, 24), description: '' });
  return rows;
}

/**
 * Finds in-stock alternatives for a product admin marked unavailable: other
 * offers that name the same part, fit the same vehicle and go on the same end
 * and side of it. Searches the customer's own phrase first, then the product's
 * plain catalog name. `part` is the name that was searched, for the list text.
 * No options means no alternative: the caller offers the waitlist or skips the item.
 */
async function searchAlternativeProducts(
  phone: string,
  opts: { searchQuery: string | null; rejectedProductId: number; rejectedProductName: string; excludeProductIds: number[]; partType: string | null; vehicleId: number | null }
): Promise<{ part: string; options: Product[] }> {
  const rejected = await getProductByIdAnyStatus(opts.rejectedProductId);
  const product = rejected ?? { name: opts.rejectedProductName };
  const vehicle = await resolveOrderedVehicle(phone, rejected, opts.vehicleId);
  // The saved part type is the model's word for the whole order; when the
  // product it picked has another type, filtering on it would hide everything.
  const partType = rejected?.product_type && rejected.product_type !== opts.partType ? null : opts.partType;

  for (const part of alternativeSearchNames(product, opts.searchQuery)) {
    const options = await searchProductsInInventory({
      part,
      vehicle,
      excludeProductIds: opts.excludeProductIds,
      productType: partType,
      alternativeTo: {
        name: product.name,
        synonyms: rejected?.synonyms,
        subcategory: rejected?.subcategory,
        customerPhrase: opts.searchQuery,
      },
    });
    if (options.length) return { part, options };
  }
  logger.info(`[ALTERNATIVES] None for "${product.name}" (customer phrase: ${opts.searchQuery ?? 'none'})`);
  return { part: product.name, options: [] };
}

/**
 * Pops the next rejected item off a multi-item order's alternative-
 * resolution queue and searches for in-stock alternatives (excluding every
 * product already tried for that slot), sending the results as a
 * selectable list with a skip option — or, if nothing matches at all, asks
 * whether to join the waitlist. Either answer moves on to the next item.
 */
async function searchAlternativesForNextItem(orderNumber: string, phone: string): Promise<void> {
  const resolution = await getPendingAlternativeResolution(phone);
  if (!resolution || resolution.queue.length === 0) return;

  const [itemId, ...rest] = resolution.queue;
  await savePendingAlternativeResolution(phone, { ...resolution, queue: rest });

  const order = await getOrderRaw(orderNumber);
  const items: OrderItemEntry[] = order?.items || [];
  const item = items.find((i) => i.itemId === itemId);
  if (!item) {
    await advanceAlternativeResolution(orderNumber, phone);
    return;
  }

  const messages = await resolveMessages(phone);
  const { part, options } = await searchAlternativeProducts(phone, {
    searchQuery: item.searchQuery ?? null,
    rejectedProductId: item.productId,
    rejectedProductName: item.productName,
    excludeProductIds: [item.productId, ...(item.excludedProductIds || [])],
    partType: order?.part_type ?? null,
    vehicleId: item.vehicleId ?? null,
  });

  if (!options.length) {
    await savePendingWaitlistOffer(phone, {
      productId: item.productId,
      productName: item.productName,
      orderItem: { orderNumber, itemId },
    });
    await sendReplyButtons(phone, messages.agent.noAlternativesFound(item.productName), messages.agent.noStockFoundButtons, [
      WAITLIST_JOIN_ID,
      WAITLIST_DECLINE_ID,
    ]);
    return;
  }

  await savePendingOptions(phone, options);
  await savePendingAlternativeOffer(phone, { orderNumber, itemId });
  await sendReplyList(
    phone,
    // The plain part name, not the rejected product's full catalog name.
    messages.agent.alternativesListBody(part, options.length),
    messages.agent.searchListButton(),
    buildAlternativeListRows(options, messages.agent.alternativeSkipOption())
  );
}

/**
 * Moves the alternative-resolution queue forward after one item is
 * resolved (picked or skipped): searches alternatives for the next
 * rejected item, or — once the queue is empty — clears it and re-checks
 * whether the order can now finalize (it may still be waiting on admin for
 * a just-picked alternative).
 */
async function advanceAlternativeResolution(orderNumber: string, phone: string): Promise<void> {
  const resolution = await getPendingAlternativeResolution(phone);
  if (!resolution) return;

  if (resolution.queue.length > 0) {
    await searchAlternativesForNextItem(orderNumber, phone);
    return;
  }

  await clearPendingAlternativeResolution(phone);
  await finalizeMultiItemOrderIfComplete(orderNumber);
}

/**
 * Handles the customer's reply to an unavailable item's alternatives list:
 * on a pick, swaps the item for the chosen product and sends it back to
 * admin for its own stock confirmation; on skip, marks the item declined.
 * Either way, moves on to the next rejected item in the queue (if any).
 */
export async function processAlternativeSelection(
  phone: string,
  customerText: string | null,
  listReplyId: string | null,
  pendingOptions: Product[],
  offer: PendingAlternativeOffer
): Promise<boolean> {
  const idx = resolveOptionIndex(customerText, listReplyId);
  if (idx === null) return false;

  if (offer.itemId === undefined) {
    return processSingleOrderAlternativeSelection(phone, idx, pendingOptions, offer.orderNumber);
  }
  const itemId = offer.itemId;

  const messages = await resolveMessages(phone);

  if (idx === pendingOptions.length) {
    await clearPendingOptions(phone);
    await clearPendingAlternativeOffer(phone);
    await declineOrderItem(offer.orderNumber, itemId);
    await advanceAlternativeResolution(offer.orderNumber, phone);
    return true;
  }

  const choice = pendingOptions[idx];
  if (!choice) {
    await sendReply(phone, messages.agent.optionNotFound());
    return true;
  }

  await clearPendingOptions(phone);
  await clearPendingAlternativeOffer(phone);

  await replaceOrderItemWithAlternative(offer.orderNumber, itemId, {
    id: choice.id!,
    name: choice.name,
    reference: choice.reference,
    price: choice.price,
    supplier_id: choice.supplier_id!,
    supplier: choice.supplier,
  });

  const order = await getOrderRaw(offer.orderNumber);
  const items: OrderItemEntry[] = order?.items || [];
  const item = items.find((i) => i.itemId === itemId);
  if (item) {
    // The swapped-in alternative is 'pending' again and needs its own admin
    // confirmation — move the order back to 'awaiting_stock_confirmation' so
    // it re-enters the admin queue and so processAdminItemStockReply's
    // "already handled" guard (which checks this exact status) doesn't
    // reject the admin's upcoming Confirm/Unavailable tap for it.
    await updateOrderStatus(offer.orderNumber, 'awaiting_stock_confirmation');
    const customer = await getCustomerByPhone(phone);
    const customerName = customer?.name?.split(' ')[0] || 'Cliente';
    await notifyAdminsForItem(offer.orderNumber, phone, customerName, item);
    // Tell the customer why they're waiting (the single-item path does this
    // through requestStockConfirmation).
    await sendReply(phone, (await resolveMessages(phone)).agent.alternativeCheckingStock(item.productName));
  }

  await advanceAlternativeResolution(offer.orderNumber, phone);
  return true;
}

/**
 * Handles the customer's pick from a single-product order's alternatives
 * list (sent by processStockUnavailableChoice): swaps the product on the
 * same order — never a new order — and sends it back to admin for its own
 * stock confirmation, exactly like the original product went through.
 */
async function processSingleOrderAlternativeSelection(
  phone: string,
  idx: number,
  pendingOptions: Product[],
  orderNumber: string
): Promise<boolean> {
  const choice = pendingOptions[idx];
  if (!choice) {
    const messages = await resolveMessages(phone);
    await sendReply(phone, messages.agent.optionNotFound());
    return true;
  }

  await clearPendingOptions(phone);
  await clearPendingAlternativeOffer(phone);

  await replaceOrderProductWithAlternative(orderNumber, {
    id: choice.id!,
    name: choice.name,
    reference: choice.reference,
    price: choice.price,
    supplier_id: choice.supplier_id!,
    supplier: choice.supplier,
  });
  logger.info(`[ALTERNATIVE] ${phone} swapped order ${orderNumber} to alternative "${choice.name}" — back to stock confirmation`);

  await requestStockConfirmation(phone, orderNumber);
  return true;
}

/**
 * Handles staff confirming a whole order's stock: reserves the unit, tells
 * the customer it's available, and moves on to collecting their address/NIF —
 * the proforma and payment follow once those are in (sendProformaAndAskPayment).
 * On a basket order it confirms every item still waiting for an answer: a
 * basket has no product of its own, so the single-product path below would
 * produce a "null" product and a total of 0.
 */
export async function confirmStockAndFinalizeOrder(orderNumber: string): Promise<void> {
  const order = await getOrderByNumber(orderNumber);
  if (!order) throw new ApiError(404, `Order ${orderNumber} not found`);

  if (order.items) {
    await setPendingItemsAvailability(orderNumber, true);
    await finalizeMultiItemOrderIfComplete(orderNumber);
    return;
  }

  // The moment admin confirms the unit is actually on the shelf is when it's
  // committed to this order — not at order creation (before anyone's
  // checked) and not at payment approval (too late; it'd already be
  // double-sellable to another customer in the meantime).
  await decrementOfferStock(order.product_id, order.quantity || 1);

  const phone = order.customer_phone;
  const customer = await getCustomerByPhone(phone);
  const messages = await resolveMessages(phone);
  const firstName = customer?.name?.split(' ')[0] || messages.common.customerFallbackName;
  await sendReply(phone, messages.agent.stockConfirmedIntro([order.product_name], firstName));
  await startServiceOffers(phone, orderNumber);
}

/**
 * Marks an order's stock as unavailable and offers the customer a choice
 * between an alternative product search or joining the waitlist. On a basket
 * order it marks every item still waiting for an answer (see above).
 */
export async function markStockUnavailableAndOfferAlternative(orderNumber: string): Promise<void> {
  const order = await getOrderByNumber(orderNumber);
  if (!order) throw new ApiError(404, `Order ${orderNumber} not found`);

  if (order.items) {
    await setPendingItemsAvailability(orderNumber, false);
    await finalizeMultiItemOrderIfComplete(orderNumber);
    return;
  }

  await updateOrderStatus(orderNumber, 'stock_unavailable');

  const phone = order.customer_phone;
  const messages = await resolveMessages(phone);
  await sendReplyButtons(
    phone,
    messages.agent.stockUnavailable(order.product_name, order.reference),
    messages.agent.stockUnavailableButtons,
    [STOCK_ALTERNATIVES_ID, STOCK_WAITLIST_ID]
  );
  await savePendingStockUnavailableOffer(phone, {
    orderNumber,
    productId: order.product_id,
    productName: order.product_name,
  });
}

const GENERIC_YES_PATTERN = /\b(sim|yes|yeah|yep|yup|sure|ok(ay)?|certo|pode|podes|quero|aceito|est[áa]\s*bem)\b/i;
const GENERIC_NO_PATTERN = /\b(n[ãa]o|no|nope|not\s*(interested|now)|dispensa)\b/i;

/**
 * Checks whether a customer's reply reads as a "yes" — a button tap, a
 * generic affirmative word, or an optional prompt-specific extra pattern.
 */
function isAffirmativeReply(reply: string, extra?: RegExp): boolean {
  const r = reply.toLowerCase().trim();
  if (r === '1' || r.includes('✅') || r.includes('btn_0')) return true;
  if (GENERIC_YES_PATTERN.test(r)) return true;
  return extra ? extra.test(r) : false;
}

/**
 * Checks whether a customer's reply reads as a "no" — a button tap, a
 * generic negative word, or an optional prompt-specific extra pattern.
 */
function isNegativeReply(reply: string, extra?: RegExp): boolean {
  const r = reply.toLowerCase().trim();
  if (r === '2' || r.includes('❌') || r.includes('btn_1')) return true;
  if (GENERIC_NO_PATTERN.test(r)) return true;
  return extra ? extra.test(r) : false;
}

const STOCK_UNAVAILABLE_YES_EXTRA = /\b(alternative|alternativa|other\s*option|outra\s*op[çc][ãa]o)\b/i;
const STOCK_UNAVAILABLE_NO_EXTRA = /\b(wait\s*list|waitlist|join\s*(the\s*)?waitlist|lista\s*de\s*espera)\b/i;

/**
 * Handles the customer's reply to the "stock unavailable" offer: on yes,
 * searches for an alternative product (or falls back to the waitlist); on
 * no, adds them to the waitlist; otherwise leaves the offer pending.
 */
export async function processStockUnavailableChoice(
  phone: string,
  reply: string,
  offer: PendingStockUnavailableOffer,
  customerName: string
): Promise<boolean> {
  const messages = await resolveMessages(phone);
  const isYes = isAffirmativeReply(reply, STOCK_UNAVAILABLE_YES_EXTRA);
  const isNo = isNegativeReply(reply, STOCK_UNAVAILABLE_NO_EXTRA);

  if (isYes) {
    await clearPendingStockUnavailableOffer(phone);
    const order = await getOrderRaw(offer.orderNumber);
    const { part, options } = await searchAlternativeProducts(phone, {
      searchQuery: order?.search_query ?? null,
      rejectedProductId: offer.productId,
      rejectedProductName: offer.productName,
      excludeProductIds: [offer.productId],
      partType: order?.part_type ?? null,
      vehicleId: order?.vehicle_id ?? null,
    });
    if (!options.length) {
      await sendReplyButtons(phone, messages.agent.noStockFound(), messages.agent.noStockFoundButtons, [
        WAITLIST_JOIN_ID,
        WAITLIST_DECLINE_ID,
      ]);
      await savePendingWaitlistOffer(phone, { productId: offer.productId, productName: offer.productName });
      return true;
    }
    await savePendingOptions(phone, options);
    // Ties the list to the existing order, so the pick swaps its product
    // (processAlternativeSelection) instead of being treated as a stale tap
    // or turned into a brand-new order.
    await savePendingAlternativeOffer(phone, { orderNumber: offer.orderNumber });
    await sendReplyList(
      phone,
      // The plain part name, not the rejected product's full catalog name.
      messages.agent.searchListBody(options.length, part, customerName),
      messages.agent.searchListButton(),
      buildProductListRows(options)
    );
    return true;
  }
  if (isNo) {
    await clearPendingStockUnavailableOffer(phone);
    await addToWaitlist(offer.productId, phone);
    await sendReply(phone, messages.agent.waitlistConfirmed(offer.productName));
    return true;
  }
  return false;
}

/**
 * Handles an admin's tap on the Confirm/Unavailable stock buttons sent
 * over WhatsApp, finalizing or marking-unavailable the matching order and
 * telling the admin if it was already handled.
 */
export async function processAdminStockReply(adminPhone: string, buttonReplyId: string | null): Promise<void> {
  logger.debug(`[ADMIN STOCK] Reply from admin ${adminPhone}: buttonReplyId=${buttonReplyId}`);
  const { admin: adminMessages } = await resolveAdminMessages(adminPhone);

  const match = buttonReplyId?.match(/^admin_(confirm|unavailable)_(.+)$/);
  if (!match) {
    logger.debug(`[ADMIN STOCK] Reply from ${adminPhone} did not match a stock-confirmation button (buttonReplyId=${buttonReplyId}) — sending nudge`);
    await sendWhatsAppMessage(adminPhone, adminMessages.useButtonsPrompt());
    return;
  }

  const [, action, orderNumber] = match;
  logger.info(`[ADMIN STOCK] Admin ${adminPhone} tapped "${action}" for order ${orderNumber}`);

  const order = await getOrderByNumber(orderNumber);
  if (!order || order.status !== 'awaiting_stock_confirmation') {
    logger.debug(`[ADMIN STOCK] Order ${orderNumber} already handled (status=${order?.status ?? 'not found'}) — telling ${adminPhone}`);
    await sendWhatsAppMessage(adminPhone, adminMessages.alreadyHandled(orderNumber));
    return;
  }

  if (action === 'confirm') {
    await confirmStockAndFinalizeOrder(orderNumber);
    await sendWhatsAppMessage(adminPhone, adminMessages.confirmedAck(orderNumber));
    logger.info(`[ADMIN STOCK] Order ${orderNumber} confirmed by ${adminPhone} — proforma sent to customer`);
  } else {
    await markStockUnavailableAndOfferAlternative(orderNumber);
    await sendWhatsAppMessage(adminPhone, adminMessages.unavailableAck(orderNumber));
    logger.info(`[ADMIN STOCK] Order ${orderNumber} marked unavailable by ${adminPhone} — customer notified`);
  }
}

/**
 * Sweeps orders overdue by 10+ minutes awaiting stock confirmation and
 * sends each customer a courtesy "still checking" message.
 */
export async function sendStockConfirmationCourtesyMessages(): Promise<void> {
  const overdue = await getOrdersAwaitingCourtesyMessage(10);
  for (const order of overdue) {
    try {
      const messages = await resolveMessages(order.customer_phone);
      await sendReply(order.customer_phone, messages.agent.stockConfirmationCourtesy());
      await markCourtesyMessageSent(order.number);
    } catch (error: any) {
      logger.error(`Error sending stock-confirmation courtesy message for order ${order.number}`, error);
    }
  }
}

/**
 * Sweeps orders overdue by 5+ minutes awaiting stock confirmation and
 * re-pushes the Confirm/Unavailable buttons to all admins as a reminder — for
 * a basket order, one message per item still waiting for an answer.
 */
export async function sendStockConfirmationAdminReminders(): Promise<void> {
  const overdue = await getOrdersAwaitingAdminReminder(5);
  if (overdue.length) {
    logger.debug(`[ADMIN STOCK] Admin reminder sweep: ${overdue.length} order(s) overdue past 5 minutes`);
  }
  for (const order of overdue) {
    try {
      const targets = order.items
        ? order.items
            .filter((i) => i.availabilityStatus === 'pending')
            .map((i) => ({ name: i.productName, reference: i.reference, prefix: 'admin_item', idSuffix: `${order.number}_${i.itemId}` }))
        : [{ name: order.product_name, reference: null, prefix: 'admin', idSuffix: order.number }];

      for (const { name, reference, prefix, idSuffix } of targets) {
        const buttonIds = [`${prefix}_confirm_${idSuffix}`, `${prefix}_unavailable_${idSuffix}`];
        await notifyAdminsWithTemplate(
          ({ admin: m }) => ({
            templateName: 'admin_stock_confirmation',
            bodyParams: [order.number, reference ? `${name} (${reference})` : name, m.reminderDetail(order.customer_first_name)],
            buttonPayloads: buttonIds,
            fallbackText: m.reminderBody(order.customer_first_name, name, order.number),
            fallbackButtons: { titles: [m.confirmButtonLabel(), m.unavailableButtonLabel()], ids: buttonIds },
          }),
          `5-min reminder ${idSuffix}`
        );
      }
      await markAdminReminderSent(order.number);
      logger.info(`[ADMIN STOCK] Sent 5-min reminder for order ${order.number}`);
    } catch (error: any) {
      logger.error(`[ADMIN STOCK] Error sending stock-confirmation admin reminder for order ${order.number}`, error);
    }
  }
}

/**
 * Creates a new order for a chosen product directly and asks the admin to
 * confirm stock — used only by the restock re-order path, where the customer
 * already said yes on the restock notification itself. (The add-on services
 * list this used to send first had no handler left after the move to the
 * agent, so the order stalled; the agent offers services via search_services.)
 */
async function startOrderForProduct(phone: string, product: Product, partType: string | null = null): Promise<void> {
  const orderNumber = await generateOrderNumber();
  await createOrder(orderNumber, phone, product, partType);
  await requestStockConfirmation(phone, orderNumber);
}

const WAITLIST_YES_EXTRA = /\b(add\s*me|notify\s*me|wait\s*list|waitlist|join\s*(the\s*)?waitlist|avisa[- ]?me|lista\s*de\s*espera)\b/i;

/**
 * Handles the customer's reply to a "join the waitlist?" offer for an
 * out-of-stock product, opting them in or acknowledging their decline.
 */
export async function processWaitlistOptIn(
  phone: string,
  reply: string,
  offer: PendingWaitlistOffer
): Promise<boolean> {
  const messages = await resolveMessages(phone);
  const isYes = isAffirmativeReply(reply, WAITLIST_YES_EXTRA);
  const isNo = isNegativeReply(reply);
  // A line of a multi-item order leaves the order either way, and the order goes on.
  const continueOrder = async (): Promise<void> => {
    if (!offer.orderItem) return;
    await declineOrderItem(offer.orderItem.orderNumber, offer.orderItem.itemId);
    await advanceAlternativeResolution(offer.orderItem.orderNumber, phone);
  };

  if (isYes) {
    await addToWaitlist(offer.productId, phone);
    await clearPendingWaitlistOffer(phone);
    await sendReply(phone, messages.agent.waitlistConfirmed(offer.query ?? offer.productName));
    await continueOrder();
    return true;
  }
  if (isNo) {
    await clearPendingWaitlistOffer(phone);
    // The order's own "moved forward without…" message answers a declined line.
    if (!offer.orderItem) await sendReply(phone, messages.agent.waitlistDeclined());
    await continueOrder();
    return true;
  }
  return false;
}

// Ids of the lists/buttons the system sends for an existing order. A tap on
// one of them is handled in code (handleOrderChoiceTap), never left to the
// agent to interpret; typed answers still go through answer_pending_choice.
export const ALT_PICK_PREFIX = 'alt_pick_';
export const STOCK_ALTERNATIVES_ID = 'stock_alternatives';
export const STOCK_WAITLIST_ID = 'stock_waitlist';
export const WAITLIST_JOIN_ID = 'waitlist_join';
export const WAITLIST_DECLINE_ID = 'waitlist_decline';

/**
 * Handles a tap on an alternatives list row or on the alternatives/waitlist
 * and waitlist opt-in buttons, routed by the WhatsApp controller before the
 * agent runs. A tap whose prompt is no longer pending (already answered or
 * expired) gets a short "no longer open" reply instead of reaching the agent.
 * Returns false for any other id.
 */
export async function handleOrderChoiceTap(phone: string, replyId: string, customerName: string | null): Promise<boolean> {
  const messages = await resolveMessages(phone);

  if (replyId.startsWith(ALT_PICK_PREFIX)) {
    const row = Number(replyId.slice(ALT_PICK_PREFIX.length));
    if (!Number.isInteger(row) || row < 1) return false;
    const [offer, options] = await Promise.all([getPendingAlternativeOffer(phone), getPendingOptions(phone)]);
    if (!offer || !options?.length) {
      await sendReply(phone, messages.agent.choiceExpired());
      return true;
    }
    const handled = await processAlternativeSelection(phone, null, `option_${row}`, options as Product[], offer);
    if (!handled) await sendReply(phone, messages.agent.optionNotFound());
    return true;
  }

  if (replyId === STOCK_ALTERNATIVES_ID || replyId === STOCK_WAITLIST_ID) {
    const offer = await getPendingStockUnavailableOffer(phone);
    if (!offer) {
      await sendReply(phone, messages.agent.choiceExpired());
      return true;
    }
    const firstName = customerName?.split(' ')[0] || messages.common.customerFallbackName;
    await processStockUnavailableChoice(phone, replyId === STOCK_ALTERNATIVES_ID ? 'yes' : 'no', offer, firstName);
    return true;
  }

  if (replyId === WAITLIST_JOIN_ID || replyId === WAITLIST_DECLINE_ID) {
    const offer = await getPendingWaitlistOffer(phone);
    if (!offer) {
      await sendReply(phone, messages.agent.choiceExpired());
      return true;
    }
    await processWaitlistOptIn(phone, replyId === WAITLIST_JOIN_ID ? 'yes' : 'no', offer);
    return true;
  }

  return false;
}

/**
 * Notifies everyone still waiting for an offer that just came back in stock
 * (admin stock edit in the panel; the inventory import claims its own rows
 * inside its transaction). Each request is claimed (status 'notified') before
 * the message goes out, so nobody is told twice.
 */
export async function notifyRestockedOffer(productId: number): Promise<number> {
  const product = await getProductById(productId);
  if (!product || product.quantity <= 0) return 0;
  const phones = await claimWaitingForRestock(productId);
  if (phones.length) {
    await notifyWaitlistedCustomers([{ productId, productName: product.name, phones }]);
  }
  return phones.length;
}

/**
 * After an inventory import restocks products, sends each waitlisted
 * customer a restock notification with order/decline buttons, in their own locale.
 */
export async function notifyWaitlistedCustomers(restockNotifications: RestockNotification[]): Promise<void> {
  for (const { productId, productName, phones } of restockNotifications) {
    const product = await getProductById(productId);
    if (!product) continue;

    for (const phone of phones) {
      try {
        const customer = await getCustomerByPhone(phone);
        const locale = await resolveLocale(phone);
        const messages = getMessages(locale);
        const firstName = customer?.name?.split(' ')[0] || messages.common.customerFallbackName;

        const vehicle = await resolveOrderedVehicle(phone, product);
        const vehicleSummary = vehicle ? `${vehicle.make} ${vehicle.model} ${vehicle.year}` : null;

        // Explicit ids so the tap is handled in code (handleRestockButton),
        // never left to the agent to interpret.
        // Sent as a template: the customer usually joined the waitlist days ago,
        // outside the 24-hour window where normal messages are delivered.
        const buttonIds = [`${RESTOCK_ORDER_PREFIX}${productId}`, `${RESTOCK_DECLINE_PREFIX}${productId}`];
        await sendWhatsAppTemplate(
          phone,
          {
            templateName: 'customer_restock_notice',
            bodyParams: [firstName, productName, formatPrice(product.price)],
            buttonPayloads: buttonIds,
            fallbackText: messages.agent.restockNotification(firstName, productName, vehicleSummary, formatPrice(product.price), product.supplier || ''),
            fallbackButtons: { titles: messages.agent.restockNotificationButtons, ids: buttonIds },
          },
          locale
        );
        await savePendingRestockOrderOffer(phone, { productId, productName });
      } catch (error: any) {
        logger.error(`Error sending restock notification to ${phone} for product ${productName}`, error);
      }
    }
  }
}

export const RESTOCK_ORDER_PREFIX = 'restock_order_';
export const RESTOCK_DECLINE_PREFIX = 'restock_decline_';

const RESTOCK_YES_EXTRA = /\b(order\s*now|order\s*it|pedir\s*agora|quero\s*encomendar|comprar)\b/i;
const RESTOCK_NO_EXTRA = /\b(not\s*now|maybe\s*later|agora\s*n[ãa]o)\b/i;

/**
 * Handles the customer's reply to a restock notification: on yes, starts
 * an order for the product (or falls back to the waitlist if it's out of
 * stock again); on no, acknowledges the decline.
 */
export async function processRestockOrderChoice(
  phone: string,
  reply: string,
  offer: { productId: number; productName: string }
): Promise<boolean> {
  const isYes = isAffirmativeReply(reply, RESTOCK_YES_EXTRA);
  const isNo = isNegativeReply(reply, RESTOCK_NO_EXTRA);
  if (!isYes && !isNo) return false;
  await applyRestockDecision(phone, offer, isYes);
  return true;
}

/**
 * Handles a tap on a restock notification's buttons
 * (`restock_order_<offerId>` / `restock_decline_<offerId>`), routed by the
 * WhatsApp controller before the agent runs. Returns false for any other id.
 */
export async function handleRestockButton(phone: string, buttonId: string): Promise<boolean> {
  const wantsOrder = buttonId.startsWith(RESTOCK_ORDER_PREFIX);
  if (!wantsOrder && !buttonId.startsWith(RESTOCK_DECLINE_PREFIX)) return false;
  const productId = Number(buttonId.slice((wantsOrder ? RESTOCK_ORDER_PREFIX : RESTOCK_DECLINE_PREFIX).length));
  if (!Number.isInteger(productId) || productId <= 0) return false;

  const product = await getProductByIdAnyStatus(productId);
  await applyRestockDecision(phone, { productId, productName: product?.name ?? '' }, wantsOrder);
  return true;
}

/**
 * The customer's answer to a restock notification, however it arrived (a
 * tap or a typed reply): on order, starts the order (or puts them back on
 * the waitlist if it sold out again meanwhile); on decline, records it and
 * sends a polite reply.
 */
async function applyRestockDecision(
  phone: string,
  offer: { productId: number; productName: string },
  wantsOrder: boolean
): Promise<void> {
  const messages = await resolveMessages(phone);
  // Only clear the pending offer when it is this product's (a later
  // notification for another product may be pending).
  const pending = await getPendingRestockOrderOffer(phone);
  if (!pending || pending.productId === offer.productId) await clearPendingRestockOrderOffer(phone);

  if (!wantsOrder) {
    await setWaitlistResponse(offer.productId, phone, 'declined');
    await sendReply(phone, messages.agent.restockDeclined());
    return;
  }
  const product = await getProductById(offer.productId);
  if (!product || product.quantity <= 0) {
    // Sold out again before they answered: back on the list.
    await addToWaitlist(offer.productId, phone);
    await sendReply(phone, messages.agent.waitlistConfirmed(product?.name || offer.productName));
    return;
  }
  await setWaitlistResponse(offer.productId, phone, 'ordered');
  await startOrderForProduct(phone, product);
}

export interface InventoryImportResult {
  inserted: number;
  updated: number;
  restockNotifications: RestockNotification[];
  skipped?: { row: number; reasons: string[] }[];
  /** Image names listed in the sheet with no uploaded file yet (a warning; the rows still imported). */
  missingImages: { record: string; name: string }[];
}

/**
 * Imports a batch of parsed inventory items into the DB and notifies any
 * waitlisted customers whose products were restocked as a result.
 */
export async function importInventoryBatch(
  items: ImportItem[],
  defaultSupplierId: number | null
): Promise<InventoryImportResult> {
  // The JSON batch may still send the old single imageUrl; treat it as names too.
  items = items.map((i) => (i.images?.length ? i : { ...i, images: parseImageNames(i.imageUrl) }));
  const result = await importProductsBatch(items, defaultSupplierId);
  await notifyWaitlistedCustomers(result.restockNotifications);
  const missingImages = await findMissingImages(
    'products',
    items.map((i) => ({ label: i.reference, images: i.images ?? [] }))
  );
  return { ...result, missingImages };
}

const HEADER_ALIASES: Record<string, string[]> = {
  reference: ['sku', 'reference', 'referencia', 'ref'],
  name: ['product', 'produto', 'name', 'nome'],
  price: ['price', 'preco', 'preço'],
  quantity: ['quantity', 'quantidade', 'qty', 'stock'],
  supplierName: ['supplier name', 'supplier', 'supplier_name', 'fornecedor', 'nome_fornecedor'],
  supplierAddress: ['supplier address', 'supplier_address', 'endereco_fornecedor', 'supplier_province', 'provincia_fornecedor'],
  supplierPhone: ['supplier phone', 'supplier_phone', 'telefone_fornecedor'],
  category: ['category', 'categoria'],
  subcategory: ['subcategory', 'subcategoria'],
  productType: ['product_type', 'part_type', 'product type', 'part type', 'tipo_peca'],
  vehicleMake: ['vehicle_make', 'vehicle make', 'marca_veiculo'],
  vehicleModel: ['vehicle_model', 'vehicle model', 'modelo_veiculo'],
  yearStart: ['year_start', 'year start', 'ano_inicio'],
  yearEnd: ['year_end', 'year end', 'ano_fim'],
  engine: ['engine', 'motor'],
  deliveryTime: ['delivery_time', 'delivery time', 'prazo_entrega'],
  brand: ['part_brand', 'brand', 'marca'],
  oemReference: ['oem_reference', 'oem reference', 'referencia_oem'],
  engineNumber: ['engine_number', 'engine number', 'numero_motor'],
  viscosity: ['viscosity', 'viscosidade'],
  engineType: ['engine_type', 'engine type', 'tipo_motor'],
  volumeLiters: ['volume_liters', 'volume liters', 'volume_litros'],
  specification: ['specification', 'especificacao'],
  intervalKm: ['interval_km', 'interval km', 'intervalo_km'],
  // `images`: image-library names (e.g. "oilfilter_1, oilfilter_2"). The old
  // image_url headers still map here, so older sheets keep importing.
  images: ['images', 'imagens', 'image_names', 'image_url', 'image url', 'url_imagem'],
  synonyms: ['synonyms', 'sinonimos'],
  description: ['description', 'descricao', 'descrição'],
};

const REQUIRED_COLUMNS: { field: keyof typeof HEADER_ALIASES; label: string }[] = [
  { field: 'reference', label: 'SKU' },
  { field: 'name', label: 'Product' },
  { field: 'price', label: 'Price' },
  { field: 'quantity', label: 'Quantity' },
  { field: 'supplierName', label: 'Supplier Name' },
  { field: 'category', label: 'Category' },
  { field: 'subcategory', label: 'Subcategory' },
  { field: 'productType', label: 'Part Type' },
  { field: 'vehicleMake', label: 'Vehicle Make' },
  { field: 'deliveryTime', label: 'Delivery Time' },
  { field: 'synonyms', label: 'Synonyms' },
  { field: 'description', label: 'Description' },
];

/**
 * Checks an uploaded spreadsheet's header row against the required
 * inventory columns (accepting any known alias) and returns the labels of any that are missing.
 */
function getMissingRequiredColumns(headerRow: unknown[]): string[] {
  const headerSet = new Set(headerRow.map((h) => String(h ?? '').trim().toLowerCase()));
  return REQUIRED_COLUMNS.filter(({ field }) => !HEADER_ALIASES[field].some((alias) => headerSet.has(alias))).map(
    ({ label }) => label
  );
}

/**
 * Validates and normalizes a single spreadsheet row into an ImportItem,
 * resolving header aliases, or returns the list of validation failure
 * reasons if the row is invalid. subcategory/product_type are free text —
 * only checked for presence, not against any allow-list.
 */
function validateRow(row: Record<string, any>, rowNumber: number): { item: ImportItem } | { reasons: string[] } {
  const lowerRow = Object.fromEntries(Object.entries(row).map(([k, v]) => [k.trim().toLowerCase(), v]));
  const pick = (field: string) => {
    for (const alias of HEADER_ALIASES[field]) {
      if (lowerRow[alias] !== undefined && lowerRow[alias] !== '') return lowerRow[alias];
    }
    return undefined;
  };
  const pickStr = (field: string) => {
    const v = pick(field);
    return v !== undefined ? String(v) : undefined;
  };
  const pickNum = (field: string) => {
    const v = pick(field);
    if (v === undefined) return undefined;
    const n = Number(v);
    return Number.isNaN(n) ? undefined : n;
  };
  const pickInt = (field: string) => {
    const n = pickNum(field);
    return n !== undefined && Number.isInteger(n) ? n : undefined;
  };

  const reasons: string[] = [];

  const reference = pick('reference');
  if (!reference) reasons.push('Reference is required.');

  const name = pick('name');
  if (!name) reasons.push('Name is required.');

  const priceRaw = pick('price');
  const price = Number(priceRaw);
  if (priceRaw === undefined || Number.isNaN(price) || price < 0) {
    reasons.push('Price is required and must be a non-negative number.');
  }

  const quantityRaw = pick('quantity');
  const quantity = Number(quantityRaw);
  if (quantityRaw === undefined || !Number.isInteger(quantity) || quantity < 0) {
    reasons.push('Quantity is required and must be a non-negative whole number.');
  }

  const supplierName = pick('supplierName');
  if (!supplierName) reasons.push('Supplier is required.');

  const category = pick('category');
  if (!category) reasons.push('Category is required.');

  const subcategory = pick('subcategory');
  // service_category tracks subcategory directly now (see db/schema.sql's
  // products table comment) — no more subcategory→bucket lookup.
  const serviceCategory = subcategory ? String(subcategory) : undefined;
  if (!subcategory) reasons.push('Subcategory is required.');

  const productType = pick('productType');
  if (!productType) reasons.push('Part Type is required.');

  const vehicleMake = pick('vehicleMake');
  if (!vehicleMake) reasons.push('Vehicle Make is required.');

  const deliveryTime = pick('deliveryTime');
  if (!deliveryTime) reasons.push('Delivery Time is required.');

  const synonyms = pick('synonyms');
  if (!synonyms) reasons.push('Synonyms is required.');

  const description = pick('description');
  if (!description) reasons.push('Description is required.');

  if (reasons.length) return { reasons: reasons.map((r) => `Row ${rowNumber}: ${r}`) };

  return {
    item: {
      reference: String(reference),
      name: String(name),
      price,
      quantity,
      supplierName: String(supplierName),
      supplierAddress: pickStr('supplierAddress'),
      supplierPhone: pickStr('supplierPhone'),
      category: String(category),
      subcategory: String(subcategory),
      serviceCategory: serviceCategory!,
      productType: String(productType),
      vehicleMake: String(vehicleMake),
      vehicleModel: pickStr('vehicleModel'),
      yearStart: pickInt('yearStart'),
      yearEnd: pickInt('yearEnd'),
      engine: pickStr('engine'),
      deliveryTime: String(deliveryTime),
      brand: pickStr('brand'),
      oemReference: pickStr('oemReference'),
      engineNumber: pickStr('engineNumber'),
      viscosity: pickStr('viscosity'),
      engineType: pickStr('engineType'),
      volumeLiters: pickNum('volumeLiters'),
      specification: pickStr('specification'),
      intervalKm: pickInt('intervalKm'),
      images: parseImageNames(pickStr('images')),
      synonyms: String(synonyms),
      description: String(description),
    },
  };
}

/**
 * Parses an uploaded Excel inventory file, validates its header and every
 * data row, then imports the valid rows and returns the import result
 * alongside any rows that had to be skipped.
 */
export async function importInventoryFromFile(fileBuffer: Buffer): Promise<InventoryImportResult> {
  const workbook = XLSX.read(fileBuffer, { type: 'buffer' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];

  const headerRow = (XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 })[0] as unknown[] | undefined) ?? [];
  const missingColumns = getMissingRequiredColumns(headerRow);
  if (missingColumns.length) {
    throw new ApiError(400, `Missing required column(s): ${missingColumns.join(', ')}.`);
  }

  const rawRows = XLSX.utils.sheet_to_json<Record<string, any>>(sheet);
  if (!rawRows.length) {
    throw new ApiError(400, 'The file has no data rows.');
  }

  const items: ImportItem[] = [];
  const skipped: { row: number; reasons: string[] }[] = [];
  rawRows.forEach((row, i) => {
    const rowNumber = i + 2;
    const result = validateRow(row, rowNumber);
    if ('reasons' in result) skipped.push({ row: rowNumber, reasons: result.reasons });
    else items.push(result.item);
  });

  const result = await importInventoryBatch(items, null);
  return { ...result, skipped };
}

const TEMPLATE_HEADER_ROW = [
  'SKU',
  'Product',
  'Price',
  'Quantity',
  'Supplier Name',
  'Supplier Address',
  'Supplier Phone',
  'Category',
  'Subcategory',
  'Part Type',
  'Vehicle Make',
  'Vehicle Model',
  'Year Start',
  'Year End',
  'Engine',
  'Delivery Time',
  'Brand',
  'OEM Reference',
  'Engine Number',
  'Viscosity',
  'Engine Type',
  'Volume Liters',
  'Specification',
  'Interval Km',
  'Images',
  'Synonyms',
  'Description',
];

/**
 * Generates a blank Excel workbook containing only the expected inventory
 * import header row, for staff to download as a starting template.
 */
export function generateInventoryTemplateFile(): Buffer {
  const worksheet = XLSX.utils.aoa_to_sheet([TEMPLATE_HEADER_ROW]);
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, worksheet, 'Inventory');
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}
