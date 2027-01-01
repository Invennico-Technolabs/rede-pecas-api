import { db } from '../config/db.js';
import { logger } from '../config/logger.js';
import { sendWhatsAppMessage, downloadWhatsAppMedia, notifyAdminsWithTemplate } from './whatsapp.service.js';
import { saveDocument } from './storage.service.js';
import { sendReply, sendReplyButtons } from './reply.service.js';
import { generateInvoicePDF, sendFinalInvoiceWhatsApp } from './pdf.service.js';
import { extractPaymentProofData } from './ai.service.js';
import {
  getOrderByNumber,
  getLatestOrderByStatus,
  getLatestOrderForExtraProof,
  savePaymentProof,
  updateOrderStatus,
  getOrderAmount,
} from '../models/order.model.js';
import { getSupplierPhoneById } from '../models/supplier.model.js';
import { getCustomerByPhone } from '../models/customer.model.js';
import { getAdminByPhone } from '../models/adminUser.model.js';
import { createAlert } from '../models/alert.model.js';
import { formatPrice, formatAddressWithMap } from '../utils/helpers.js';
import { t, getMessages } from '../i18n/messages.js';
import { resolveMessages, resolveLocale } from './customer.service.js';
import { resolveAdminMessages } from './adminMessages.service.js';
import { resetSearchSession, clearVehiclePhotoExpected } from './session.service.js';

/**
 * Builds the locale-aware catalog of available payment methods (bank
 * transfer, bank deposit, Multicaixa Express, mobile POS), each with its
 * display name, instructions text, and whether it requires a proof upload.
 */
export function getPaymentMethods(locale: 'pt' | 'en') {
  const messages = getMessages(locale);
  return {
    BANK_TRANSFER: {
      id: 'bank_transfer',
      name: messages.payment.methods.bankTransfer.name,
      emoji: '🏦',
      instructions: (orderNumber: string, amount: number) =>
        messages.payment.methods.bankTransfer.instructions(orderNumber, formatPrice(amount)),
      requiresProof: true,
    },

    BANK_DEPOSIT: {
      id: 'bank_deposit',
      name: messages.payment.methods.bankDeposit.name,
      emoji: '🏧',
      instructions: (orderNumber: string, amount: number) =>
        messages.payment.methods.bankDeposit.instructions(orderNumber, formatPrice(amount)),
      requiresProof: true,
    },

    MULTICAIXA_EXPRESS: {
      id: 'multicaixa_express',
      name: messages.payment.methods.multicaixaExpress.name,
      emoji: '📱',
      instructions: (orderNumber: string, amount: number) =>
        messages.payment.methods.multicaixaExpress.instructions(orderNumber, formatPrice(amount)),
      requiresProof: true,
    },

    MOBILE_POS: {
      id: 'mobile_pos',
      name: messages.payment.methods.mobilePOS.name,
      emoji: '💳',
      instructions: (orderNumber: string, amount: number) =>
        messages.payment.methods.mobilePOS.instructions(orderNumber, formatPrice(amount)),
      requiresProof: false,
    },
  };
}

/**
 * Sends the customer the payment-method choice buttons for an order, with the
 * proforma PDF attached, and moves the order into the awaiting_payment_method state.
 */
export async function askPaymentMethod(
  phone: string,
  orderNumber: string,
  amount: number,
  proformaMediaId: string
): Promise<void> {
  const messages = await resolveMessages(phone);
  const message =
    `📄 ${messages.pdf.sendMessage.documentCaption(orderNumber)}\n\n` +
    messages.payment.askMethodBody(orderNumber, formatPrice(amount));

  await sendReplyButtons(phone, message, messages.payment.askMethodButtons, [...PAYMENT_METHOD_TAP_IDS], {
    type: 'document',
    id: proformaMediaId,
    filename: `Proforma_${orderNumber}.pdf`,
  });

  await db.query(
    `UPDATE orders SET status = 'awaiting_payment_method' WHERE number = $1`,
    [orderNumber]
  );
}

// Explicit ids on the payment-method buttons, in askMethodButtons order
// (Bank, Multicaixa, Mobile POS): a tap is handled in code
// (handlePaymentMethodTap), never left to the agent to interpret.
const PAYMENT_METHOD_TAP_IDS = ['pay_bank_transfer', 'pay_multicaixa', 'pay_mobile_pos'] as const;

/**
 * Handles a tap on the payment-method buttons: confirms the method on the
 * customer's order that is waiting for one and sends its instructions.
 * A tap with no order waiting for a method gets the "no longer open" reply.
 * Returns false for any other id.
 */
export async function handlePaymentMethodTap(phone: string, replyId: string): Promise<boolean> {
  if (!(PAYMENT_METHOD_TAP_IDS as readonly string[]).includes(replyId)) return false;
  const order = await getLatestOrderByStatus(phone, ['awaiting_payment_method', 'awaiting_bank_subtype', 'awaiting_payment_proof']);
  if (!order) {
    const messages = await resolveMessages(phone);
    await sendReply(phone, messages.agent.choiceExpired());
    return true;
  }
  const method = await resolvePaymentMethod(phone, replyId.slice('pay_'.length));
  if (!method) return false;
  const amount = await getOrderAmount(order.number);
  await confirmMethodAndSendInstructions(phone, order.number, amount, method);
  return true;
}

/** One entry of getPaymentMethods: id, name, instructions and requiresProof. */
export type PaymentMethod = ReturnType<typeof getPaymentMethods>[keyof ReturnType<typeof getPaymentMethods>];

/**
 * Maps the sales agent's method name (its tool enum) to the customer's
 * locale-aware payment method, or null for an unknown name.
 */
export async function resolvePaymentMethod(phone: string, name: string): Promise<PaymentMethod | null> {
  const methods = getPaymentMethods(await resolveLocale(phone));
  const byName: Record<string, PaymentMethod> = {
    bank_transfer: methods.BANK_TRANSFER,
    bank_deposit: methods.BANK_DEPOSIT,
    multicaixa: methods.MULTICAIXA_EXPRESS,
    multicaixa_express: methods.MULTICAIXA_EXPRESS,
    mobile_pos: methods.MOBILE_POS,
  };
  return byName[name] ?? null;
}

/**
 * Records the chosen payment method on the order, moves it to
 * awaiting-proof or awaiting-agent-confirmation depending on the method, sends
 * the payment instructions, and notifies staff if no proof upload is required.
 */
export async function confirmMethodAndSendInstructions(
  phone: string,
  orderNumber: string,
  amount: number,
  method: PaymentMethod
): Promise<void> {
  await db.query(
    `UPDATE orders
     SET payment_method = $1,
         status = $2
     WHERE number = $3`,
    [
      method.id,
      method.requiresProof ? 'awaiting_payment_proof' : 'awaiting_agent_confirmation',
      orderNumber,
    ]
  );

  // The next file will be the payment proof, not a vehicle photo.
  await clearVehiclePhotoExpected(phone);

  await sendWhatsAppMessage(phone, method.instructions(orderNumber, amount));

  if (!method.requiresProof) {
    await notifyAgentInPersonPayment(orderNumber, phone, amount, method);
  }
}

type ProofMediaType = 'image' | 'document';

/**
 * Entry point for a photo/PDF the customer sent. While a payment is in
 * progress the file is always handled here, valid proof or not, and the
 * customer is told the result. Returns false only when there is no such order.
 */
export async function handlePaymentProofMedia(
  phone: string,
  mediaId: string,
  mediaType: ProofMediaType,
  customerName: string
): Promise<boolean> {
  const waiting = await getLatestOrderByStatus(phone, ['awaiting_payment_proof']);
  if (waiting) {
    await processPaymentProof(phone, waiting, mediaId, mediaType, customerName);
    return true;
  }

  const order = await getLatestOrderForExtraProof(phone);
  if (!order) return false;
  await processExtraPaymentProof(phone, order, mediaId, mediaType, customerName);
  return true;
}

/**
 * Downloads a possible payment proof and checks it with Claude Vision.
 * `extracted` is null when the AI couldn't check it (budget reached, API down).
 */
async function downloadAndCheckProof(phone: string, orderNumber: string, mediaId: string, mediaType: ProofMediaType) {
  const fileBase64 = await downloadWhatsAppMedia(mediaId);
  let extracted: Awaited<ReturnType<typeof extractPaymentProofData>> = null;
  if (fileBase64) {
    try {
      extracted = await extractPaymentProofData(fileBase64, mediaType);
    } catch (error: any) {
      logger.error(`[PAYMENT] Vision error validating proof for order ${orderNumber} from ${phone}: ${error.message}`);
    }
  }
  return { fileBase64, extracted };
}

/** Keeps our own copy of a proof: Meta's media ids expire after ~30 days. */
async function storeProofFile(
  phone: string,
  orderNumber: string,
  mediaId: string,
  mediaType: ProofMediaType,
  fileBase64: string
): Promise<void> {
  await saveDocument(
    phone,
    'payment_proof',
    Buffer.from(fileBase64, 'base64'),
    mediaType === 'document' ? 'application/pdf' : 'image/jpeg',
    orderNumber,
    mediaId
  );
}

/**
 * Handles the proof an order is waiting for: validates it, then either asks
 * the customer to resend it or submits it to the admins for approval.
 */
async function processPaymentProof(
  phone: string,
  order: { number: string; payment_method: string },
  mediaId: string,
  mediaType: ProofMediaType,
  customerName: string
): Promise<void> {
  const messages = await resolveMessages(phone);
  const { number } = order;

  await updateOrderStatus(number, 'awaiting_proof_verification');

  const { fileBase64, extracted } = await downloadAndCheckProof(phone, number, mediaId, mediaType);
  // Stored whether or not it validates below.
  if (fileBase64) await storeProofFile(phone, number, mediaId, mediaType, fileBase64);

  // Reject only what the customer can actually fix: a file we couldn't
  // download, or one Claude looked at and judged not a valid proof. When the
  // AI couldn't check it at all (monthly budget reached, Anthropic down),
  // `extracted` is null — rejecting then would block every payment, so the
  // proof goes to the admins unverified; they approve/reject every proof by
  // hand anyway.
  if (!fileBase64 || extracted?.valid === false) {
    logger.info(
      `[PAYMENT] Rejected proof for order ${number} from ${phone}: ${extracted?.reason || 'could not download file'}`
    );
    await updateOrderStatus(number, 'awaiting_payment_proof');
    await sendReply(phone, messages.payment.proofInvalid());
    return;
  }

  if (extracted) {
    logger.info(
      `[PAYMENT] Proof extracted for order ${number}: amount=${extracted.amount} date=${extracted.date} reference=${extracted.reference}`
    );
  } else {
    logger.warn(`[PAYMENT] Proof for order ${number} not AI-checked (AI unavailable) — forwarding to admins for manual review`);
  }

  await submitProofForReview(phone, order, mediaId, mediaType, customerName, messages.payment.proofReceivedCustomer(customerName));
}

/**
 * Handles a file sent while no order is waiting for a proof: a second proof
 * for a payment being verified, a new one after a rejection, or one sent
 * before choosing the payment method. When it isn't a valid proof the order is
 * left as it is and the customer is told so, and how to add a vehicle instead.
 */
async function processExtraPaymentProof(
  phone: string,
  order: { number: string; status: string; payment_method: string | null },
  mediaId: string,
  mediaType: ProofMediaType,
  customerName: string
): Promise<void> {
  const { number, status, payment_method } = order;
  const methodChosen = !['awaiting_payment_method', 'awaiting_bank_subtype'].includes(status);

  const { fileBase64, extracted } = await downloadAndCheckProof(phone, number, mediaId, mediaType);
  const messages = await resolveMessages(phone);
  // Not checked by the AI: only assume a proof where one was already part of
  // the payment, so it isn't lost.
  const isProof = extracted ? extracted.valid : methodChosen && payment_method !== 'mobile_pos';
  if (!fileBase64 || !isProof) {
    logger.info(
      `[PAYMENT] File from ${phone} not accepted as a proof for order ${number} (status ${status}): ` +
        (!fileBase64 ? 'could not download file' : extracted?.reason || 'not checked by the AI')
    );
    await sendReply(phone, messages.payment.extraFileNotProof(number));
    return;
  }

  await storeProofFile(phone, number, mediaId, mediaType, fileBase64);

  if (!methodChosen || !payment_method) {
    logger.info(`[PAYMENT] Proof from ${phone} before a payment method was chosen for order ${number}`);
    await sendReplyButtons(phone, messages.payment.chooseMethodBeforeProof(number), messages.payment.askMethodButtons, [
      ...PAYMENT_METHOD_TAP_IDS,
    ]);
    return;
  }

  logger.info(`[PAYMENT] Extra proof for order ${number} from ${phone} (status was ${status}, aiChecked=${!!extracted})`);
  await submitProofForReview(
    phone,
    { number, payment_method },
    mediaId,
    mediaType,
    customerName,
    messages.payment.extraProofReceived(number)
  );
}

/**
 * Puts an accepted proof on the order (replacing an earlier one), confirms it
 * to the customer, and sends it to the admins for approval.
 */
async function submitProofForReview(
  phone: string,
  order: { number: string; payment_method: string },
  mediaId: string,
  mediaType: ProofMediaType,
  customerName: string,
  customerReply: string
): Promise<void> {
  const { number, payment_method } = order;
  if (!(await savePaymentProof(number, mediaId, mediaType))) {
    logger.info(`[PAYMENT] Order ${number} was approved while a proof from ${phone} was being checked — proof not attached`);
    return;
  }

  await sendReply(phone, customerReply);

  const amount = await getOrderAmount(number);
  const methodName = paymentMethodName(payment_method, await resolveLocale(phone));
  await createAlert(
    'payment_proof',
    number,
    `Comprovativo de pagamento recebido para o pedido ${number} (${methodName}, ${formatPrice(amount)}) — cliente ${phone}.`
  );

  await notifyAdminsPaymentProofReceived(number, phone, mediaId, mediaType, amount, payment_method, customerName);
}

/** Display name of a stored payment method id, in the given language. */
function paymentMethodName(methodId: string, locale: 'pt' | 'en'): string {
  return Object.values(getPaymentMethods(locale)).find((method) => method.id === methodId)?.name || methodId;
}

/**
 * Pushes an interactive WhatsApp message to every admin with the payment
 * proof as the header image/document and Approve/Reject buttons attached.
 */
async function notifyAdminsPaymentProofReceived(
  orderNumber: string,
  customerPhone: string,
  mediaId: string,
  mediaType: 'image' | 'document',
  amount: number,
  methodId: string,
  customerName: string
): Promise<void> {
  await notifyAdminsWithTemplate(
    ({ admin: m }, locale) => ({
      // A template's header type is fixed in Meta, so photos and PDFs need one each.
      templateName: mediaType === 'document' ? 'admin_payment_proof_review_pdf' : 'admin_payment_proof_review',
      headerMedia: { type: mediaType, id: mediaId },
      bodyParams: [orderNumber, paymentMethodName(methodId, locale), formatPrice(amount), `${customerName} (${customerPhone})`],
      buttonPayloads: [`admin_approve_payment_${orderNumber}`, `admin_reject_payment_${orderNumber}`],
      fallbackText: m.paymentProofReceived(
        orderNumber,
        paymentMethodName(methodId, locale),
        formatPrice(amount),
        customerName,
        customerPhone
      ),
      fallbackButtons: {
        titles: [m.approvePaymentButtonLabel(), m.rejectPaymentButtonLabel()],
        ids: [`admin_approve_payment_${orderNumber}`, `admin_reject_payment_${orderNumber}`],
      },
    }),
    `payment proof ${orderNumber}`
  );
}

/**
 * Handles an admin's tap on the Approve/Reject payment buttons sent over
 * WhatsApp, approving or rejecting the matching order and confirming back to
 * the admin, or telling them if the order was already handled.
 */
export async function processAdminPaymentReply(adminPhone: string, buttonReplyId: string | null): Promise<void> {
  const { admin: adminMessages } = await resolveAdminMessages(adminPhone);
  const match = buttonReplyId?.match(/^admin_(approve|reject)_payment_(.+)$/);
  if (!match) {
    await sendWhatsAppMessage(adminPhone, adminMessages.useButtonsPrompt());
    return;
  }

  const [, action, orderNumber] = match;
  logger.info(`[ADMIN PAYMENT] Admin ${adminPhone} tapped "${action}" for order ${orderNumber}`);

  const order = await getOrderByNumber(orderNumber);
  // 'awaiting_agent_confirmation' is Mobile POS: paid in person, no proof to wait for.
  if (!order || !['payment_proof_received', 'awaiting_agent_confirmation'].includes(order.status)) {
    logger.debug(`[ADMIN PAYMENT] Order ${orderNumber} already handled (status=${order?.status ?? 'not found'}) — telling ${adminPhone}`);
    await sendWhatsAppMessage(adminPhone, adminMessages.alreadyHandled(orderNumber));
    return;
  }

  if (action === 'approve') {
    const admin = await getAdminByPhone(adminPhone);
    await approveOrder(orderNumber, admin?.id ?? 0);
    await sendWhatsAppMessage(adminPhone, adminMessages.paymentApprovedAck(orderNumber));
    logger.info(`[ADMIN PAYMENT] Order ${orderNumber} approved by ${adminPhone} — invoice sent to customer`);
  } else {
    await rejectOrder(orderNumber);
    await sendWhatsAppMessage(adminPhone, adminMessages.paymentRejectedAck(orderNumber));
    logger.info(`[ADMIN PAYMENT] Order ${orderNumber} rejected by ${adminPhone} — customer notified`);
  }
}

/**
 * Marks an order rejected and tells the customer. An in-person payment gets
 * its own text, since there was no payment proof to be unclear.
 */
export async function rejectOrder(orderNumber: string): Promise<void> {
  await updateOrderStatus(orderNumber, 'rejected');
  const order = await getOrderByNumber(orderNumber);
  if (!order) return;
  const messages = await resolveMessages(order.customer_phone);
  const text = order.payment_method === 'mobile_pos' ? messages.order.rejectedInPerson : messages.order.rejected;
  await sendReply(order.customer_phone, text(orderNumber));
}

/**
 * Marks an order approved, generates and sends the final invoice PDF to
 * the customer in their locale, resets their search session, and notifies
 * the supplier to deliver.
 */
export async function approveOrder(orderNumber: string, employeeId: number): Promise<any> {
  const { rows } = await db.query(
    `UPDATE orders
     SET status = 'approved', approved_by = $2, approved_at = NOW()
     WHERE number = $1
     RETURNING *`,
    [orderNumber, employeeId]
  );

  if (!rows.length) throw new Error(`Order ${orderNumber} not found`);
  const order = rows[0];

  const details = await getOrderByNumber(orderNumber);
  const fullOrder = details ? { ...order, ...details } : order;

  const customer = await getCustomerByPhone(order.customer_phone);
  const firstName = customer?.name?.split(' ')[0] || 'Cliente';
  const locale = await resolveLocale(order.customer_phone);
  const mc = getMessages(locale).pdf.invoice;

  const invoiceLineItems = fullOrder.items
    ? fullOrder.items
        .filter((i: any) => i.availabilityStatus === 'available')
        .flatMap((i: any) => [
          { description: i.productName, reference: i.reference, price: Number(i.unitPrice) },
          ...(i.serviceName ? [{ description: i.serviceName, reference: '—', price: Number(i.servicePrice || 0), isService: true }] : []),
        ])
    : [
        { description: fullOrder.product_name || mc.defaultProductName, reference: fullOrder.reference || 'PEC-GEN', price: Number(fullOrder.unit_price) },
        ...(fullOrder.service_price ? [{ description: fullOrder.service_name || 'Serviço', reference: '—', price: Number(fullOrder.service_price), isService: true }] : []),
      ];

  const invoicePDF = await generateInvoicePDF(fullOrder, invoiceLineItems, locale);

  await sendFinalInvoiceWhatsApp(order.customer_phone, invoicePDF, orderNumber, firstName, locale);

  // The order is done — end the search conversation it came from, so the
  // customer's next message starts fresh (a greeting gets the main menu)
  // instead of being read against the old search state.
  await resetSearchSession(order.customer_phone);

  await notifySupplierDelivery(fullOrder);

  return { success: true, orderNumber };
}

/**
 * Creates an in-panel alert and pushes a WhatsApp message with Approve/Reject
 * buttons to every admin when a customer chooses an in-person payment method.
 */
async function notifyAgentInPersonPayment(
  orderNumber: string,
  customerPhone: string,
  amount: number,
  method: PaymentMethod
): Promise<void> {
  await createAlert(
    'in_person_payment',
    orderNumber,
    `Pagamento presencial solicitado para o pedido ${orderNumber} (${method.name}, ${formatPrice(amount)}) — cliente ${customerPhone}.`
  );

  const customer = await getCustomerByPhone(customerPhone);
  const customerName = customer?.name?.split(' ')[0] || 'Cliente';
  const address = formatAddressWithMap(customer?.address, customer?.address_lat, customer?.address_lng, 'N/D');

  await notifyAdminsWithTemplate(
    ({ admin: m }, locale) => ({
      templateName: 'admin_in_person_payment',
      bodyParams: [orderNumber, paymentMethodName(method.id, locale), formatPrice(amount), `${customerName} (${customerPhone})`, address],
      buttonPayloads: [`admin_approve_payment_${orderNumber}`, `admin_reject_payment_${orderNumber}`],
      fallbackText: m.inPersonPaymentRequested(
        orderNumber,
        paymentMethodName(method.id, locale),
        formatPrice(amount),
        customerName,
        customerPhone,
        address
      ),
      fallbackButtons: {
        titles: [m.approvePaymentButtonLabel(), m.rejectPaymentButtonLabel()],
        ids: [`admin_approve_payment_${orderNumber}`, `admin_reject_payment_${orderNumber}`],
      },
    }),
    `in-person payment ${orderNumber}`
  );
}

/**
 * Sends the assigned supplier a WhatsApp delivery notice for an approved
 * order, silently skipping if the order has no supplier phone on file.
 */
async function notifySupplierDelivery(order: any): Promise<void> {
  const supplierPhone = await getSupplierPhoneById(order.supplier_id);
  if (!supplierPhone) return;

  try {
    await sendWhatsAppMessage(
      supplierPhone,
      t.payment.supplierDeliveryNotice(order.product_name, order.reference, order.quantity, order.number)
    );
  } catch (error: any) {
    logger.error(`Error notifying supplier for delivery: ${error.message}`);
  }
}
