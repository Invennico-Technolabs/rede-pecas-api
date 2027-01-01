import { Request, Response } from 'express';
import { logger } from '../config/logger.js';
import * as customerService from '../services/customer.service.js';
import { getCustomerByPhone } from '../models/customer.model.js';
import * as vehicleService from '../services/vehicle.service.js';
import * as productService from '../services/product.service.js';
import * as serviceOfferService from '../services/serviceOffer.service.js';
import * as orderProfileService from '../services/orderProfile.service.js';
import * as orderStatusService from '../services/orderStatus.service.js';
import * as paymentService from '../services/payment.service.js';
import * as sessionService from '../services/session.service.js';
import { sendReply, sendReplyButtons } from '../services/reply.service.js';
import { sendTypingIndicator, notifyAdminsWithTemplate } from '../services/whatsapp.service.js';
import { getAdminByPhone } from '../models/adminUser.model.js';
import { config } from '../config/config.js';
import { runSerialized } from '../utils/keyedQueue.js';
import { handleInboundWithSalesAgent } from '../services/salesAgent.service.js';
import { getAiSettings } from '../services/aiSettings.service.js';
import { isAiBudgetAvailable } from '../services/aiUsage.service.js';
import type { AgentUnavailableReason } from '../i18n/messages.js';
import { getProductById } from '../models/product.model.js';

/**
 * Backs the GET webhook verification handshake required by Meta.
 */
export async function verifyWebhook(req: Request, res: Response): Promise<void> {
  const verifyToken = config.whatsapp.verifyToken;
  if (
    req.query['hub.mode'] === 'subscribe' &&
    req.query['hub.verify_token'] === verifyToken
  ) {
    res.send(req.query['hub.challenge']);
  } else {
    res.sendStatus(403);
  }
}

/**
 * Backs the POST webhook message intake — responds 200 to Meta immediately,
 * deduplicates deliveries, and serializes processing per customer phone.
 */
export async function receiveWebhookMessage(req: Request, res: Response): Promise<void> {
  res.sendStatus(200);

  try {
    const entry = req.body?.entry?.[0];
    const change = entry?.changes?.[0];
    // Meta accepts a send with 200 and reports a failed delivery later as a status update.
    for (const status of change?.value?.statuses ?? []) {
      if (status?.status === 'failed') {
        logger.warn(`[DELIVERY FAILED] to ${status.recipient_id} message ${status.id}`, status.errors);
      }
    }
    const msg = change?.value?.messages?.[0];
    if (!msg) return;

    if (!(await sessionService.claimInboundMessage(msg.id))) {
      logger.info(`[${msg.from}] Duplicate webhook delivery for message ${msg.id} — ignored`);
      return;
    }

    await sendTypingIndicator(msg.id);

    const phone = msg.from;
    const customerText =
      msg.type === 'text' ? msg.text?.body :
      msg.type === 'interactive' ? (msg.interactive?.button_reply?.title || msg.interactive?.list_reply?.title) :
      msg.type === 'button' ? msg.button?.text :
      null;
    const listReplyId: string | null = msg.type === 'interactive' ? (msg.interactive?.list_reply?.id || null) : null;
    const buttonReplyId: string | null =
      msg.type === 'interactive' ? (msg.interactive?.button_reply?.id || null) :
      msg.type === 'button' ? (msg.button?.payload || null) :
      null;
    const mediaType = msg.type;
    const mediaId = msg.image?.id || msg.document?.id || null;
    const location: orderProfileService.SharedLocation | null =
      msg.type === 'location' && typeof msg.location?.latitude === 'number' && typeof msg.location?.longitude === 'number'
        ? {
            latitude: msg.location.latitude,
            longitude: msg.location.longitude,
            name: msg.location.name ?? null,
            address: msg.location.address ?? null,
          }
        : null;

    logger.info(`[${phone}] Webhook type: ${mediaType}, text: ${customerText}`);

    await runSerialized(phone, () =>
      processMessageFlow(phone, customerText, mediaType, mediaId, listReplyId, buttonReplyId, location)
    );
  } catch (error: any) {
    logger.error('Error in WhatsApp webhook processing', error);
  }
}

/**
 * Single-entry WhatsApp message pipeline:
 *  1. Admin button actions (stock confirmation, payment approval/rejection)
 *  2. Binary transport actions (language switch, finished-invoice status button,
 *     shared WhatsApp location pin, payment-proof / vehicle-document media)
 *  3. Everything else → AI + Tool-Calling Orchestrator (`handleInboundWithSalesAgent`)
 */
async function processMessageFlow(
  phone: string,
  customerText: string | null,
  mediaType: string,
  mediaId: string | null,
  listReplyId: string | null = null,
  buttonReplyId: string | null = null,
  location: orderProfileService.SharedLocation | null = null
): Promise<void> {
  // 1. Admin reply buttons
  const admin = await getAdminByPhone(phone);
  if (admin) {
    logger.info(`[ADMIN] Inbound message from admin ${phone} (${admin.name}), buttonReplyId=${buttonReplyId}`);
    if (!buttonReplyId) return;

    if (buttonReplyId.startsWith('admin_approve_payment_') || buttonReplyId.startsWith('admin_reject_payment_')) {
      await paymentService.processAdminPaymentReply(phone, buttonReplyId);
    } else if (buttonReplyId.startsWith('admin_item_')) {
      await productService.processAdminItemStockReply(phone, buttonReplyId);
    } else {
      await productService.processAdminStockReply(phone, buttonReplyId);
    }
    return;
  }

  // A brand-new phone number gets the fixed welcome below (brand intro, name
  // question and the 🌐 language button) instead of an AI-written greeting.
  const isNewCustomer = !(await getCustomerByPhone(phone));
  const customer = await customerService.getOrCreateCustomer(phone, { welcome: false });
  if (!customer) return;

  const chatLogText =
    customerText ||
    (location
      ? `[Location: ${location.latitude}, ${location.longitude}${location.name ? ` (${location.name})` : ''}${location.address ? ` - ${location.address}` : ''}]`
      : mediaId
        ? `[${mediaType}]`
        : null);
  if (chatLogText) {
    await sessionService.appendChatMessage(phone, 'in', chatLogText);
  }

  // First contact: the welcome answers this message and Claude isn't called.
  // The message is already in the history, so a request in it ("Olá, preciso
  // de pastilhas para…") is picked up by the agent once they give their name.
  if (isNewCustomer) {
    await customerService.sendWelcome(phone);
    return;
  }

  const messages = await customerService.resolveMessages(phone);

  // 2. Inactive customer block
  if (customer.active === false) {
    await sendReply(phone, messages.common.accountInactive());
    if (await sessionService.claimInactiveCustomerAlert(phone)) {
      const custName = customer.name || 'Cliente';
      await notifyAdminsWithTemplate(
        ({ admin: m }) => ({
          templateName: 'admin_general_alert',
          bodyParams: [m.alertTitles.inactiveCustomer, `${custName} (${phone})`, m.inactiveCustomerDetail()],
          fallbackText: m.inactiveCustomerAttempt(custName, phone),
        }),
        `inactive customer ${phone}`
      );
    }
    return;
  }

  // 3. Direct deterministic transport actions
  if (buttonReplyId === customerService.SWITCH_LANGUAGE_ID || listReplyId === customerService.SWITCH_LANGUAGE_ID) {
    await customerService.switchLanguage(phone, customer);
    return;
  }

  if (buttonReplyId?.startsWith('order_status_')) {
    await orderStatusService.processOrderStatusButton(phone, buttonReplyId);
    return;
  }

  // Restock notification buttons: order now / not now, handled in code.
  if (buttonReplyId && (await productService.handleRestockButton(phone, buttonReplyId))) {
    return;
  }

  // Taps on the lists/buttons the system sent for an existing order
  // (alternatives list, alternatives-or-waitlist, waitlist opt-in): handled in code.
  const choiceTapId = listReplyId || buttonReplyId;
  if (choiceTapId && (await productService.handleOrderChoiceTap(phone, choiceTapId, customer.name))) {
    return;
  }

  // Installation service question for one part (after stock is confirmed): handled in code.
  if (choiceTapId && (await serviceOfferService.handleServiceTap(phone, choiceTapId))) {
    return;
  }

  // Ways to add a vehicle: the photo option is handled in code, since only then
  // is a photo read as a vehicle document. VIN and manual go on to the agent.
  if (choiceTapId === vehicleService.VEHICLE_PHOTO_ID) {
    await vehicleService.askForVehiclePhoto(phone);
    return;
  }
  if (choiceTapId === vehicleService.VEHICLE_VIN_ID || choiceTapId === vehicleService.VEHICLE_MANUAL_ID) {
    await sessionService.clearVehiclePhotoExpected(phone);
  }

  // "✅ Yes, use this" on the saved delivery details → summary, proforma and
  // payment question straight away; then the payment-method buttons. Both in code.
  if (buttonReplyId === 'order_profile_use_saved' && (await productService.handleUseSavedProfileTap(phone))) {
    return;
  }
  if (buttonReplyId && (await paymentService.handlePaymentMethodTap(phone, buttonReplyId))) {
    return;
  }

  if (location) {
    // The agent turns the pin into a readable address; the coordinates are
    // kept aside and stored with it by save_customer_profile (admin map link).
    await sessionService.saveSharedLocation(phone, { latitude: location.latitude, longitude: location.longitude });
    const handled = await handleInboundWithSalesAgent(
      phone,
      `[Shared location: ${location.latitude}, ${location.longitude}${location.name ? ` (${location.name})` : ''}${location.address ? ` - ${location.address}` : ''}]`
    );
    if (!handled) await handleAgentUnavailable(phone, customer.name);
    return;
  }

  if ((mediaType === 'image' || mediaType === 'document') && mediaId) {
    // A vehicle document only when the customer chose the photo option.
    if (await sessionService.isVehiclePhotoExpected(phone)) {
      await vehicleService.processVehicleDocument(phone, mediaId);
      return;
    }
    const firstName = customer.name?.split(' ')[0] || messages.common.customerFallbackName;
    if (await paymentService.handlePaymentProofMedia(phone, mediaId, mediaType, firstName)) return;
    logger.info(`[MEDIA] Unrequested ${mediaType} from ${phone}: no vehicle photo or payment proof expected`);
    await sendReplyButtons(phone, messages.common.unexpectedFile(), messages.common.unexpectedFileButtons, ['add_vehicle']);
    return;
  }

  // 4. Normalize interactive button/list tap into unambiguous text for the AI Orchestrator
  let agentInput = customerText ?? '';
  const offerTapId = buttonReplyId?.startsWith('select_offer_')
    ? buttonReplyId
    : listReplyId?.startsWith('select_offer_')
      ? listReplyId
      : null;

  if (offerTapId) {
    const offerId = Number(offerTapId.replace('select_offer_', ''));
    const product = Number.isInteger(offerId) ? await getProductById(offerId) : null;
    if (product) {
      agentInput = `[SELECTED_OFFER_ID: ${offerId}] ${product.name}`;
    }
  } else if (buttonReplyId) {
    agentInput = `${customerText || buttonReplyId} [tap_id: ${buttonReplyId}]`;
  } else if (listReplyId) {
    agentInput = `${customerText || listReplyId} [tap_id: ${listReplyId}]`;
  }

  if (!agentInput.trim()) return;

  // 5. Single-path AI + Tool-Calling Orchestrator
  const handled = await handleInboundWithSalesAgent(phone, agentInput);
  if (!handled) await handleAgentUnavailable(phone, customer.name);
}

/**
 * The agent couldn't answer. An AI error is often a one-off, so the customer
 * is asked to send the message again every time it happens. With the AI
 * switched off or the monthly budget used up, they are told once per hour that
 * the team will reply, and messages in between stay unanswered on purpose.
 * Admins get one push per hour per customer in every case.
 */
async function handleAgentUnavailable(phone: string, customerName: string | null): Promise<void> {
  const { enabled } = await getAiSettings();
  const aiAvailable = enabled && (await isAiBudgetAvailable());
  const firstThisHour = await sessionService.claimAgentUnavailableNotice(phone);

  const messages = await customerService.resolveMessages(phone);
  if (aiAvailable) {
    await sendReply(phone, messages.common.agentTryAgain());
  } else if (firstThisHour) {
    await sendReply(phone, messages.common.agentUnavailable());
  }
  if (!firstThisHour) return;

  const reason: AgentUnavailableReason = !enabled ? 'switched_off' : !aiAvailable ? 'budget_used' : 'ai_error';
  const name = customerName || 'Cliente';
  await notifyAdminsWithTemplate(
    ({ admin: m }) => ({
      templateName: 'admin_general_alert',
      bodyParams: [m.alertTitles.agentUnavailable, `${name} (${phone})`, m.agentUnavailableDetail(reason)],
      fallbackText: m.agentUnavailable(name, phone, reason),
    }),
    `agent unavailable for ${phone}`
  );
  logger.warn(`[AGENT UNAVAILABLE] ${phone}: ${reason} — customer notified, admins alerted`);
}
