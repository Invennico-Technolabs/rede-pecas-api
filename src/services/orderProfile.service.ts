import { getCustomerByPhone } from '../models/customer.model.js';
import { updateOrderStatus } from '../models/order.model.js';
import { sendReplyButtons } from './reply.service.js';
import { resolveMessages } from './customer.service.js';

/** A location the customer shared on WhatsApp, as parsed from the webhook. */
export interface SharedLocation {
  latitude: number;
  longitude: number;
  name?: string | null;
  address?: string | null;
}

/**
 * Opens the individual/company + NIF + address step for an order whose stock
 * the supplier has just confirmed: moves the order to awaiting_customer_details
 * and sends the first question. Everything after that belongs to the sales
 * agent (save_customer_profile, then send_proforma_and_payment_options); the
 * button ids below reach it as `[tap_id: …]`.
 */
export async function startOrderProfileCapture(phone: string, orderNumber: string): Promise<void> {
  await updateOrderStatus(orderNumber, 'awaiting_customer_details');

  const messages = await resolveMessages(phone);
  const customer = await getCustomerByPhone(phone);
  const firstName = customer?.name?.split(' ')[0] || messages.common.customerFallbackName;

  const hasSavedProfile =
    !!customer?.customer_type &&
    !!customer?.address &&
    (customer.customer_type === 'individual' || !!customer.nif);

  if (hasSavedProfile && customer) {
    await sendReplyButtons(
      phone,
      messages.orderProfile.savedProfileSummary(firstName, customer.address!, customer.customer_type as 'individual' | 'company', customer.nif),
      [messages.orderProfile.savedProfileUseButton(), messages.orderProfile.savedProfileEditButton()],
      ['order_profile_use_saved', 'order_profile_edit']
    );
    return;
  }

  await sendReplyButtons(
    phone,
    messages.orderProfile.askCustomerTypeBody(firstName),
    messages.orderProfile.askCustomerTypeButtons,
    ['customer_type_individual', 'customer_type_company']
  );
}
