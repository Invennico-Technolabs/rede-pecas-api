import { logger } from '../config/logger.js';
import { getOrderByNumber, getOrderAmount } from '../models/order.model.js';
import { getCustomerByPhone, Customer } from '../models/customer.model.js';
import { createAlert } from '../models/alert.model.js';
import { notifyAdminsWithTemplate } from './whatsapp.service.js';
import { sendReply } from './reply.service.js';
import { resolveMessages } from './customer.service.js';
import { formatPrice, formatAddressWithMap } from '../utils/helpers.js';
import { t, type Messages } from '../i18n/messages.js';

/**
 * Formats a Date as DD/MM/YYYY HH:MM for the admin-facing order-status push.
 */
function formatOrderDate(date: Date): string {
  const d = new Date(date);
  return `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ` +
    `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/**
 * Builds a numbered parts list for the admin push — one line per item for a
 * multi-item "basket" order, or the single product for a legacy order.
 */
function buildPartsSummary(order: any): string {
  if (order.items) {
    return order.items
      .map((i: any, idx: number) => `${idx + 1}. ${i.productName}${i.serviceName ? ` (+ ${i.serviceName})` : ''}`)
      .join('\n');
  }
  return `1. ${order.product_name || 'N/A'}${order.service_name ? ` (+ ${order.service_name})` : ''}`;
}

/**
 * Notifies every admin with the order's full detail (never sent to the
 * customer) and sends the customer a generic acknowledgment — the customer
 * is never told the real status, only that staff will follow up.
 */
async function notifyAdminsAndAckCustomer(order: any, customer: Customer | null): Promise<void> {
  const amount = await getOrderAmount(order.number);
  const customerName = customer?.name || 'Cliente';
  const buildMessage = (m: Messages['admin']) => m.orderStatusRequested(
    order.number,
    formatOrderDate(order.created_at),
    order.status,
    buildPartsSummary(order),
    formatPrice(amount),
    customerName,
    order.customer_phone,
    formatAddressWithMap(customer?.address, customer?.address_lat, customer?.address_lng, 'N/A')
  );

  await createAlert('order_status_request', order.number, buildMessage(t.admin));

  await notifyAdminsWithTemplate(
    ({ admin: m }) => ({
      templateName: 'admin_general_alert',
      bodyParams: [m.alertTitles.orderStatus, order.number, `${customerName} (${order.customer_phone}) — ${order.status}`],
      fallbackText: buildMessage(m),
    }),
    `order status ${order.number}`
  );

  const messages = await resolveMessages(order.customer_phone);
  await sendReply(order.customer_phone, messages.order.statusRequestAck());
}

/**
 * Handles a tap on the "Order status" button attached to the final invoice
 * message (id `order_status_<orderNumber>`).
 */
export async function processOrderStatusButton(phone: string, buttonReplyId: string): Promise<void> {
  const match = buttonReplyId.match(/^order_status_(.+)$/);
  const orderNumber = match ? match[1] : null;
  if (!orderNumber) return;

  const order = await getOrderByNumber(orderNumber);
  if (!order) {
    logger.error(`[ORDER STATUS] Button tap for unknown order ${orderNumber}`);
    return;
  }

  const customer = await getCustomerByPhone(phone);
  await notifyAdminsAndAckCustomer(order, customer);
}
