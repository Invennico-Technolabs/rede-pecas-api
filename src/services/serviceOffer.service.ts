import { logger } from '../config/logger.js';
import { getOrderRaw, setOrderItemService, updateOrderStatus, OrderItemEntry } from '../models/order.model.js';
import { getProductByIdAnyStatus } from '../models/product.model.js';
import { getMatchingServicesByCategory, Service } from '../models/service.model.js';
import type { VehicleSession } from '../models/vehicle.model.js';
import { resolveMessages } from './customer.service.js';
import { resolveOrderedVehicle } from './vehicle.service.js';
import { sendReply, sendReplyButtons, sendReplyList } from './reply.service.js';
import { startOrderProfileCapture } from './orderProfile.service.js';
import {
  savePendingServiceOffer,
  getPendingServiceOffer,
  clearPendingServiceOffer,
  PendingServiceOffer,
} from './session.service.js';
import { formatPrice } from '../utils/helpers.js';

/**
 * Installation services, offered per part AFTER the supplier has confirmed
 * stock (never by the agent before the order): for each available part with
 * a matching service, one question — buttons for a single service, a list for
 * several — and the answer is attached to that part only. When every part is
 * answered, the delivery/invoice details step starts.
 *
 * Taps carry explicit ids and are routed in code (handleServiceTap); a typed
 * answer reaches applyServiceChoice through the agent's answer_pending_choice.
 */

export const SERVICE_ADD_PREFIX = 'svc_add_';
export const SERVICE_SKIP_ID = 'svc_skip';

const LIST_ROW_TITLE_MAX = 24;
const MAX_SERVICES_PER_PART = 9; // a WhatsApp list holds 10 rows, one is "part only"

const PETROL = /gasolin|petrol|gasoline/i;
const DIESEL = /diesel|gas[oó]leo|crdi|d-?4d|\btdi\b|\bdci\b|\bhdi\b/i;
const FRONT = /\bfront\b|dianteir|frente/i;
const REAR = /\brear\b|traseir/i;
const PADS = /\bpads?\b|pastilh/i;
const SHOES = /\bshoes?\b|\bband\b|maxila|cal[çc]o/i;

/**
 * Narrows the services matched by category to the ones that fit this part
 * and vehicle: the vehicle's fuel (a petrol car never gets the diesel oil
 * service), front/rear from the part name, and brake pads vs. brake shoes.
 * A rule is skipped when its signal is missing (unknown fuel shows both).
 */
export function filterServicesForPart(services: Service[], productName: string, vehicle: VehicleSession | null): Service[] {
  const fuelText = `${vehicle?.fuel_type ?? ''} ${vehicle?.engine_size ?? ''} ${vehicle?.engine_number ?? ''}`;
  const isDiesel = DIESEL.test(fuelText);
  const isPetrol = !isDiesel && PETROL.test(fuelText);

  return services.filter((s) => {
    const name = s.service_name;
    if (isPetrol && DIESEL.test(name)) return false;
    if (isDiesel && PETROL.test(name)) return false;
    if (FRONT.test(productName) && !REAR.test(productName) && REAR.test(name)) return false;
    if (REAR.test(productName) && !FRONT.test(productName) && FRONT.test(name)) return false;
    if (PADS.test(productName) && SHOES.test(name)) return false;
    if (SHOES.test(productName) && PADS.test(name)) return false;
    return true;
  });
}

type QueueEntry = PendingServiceOffer['queue'][number];

/** One queue entry for a part, or null when no service fits it. */
async function buildQueueEntry(
  itemId: number | null,
  offerId: number,
  productName: string,
  phone: string,
  vehicleId: number | null
): Promise<QueueEntry | null> {
  const product = await getProductByIdAnyStatus(offerId);
  if (!product?.service_category) return null;
  const vehicle = await resolveOrderedVehicle(phone, product, vehicleId);
  const matched = await getMatchingServicesByCategory(product.service_category);
  // A single-product order row has no product name of its own.
  const name = productName || product.name;
  const services = filterServicesForPart(matched, name, vehicle).slice(0, MAX_SERVICES_PER_PART);
  if (!services.length) return null;
  return {
    itemId,
    productName: name,
    services: services.map((s) => ({ id: s.id!, name: s.service_name, price: Number(s.service_base_price) })),
  };
}

/**
 * Called once the order's stock is settled (every part has an admin
 * decision): moves the order to awaiting_customer_details and asks the first
 * part's service question — or, with no service to offer, starts the details
 * step straight away.
 */
export async function startServiceOffers(phone: string, orderNumber: string): Promise<void> {
  const order = await getOrderRaw(orderNumber);
  if (!order) return;
  await updateOrderStatus(orderNumber, 'awaiting_customer_details');

  const queue: QueueEntry[] = [];
  if (order.items) {
    const available = (order.items as OrderItemEntry[]).filter((i) => i.availabilityStatus === 'available');
    for (const item of available) {
      const entry = await buildQueueEntry(item.itemId, item.productId, item.productName, phone, item.vehicleId ?? null);
      if (entry) queue.push(entry);
    }
  } else if (order.product_id) {
    const entry = await buildQueueEntry(null, order.product_id, '', phone, order.vehicle_id ?? null);
    if (entry) queue.push(entry);
  }

  if (!queue.length) {
    await startOrderProfileCapture(phone, orderNumber);
    return;
  }
  const pending: PendingServiceOffer = { orderNumber, queue };
  await savePendingServiceOffer(phone, pending);
  logger.info(`[SERVICES] ${phone} order ${orderNumber}: ${queue.length} part(s) with services to offer`);
  await askServiceQuestion(phone, queue[0]);
}

/**
 * A list row title (24 chars max) that still tells similar services apart:
 * "Engine Oil and Filter Change (…) - Diesel Engines" → "Diesel Engines".
 */
function serviceRowTitle(name: string): string {
  const dash = name.lastIndexOf(' - ');
  const title = name.length > LIST_ROW_TITLE_MAX && dash > 0 ? name.slice(dash + 3) : name;
  return title.length > LIST_ROW_TITLE_MAX ? `${title.slice(0, LIST_ROW_TITLE_MAX - 1)}…` : title;
}

/** Sends one part's question: buttons for a single service, a list for several. */
async function askServiceQuestion(phone: string, entry: QueueEntry): Promise<void> {
  const messages = await resolveMessages(phone);
  if (entry.services.length === 1) {
    const [service] = entry.services;
    await sendReplyButtons(
      phone,
      messages.agent.serviceOfferOne(entry.productName, service.name, formatPrice(service.price)),
      [messages.agent.serviceAddButton(formatPrice(service.price)), messages.agent.servicePartOnly()],
      [`${SERVICE_ADD_PREFIX}${service.id}`, SERVICE_SKIP_ID],
      undefined,
      { preserve: [entry.productName, service.name] }
    );
    return;
  }
  const rows = entry.services.map((s) => ({
    id: `${SERVICE_ADD_PREFIX}${s.id}`,
    title: serviceRowTitle(s.name),
    description: `${formatPrice(s.price)} · ${s.name}`.slice(0, 72),
  }));
  rows.push({ id: SERVICE_SKIP_ID, title: messages.agent.servicePartOnly(), description: '' });
  await sendReplyList(phone, messages.agent.serviceOfferMany(entry.productName), messages.agent.serviceListButton(), rows, {
    preserve: [entry.productName],
  });
}

/**
 * Records the answer to the question on screen (a service id, or null for
 * "part only"), then asks the next part's question or, after the last one,
 * starts the details step. Returns false when the service id isn't one of
 * the current question's options.
 */
export async function applyServiceChoice(phone: string, serviceId: number | null): Promise<boolean> {
  const pending = await getPendingServiceOffer(phone);
  if (!pending?.queue.length) return false;
  const [current, ...rest] = pending.queue;

  if (serviceId !== null) {
    const service = current.services.find((s) => s.id === serviceId);
    if (!service) return false;
    await setOrderItemService(pending.orderNumber, current.itemId, { name: service.name, price: service.price });
    logger.info(`[SERVICES] ${phone} order ${pending.orderNumber}: "${service.name}" added to ${current.productName}`);
  }

  if (rest.length) {
    await savePendingServiceOffer(phone, { ...pending, queue: rest });
    await askServiceQuestion(phone, rest[0]);
    return true;
  }
  await clearPendingServiceOffer(phone);
  await startOrderProfileCapture(phone, pending.orderNumber);
  return true;
}

/**
 * Handles a tap on a service question (`svc_add_<serviceId>` / `svc_skip`),
 * routed by the WhatsApp controller before the agent. A tap on a question
 * that is no longer on screen gets the "no longer open" reply. Returns false
 * for any other id.
 */
export async function handleServiceTap(phone: string, replyId: string): Promise<boolean> {
  let serviceId: number | null;
  if (replyId === SERVICE_SKIP_ID) {
    serviceId = null;
  } else if (replyId.startsWith(SERVICE_ADD_PREFIX)) {
    serviceId = Number(replyId.slice(SERVICE_ADD_PREFIX.length));
    if (!Number.isInteger(serviceId) || serviceId <= 0) return false;
  } else {
    return false;
  }
  if (!(await applyServiceChoice(phone, serviceId))) {
    const messages = await resolveMessages(phone);
    await sendReply(phone, messages.agent.choiceExpired());
  }
  return true;
}
