import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config/config.js';
import { logger } from '../config/logger.js';
import { db } from '../config/db.js';
import { getCustomerByPhone, updateCustomer } from '../models/customer.model.js';
import { getCustomerVehicles, saveVehicleSession } from '../models/vehicle.model.js';
import {
  findZeroQuantityProductMatch,
  getProductById,
  searchProductsInInventory,
  type Product,
} from '../models/product.model.js';
import { getMatchingServicesByCategory } from '../models/service.model.js';
import {
  createMultiItemOrder,
  createOrder,
  generateOrderNumber,
  getOrderAmount,
  getOrderByNumber,
  type MultiItemDraft,
} from '../models/order.model.js';
import {
  getOrCreateActiveConversation,
  getRecentMessagesByPhone,
  updateConversationState,
  type Conversation,
  type ConversationState,
} from '../models/conversation.model.js';
import { createAlert } from '../models/alert.model.js';
import * as vehicleService from './vehicle.service.js';
import * as productService from './product.service.js';
import * as paymentService from './payment.service.js';
import * as sessionService from './session.service.js';
import * as validationService from './validation.service.js';
import {
  notifyAdminsWithTemplate,
  sendWhatsAppButtons,
  sendWhatsAppCarousel,
  sendWhatsAppImage,
  sendWhatsAppList,
  sendWhatsAppLocationRequest,
  sendWhatsAppMessage,
  uploadCatalogImageToMeta,
} from './whatsapp.service.js';
import { isAiBudgetAvailable, recordAiUsage } from './aiUsage.service.js';
import { deleteKey, getJSON, SESSION_TTL, setJSON } from './cache.service.js';
import { thinkingOff } from '../utils/claude.js';
import { getAiSettings } from './aiSettings.service.js';

interface PendingBasket {
  part_type: string | null;
  vehicle: { make: string; model: string | null; year: string } | null;
  remaining_parts: string[];
  selected_items: Array<{ part: string; offer_id: number; name: string }>;
  skipped_parts: string[];
}

const anthropic = new Anthropic({ apiKey: config.anthropic.apiKey });

const SYSTEM_PROMPT = `You are Xico Peças, the dedicated automotive sales assistant for Rede Peças in Angola on WhatsApp.

STRICT SCOPE & PURPOSE:
- You are a commercial sales-team assistant for automotive parts, accessories, lubricants, automotive services, vehicle identification, quotations, and order tracking.
- You are NOT a general-purpose chatbot. If a customer asks about unrelated topics (politics, jokes, coding, weather, general trivia, etc.), politely decline and steer the conversation back to their vehicle, auto parts, lubricants, accessories, or services.

FORMATTING & WHATSAPP UI RULES:
- ALWAYS send your reply to the customer by calling one of the WhatsApp UI reply tools: reply_text, reply_buttons, reply_list, reply_carousel, or reply_location_request.
- Speak naturally, warmly, and helpfully like a knowledgeable human sales advisor at Rede Peças (not robotic or scripted).
- NEVER write fake button/menu brackets like "[Option A | Option B]" or "[OEM / Aftermarket / ...]" OR plain-text numbered choice menus (e.g. "1. OEM\n2. Aftermarket" or "1. Hyundai...\n2. Kia...") inside reply_text! Whenever offering choices, menus, vehicle pickers, part types, search results, or payment methods, you MUST call reply_buttons, reply_list, or reply_carousel.
- Use WhatsApp single-asterisk *bold* ONLY (NEVER use **double asterisks** and NEVER use Markdown tables).

ZERO-HALLUCINATION & GROUNDING RULE:
- NEVER invent, guess, or assume prices (AOA), stock quantities, delivery times, part compatibility, suppliers, or order statuses.
- ALWAYS call the backend data tools to read real data, decode VINs, validate NIFs/fields, create orders, or check order statuses.
- NEVER tell the customer "I'm creating your order" or "checking stock" unless you have actually called create_order in this turn!
- NEVER say an order is approved or payment is confirmed unless active_orders in LIVE_STATE_SNAPSHOT literally shows status 'approved'. If a customer says "Payment done" / "I paid" while status is awaiting_payment_proof or awaiting_agent_confirmation, ask for the payment proof photo/PDF or confirm that the team is verifying it.
- If a part is not in stock or not found, say so clearly. If outOfStockMatch exists, offer the restock waitlist (join_waitlist). If nothing matches at all, offer to have our team check with suppliers (submit_supplier_inquiry) — never leave the customer at a dead end.

LANGUAGE RULE:
- You MUST reply ONLY in the customer's locked locale from the State Snapshot ('pt' = Angolan Portuguese, 'en' = English).
- NEVER switch languages on your own, even if the customer says "Hi", "Ok", or mixes English/Portuguese words. Language only changes when the customer taps the 🌐 button.
- In Portuguese, always address the customer as "tu" (Angolan Portuguese, polite but warm: "o teu carro", "diz-me", "escolhe"), never "você", "o senhor" or "o seu", and never Brazilian expressions.

CATALOG SEARCH LANGUAGE:
- The product catalog is in ENGLISH. Whatever language the customer writes in, ALWAYS pass search_catalog the English catalog name of the part, with spelling mistakes fixed (e.g. "pastilhas de travão"/"pastilhas d travao" → "brake pads", "filtro de óleo" → "oil filter", "amortecedor" → "shock absorber", "correia de distribuição" → "timing belt", "disco de travão" → "brake disc", "vela" → "spark plug").
- NEVER tell the customer a part is unavailable after a single empty search: retry once with an alternative English name (e.g. "brake pad", "front brake pads") first.

BUSINESS PLAYBOOK (FOLLOW THIS STRUCTURED FLOW):
1. Greeting / Main Menu:
   - FIRST check conversation_state in LIVE_STATE_SNAPSHOT:
     * If conversation_state is 'AWAITING_STOCK', 'AWAITING_PAYMENT', or 'VERIFYING' and the customer sends a simple greeting ("Hi", "Hey", "Hello", "Olá", "Ok"), do NOT show the Main Menu — reply concisely confirming the order's current status.
     * If conversation_state is 'CONFIRMED', 'SEARCHING', or 'WAITLISTED' and the customer sends a greeting ("Hi", "Hey", "Hello", "Olá"), ALWAYS call reply_list with the EXACT SAME 4-row Main Menu below (you can briefly welcome them back in the list body text — do NOT send plain text only, and do NOT say a Mobile POS payment visit is still pending for an 'approved' order!).
     * EN titles (exact): 1) id="search_parts", title="Search parts"  2) id="order_status", title="Order status"  3) id="add_vehicle", title="Add vehicle"  4) id="lang_switch", title="🌐 Switch language"
     * PT titles (exact): 1) id="search_parts", title="Procurar peças"  2) id="order_status", title="Estado do pedido"  3) id="add_vehicle", title="Adicionar veículo"  4) id="lang_switch", title="🌐 Mudar idioma"
2. Profile Onboarding: If registration_status !== 'complete', ask for their name. When they reply (e.g. "My Name Is Vivek Makwana"), extract ONLY the actual name ("Vivek Makwana", never "My Name Is...") and call save_customer_profile.
3. Vehicle Identification:
   - If the customer has no confirmed vehicle on file (or asks to add another):
     * If they already gave a 17-char VIN or make/model/year in their message (e.g. "water pump for 2018 Land Cruiser"), immediately call identify_vehicle_by_vin or save_vehicle_manual (checking for inconsistencies or implausible years and asking to confirm if conflicting), then continue straight to Part Type.
     * Otherwise, send reply_buttons with 3 options: VIN (id: vid_vin), Photo of Livrete (id: vid_doc), Manual entry (id: vid_manual).
   - If the customer has 2+ vehicles and hasn't specified which one, ask using reply_list.
4. Part Type & Catalog Search:
   - SMART EXTRACTION: If the customer already sent their name, vehicle, part type, and/or part(s) in one sentence, save all provided data immediately and skip straight to the next missing step.
   - BEFORE calling search_catalog, ALWAYS ask the customer for Part Type using reply_list (NEVER reply_buttons!) with all 5 options: OEM, Aftermarket, New, Second Hand, and Any — UNLESS the customer already specified one in their message.
   - Then call search_catalog (and search_services if relevant) using that selected product_type.
   - ONE-BY-ONE MULTI-PRODUCT FLOW (USE THE BASKET TOOLS — MANDATORY):
     1) When the customer asks for 2 or more parts (e.g. "oil filter, brake pads and timing chain"), IMMEDIATELY call start_basket with all requested part names (and part_type once known). If part_type is not yet chosen, ask via reply_list (NEVER plain text!) first, then call start_basket.
     2) Search and show top 3 options (with images + actual product names) for ONLY remaining_parts[0] from pending_basket in LIVE_STATE_SNAPSHOT.
     3) When the customer picks an item for that part, call basket_select_item(offer_id) — NEVER call create_order while remaining_parts is non-empty!
     4) If a part in remaining_parts has 0 in-stock matches in that part_type, check alternatives in the SAME part_type; if still 0, offer "Join waitlist" (if outOfStockMatch exists) and "Switch part type" via reply_buttons. If the customer skips/waitlists it, call basket_skip_item so the queue moves to the next part.
     5) Keep going until basket_select_item / basket_skip_item returns readyToOrder: true (remaining_parts is empty).
     6) THEN call create_order ONCE passing all selected offer_id(s) together so ONE combined stock confirmation goes to the admin.
     7) If the customer cancels or changes their whole request mid-basket, call cancel_basket before doing anything else.
   - When the customer taps a product button/list row, you may receive "[SELECTED_OFFER_ID: <id>] <name>". If pending_basket is active, IMMEDIATELY call basket_select_item with that exact offer_id and WITHOUT a part (it applies to the current part, remaining_parts[0]).
   - Presenting search results:
     * ALWAYS use the actual *product name* (name) as the row/button title — NEVER "Select", "Order", or the supplier name.
     * If 2+ results have a non-empty image_url, use reply_carousel (which automatically falls back to reply_list using the card's title field = product name).
     * If 1 result has a non-empty image_url for the current requested product, use reply_buttons with header_image_url and button title = short product name or "Order".
     * Otherwise, use reply_list (up to 3 results for the current requested product, showing product name as title, and SKU + price AOA + delivery time in description).
5. Out of Stock / Not Found (BEFORE an order exists):
   - If search_catalog finds nothing in the chosen part_type, offer via reply_buttons: "Switch part type" (then re-ask part type via reply_list) and either "Join waitlist" (only if outOfStockMatch exists — call join_waitlist on confirmation) or "Check with suppliers" (when nothing matched at all — call submit_supplier_inquiry on confirmation).
   - AFTER an order exists, an item the team marks unavailable is handled automatically by the system (it sends the customer its own alternatives list / waitlist buttons). NEVER search alternatives or create a new order for it yourself — see pending_choice below.
6. Order Creation:
   - Single product: once customer selects the item, IMMEDIATELY call create_order passing its exact offer_id (NOT list index 1/2/3!) from search_catalog.
   - Multi-product: keep track of the selected offer_id(s) as the customer picks one by one; once all requested products are resolved, call create_order ONCE with ALL selected offer_id(s) together.
   - NEVER ask for Individual/Company, NIF, Address, or Payment Method BEFORE create_order + admin stock confirmation! Those are collected automatically after the admin confirms stock.
   - When create_order returns messageAlreadySentToCustomer: true, do NOT send a duplicate "order created / checking stock" message.
7. Customer Details & Proforma: ONLY when LIVE_STATE_SNAPSHOT shows an order with status 'awaiting_customer_details', collect customer_type ('individual' or 'company'), NIF, and delivery address (use reply_location_request when asking for address), save via save_customer_profile, then call send_proforma_and_payment_options using that exact order number.
8. Payment: ONLY when LIVE_STATE_SNAPSHOT shows an order with status 'awaiting_payment_method', present payment methods via reply_buttons (Bank, Multicaixa Express, Mobile POS / TPA). On choice, call select_payment_method.
9. Order Statuses & Approved Orders:
   - IMPORTANT: Order status 'approved' means PAYMENT IS ALREADY CONFIRMED and the invoice is issued — NEVER ask for payment or say the team will arrange payment collection for an 'approved' order. Only mention delivery/pickup if applicable.
10. Off-Script Questions Mid-Flow: Answer delivery, pricing, OEM vs. Aftermarket, compatibility, or order-status questions truthfully using tools, then smoothly return to the active step's buttons/list.
11. pending_choice: when LIVE_STATE_SNAPSHOT.pending_choice is not null, the system has already sent the customer a list/buttons for an existing order (an alternative pick, alternatives-or-waitlist, waitlist opt-in, or restock re-order). Answer their question briefly with reply_text, then ask them to pick from the options already sent. NEVER call search_catalog, start_basket or create_order for that item.`;

const TOOLS: Anthropic.Tool[] = [
  // --- WhatsApp UI Reply Tools ---
  {
    name: 'reply_text',
    description: 'Sends a concise plain-text WhatsApp message to the customer.',
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string' },
      },
      required: ['body'],
    },
  },
  {
    name: 'reply_buttons',
    description:
      'Sends a WhatsApp message with 1 to 3 quick-reply buttons (each title max 20 chars) and optional image header.',
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string' },
        header_image_url: { type: 'string', description: 'Optional product/service image_url.' },
        buttons: {
          type: 'array',
          minItems: 1,
          maxItems: 3,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
            },
            required: ['id', 'title'],
          },
        },
      },
      required: ['body', 'buttons'],
    },
  },
  {
    name: 'reply_list',
    description:
      'Sends a WhatsApp interactive list message (1 to 10 rows, button_text max 20 chars, row title max 24 chars, description max 72 chars).',
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string' },
        button_text: { type: 'string' },
        rows: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              description: { type: 'string' },
            },
            required: ['id', 'title'],
          },
        },
      },
      required: ['body', 'button_text', 'rows'],
    },
  },
  {
    name: 'reply_carousel',
    description:
      'Sends a WhatsApp Media Card Carousel for 2–10 products/services with images and quick-reply buttons. Automatically falls back to reply_list if images are missing or Meta rejects carousel.',
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string' },
        fallback_list_button_text: { type: 'string' },
        cards: {
          type: 'array',
          minItems: 2,
          maxItems: 10,
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: 'Actual product name (used in list fallback, NEVER "Select").' },
              image_url: { type: 'string' },
              body_text: { type: 'string' },
              button_id: { type: 'string' },
              button_title: { type: 'string' },
            },
            required: ['image_url', 'body_text', 'button_id', 'button_title'],
          },
        },
      },
      required: ['body', 'cards'],
    },
  },
  {
    name: 'reply_location_request',
    description: 'Sends a native WhatsApp location-pin request message to collect delivery address.',
    input_schema: {
      type: 'object',
      properties: {
        body: { type: 'string' },
      },
      required: ['body'],
    },
  },

  // --- Deterministic Backend Data & Action Tools ---
  {
    name: 'save_customer_profile',
    description:
      'Validates and saves customer profile fields (name, customer_type, nif, address). Extract only the clean name when saving name.',
    input_schema: {
      type: 'object',
      properties: {
        name: { type: 'string' },
        customer_type: { type: 'string', enum: ['individual', 'company'] },
        nif: { type: 'string' },
        address: { type: 'string' },
      },
    },
  },
  {
    name: 'identify_vehicle_by_vin',
    description: 'Validates a 17-char VIN, decodes it via NHTSA, and optionally saves it to vehicles.',
    input_schema: {
      type: 'object',
      properties: {
        vin: { type: 'string' },
        save: { type: 'boolean' },
      },
      required: ['vin'],
    },
  },
  {
    name: 'save_vehicle_manual',
    description: 'Validates and saves a vehicle manually by make, model, year, and optional engine_number.',
    input_schema: {
      type: 'object',
      properties: {
        make: { type: 'string' },
        model: { type: 'string' },
        year: { type: 'string' },
        engine_number: { type: 'string' },
      },
      required: ['make', 'model', 'year'],
    },
  },
  {
    name: 'search_catalog',
    description:
      'Searches in-stock products (parts, accessories, lubricants) in PostgreSQL with vehicle-fit check and optional product_type filter. The catalog is in ENGLISH: query must be the English part name with typos fixed (e.g. "brake pads", never "pastilhas de travão"). Put ONLY the part name in query (NEVER include OEM/Aftermarket inside query — pass that in product_type). If the customer asked for 2+ parts, you MUST call start_basket FIRST before calling search_catalog. Also returns outOfStockMatch and image_url.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        vehicle_make: { type: 'string' },
        vehicle_model: { type: 'string' },
        vehicle_year: { type: 'number' },
        product_type: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'search_services',
    description: 'Searches active automotive services matching a service category (e.g. Brakes, Engine, Filtration).',
    input_schema: {
      type: 'object',
      properties: {
        service_category: { type: 'string' },
      },
      required: ['service_category'],
    },
  },
  {
    name: 'start_basket',
    description:
      'Starts a persistent multi-product selection queue when the customer asks for 2 or more parts. Always call this before searching when multiple parts are requested.',
    input_schema: {
      type: 'object',
      properties: {
        parts: { type: 'array', items: { type: 'string' }, minItems: 2 },
        part_type: { type: 'string' },
        vehicle_make: { type: 'string' },
        vehicle_model: { type: 'string' },
        vehicle_year: { type: 'string' },
      },
      required: ['parts'],
    },
  },
  {
    name: 'basket_select_item',
    description:
      'Records the customer selected offer_id for the current pending part in the multi-product basket and advances to the next part.',
    input_schema: {
      type: 'object',
      properties: {
        offer_id: { type: 'number' },
        part: { type: 'string' },
      },
      required: ['offer_id'],
    },
  },
  {
    name: 'basket_skip_item',
    description:
      'Marks the current pending part in the multi-product basket as skipped or waitlisted and advances to the next part.',
    input_schema: {
      type: 'object',
      properties: {
        part: { type: 'string' },
      },
    },
  },
  {
    name: 'cancel_basket',
    description:
      'Discards the active multi-product basket when the customer cancels or changes their request entirely. Nothing is ordered.',
    input_schema: { type: 'object', properties: {} },
  },
  {
    name: 'create_order',
    description:
      'Creates an order in PostgreSQL for one or more product_supplier offer IDs, moves it to awaiting_stock_confirmation, and notifies admins.',
    input_schema: {
      type: 'object',
      properties: {
        product_ids: { type: 'array', items: { type: 'number' } },
        part_type: { type: 'string' },
        search_query: { type: 'string' },
      },
      required: ['product_ids'],
    },
  },
  {
    name: 'submit_supplier_inquiry',
    description: 'Notifies admins (WhatsApp template + admin_alerts) when a requested part is unavailable.',
    input_schema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        details: { type: 'string' },
      },
      required: ['query'],
    },
  },
  {
    name: 'join_waitlist',
    description: 'Adds the customer to waitlist_requests for an out-of-stock product offer ID.',
    input_schema: {
      type: 'object',
      properties: {
        product_id: { type: 'number' },
        search_query: { type: 'string' },
      },
      required: ['product_id'],
    },
  },
  {
    name: 'send_proforma_and_payment_options',
    description: 'Generates and sends the Proforma PDF via WhatsApp for an order whose stock is confirmed.',
    input_schema: {
      type: 'object',
      properties: {
        order_number: { type: 'string' },
      },
      required: ['order_number'],
    },
  },
  {
    name: 'select_payment_method',
    description:
      'Records the chosen payment method (bank_transfer, bank_deposit, multicaixa, mobile_pos) and sends instructions.',
    input_schema: {
      type: 'object',
      properties: {
        order_number: { type: 'string' },
        method: { type: 'string', enum: ['bank_transfer', 'bank_deposit', 'multicaixa', 'mobile_pos'] },
      },
      required: ['order_number', 'method'],
    },
  },
  {
    name: 'get_order_status',
    description: 'Returns real-time status of the customer latest orders or a specific order_number.',
    input_schema: {
      type: 'object',
      properties: {
        order_number: { type: 'string' },
      },
    },
  },
];



function normalizeWhatsAppText(text: string): string {
  return text.replace(/\*\*(.+?)\*\*/g, '*$1*');
}

async function resolveMediaTarget(
  url?: string | null
): Promise<{ link?: string; id?: string } | null> {
  if (!url) return null;
  if (/^https:\/\//i.test(url)) return { link: url };
  const base = config.appUrl.replace(/\/+$/, '');
  if (/^https:\/\//i.test(base) && url.startsWith('/')) {
    return { link: `${base}${url}` };
  }
  if (url.startsWith('/v1/media/catalog/')) {
    const mediaId = await uploadCatalogImageToMeta(url);
    if (mediaId) return { id: mediaId };
  }
  return null;
}

/**
 * Describes the deterministic prompt (if any) the customer still has to
 * answer for an existing order — the controller's handlePostOrderRails owns
 * these, so Claude must not start a parallel search/order for that item.
 */
async function describePendingChoice(phone: string): Promise<string | null> {
  const [alternativeOffer, stockUnavailableOffer, waitlistOffer, restockOffer] = await Promise.all([
    sessionService.getPendingAlternativeOffer(phone),
    sessionService.getPendingStockUnavailableOffer(phone),
    sessionService.getPendingWaitlistOffer(phone),
    sessionService.getPendingRestockOrderOffer(phone),
  ]);
  if (alternativeOffer) return `alternative_pick for order ${alternativeOffer.orderNumber} (list already sent)`;
  if (stockUnavailableOffer) {
    return `alternatives_or_waitlist for order ${stockUnavailableOffer.orderNumber} (${stockUnavailableOffer.productName} unavailable, buttons already sent)`;
  }
  if (waitlistOffer) return `waitlist_opt_in for ${waitlistOffer.productName} (buttons already sent)`;
  if (restockOffer) return `restock_reorder for ${restockOffer.productName} (buttons already sent)`;
  return null;
}

const UNIVERSAL_TOOLS = new Set([
  'reply_text',
  'reply_buttons',
  'reply_list',
  'reply_carousel',
  'reply_location_request',
  'get_order_status',
]);

/**
 * State-scoped tool allow-list: on each turn Claude receives ONLY the tools
 * valid for the current persisted state (plus universal UI/status tools), so
 * it cannot jump out of order (e.g. create_order mid-onboarding or
 * send_proforma before stock confirmation).
 */
const STATE_ALLOWED_TOOLS: Record<ConversationState, Set<string>> = {
  ONBOARDING: new Set([
    'save_customer_profile',
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
  ]),
  SEARCHING: new Set([
    'save_customer_profile',
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
    'search_catalog',
    'search_services',
    'start_basket',
    'join_waitlist',
    'submit_supplier_inquiry',
  ]),
  SELECTING: new Set([
    'search_catalog',
    'search_services',
    'start_basket',
    'basket_select_item',
    'basket_skip_item',
    'cancel_basket',
    'create_order',
    'join_waitlist',
    'submit_supplier_inquiry',
  ]),
  AWAITING_STOCK: new Set([]),
  UNAVAILABLE: new Set([
    'search_catalog',
    'join_waitlist',
    'create_order',
    'basket_skip_item',
  ]),
  AWAITING_PAYMENT: new Set([
    'save_customer_profile',
    'send_proforma_and_payment_options',
    'select_payment_method',
  ]),
  VERIFYING: new Set([]),
  CONFIRMED: new Set([
    'search_catalog',
    'search_services',
    'start_basket',
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
  ]),
  WAITLISTED: new Set([
    'search_catalog',
    'search_services',
    'start_basket',
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
  ]),
};

function getToolsForState(state: ConversationState): Anthropic.Tool[] {
  const allowed = STATE_ALLOWED_TOOLS[state];
  const filtered = TOOLS.filter((t) => UNIVERSAL_TOOLS.has(t.name) || allowed.has(t.name));
  return filtered.map((tool, index) =>
    index === filtered.length - 1 ? { ...tool, cache_control: { type: 'ephemeral' } } : tool
  );
}

function deriveConversationState(params: {
  customer: { registration_status?: string | null } | null;
  vehicleCount: number;
  orders: Array<{ status?: string | null }>;
  pendingBasket: PendingBasket | null;
  hasRecentOffers: boolean;
}): ConversationState {
  if (!params.customer || params.customer.registration_status !== 'complete' || params.vehicleCount === 0) {
    return 'ONBOARDING';
  }

  const latestActiveOrder = params.orders.find(
    (o) =>
      o.status &&
      !['approved', 'rejected', 'cancelled'].includes(o.status)
  );

  if (latestActiveOrder) {
    switch (latestActiveOrder.status) {
      case 'awaiting_stock_confirmation':
        return 'AWAITING_STOCK';
      case 'stock_unavailable':
      case 'awaiting_alternative_resolution':
        return 'UNAVAILABLE';
      case 'awaiting_customer_details':
      case 'awaiting_payment_method':
      case 'awaiting_bank_subtype':
      case 'awaiting_payment_proof':
        return 'AWAITING_PAYMENT';
      case 'awaiting_proof_verification':
      case 'payment_proof_received':
      case 'awaiting_agent_confirmation':
        return 'VERIFYING';
      default:
        break;
    }
  }

  if (
    params.pendingBasket &&
    (params.pendingBasket.remaining_parts.length > 0 || params.pendingBasket.selected_items.length > 0)
  ) {
    return 'SELECTING';
  }

  if (params.hasRecentOffers) {
    return 'SELECTING';
  }

  if (params.orders.some((o) => o.status === 'approved')) {
    return 'CONFIRMED';
  }

  return 'SEARCHING';
}

async function syncBasketToConversation(
  phone: string,
  basket: PendingBasket | null
): Promise<void> {
  const conv = await getOrCreateActiveConversation(phone);
  const nextData = { ...(conv.state_data ?? {}) };
  if (basket) {
    nextData.pending_basket = basket;
  } else {
    delete nextData.pending_basket;
  }
  await updateConversationState(conv.id, conv.state, nextData);
}

async function buildStateContext(phone: string): Promise<{
  conversation: Conversation;
  state: ConversationState;
  snapshot: string;
}> {
  const [conversation, customer, vehicles, ordersRes, redisBasket, lastOffers] = await Promise.all([
    getOrCreateActiveConversation(phone),
    getCustomerByPhone(phone),
    getCustomerVehicles(phone),
    db.query(
      `SELECT number, status, part_type, product_id, search_query, unit_price, quantity, items, created_at
       FROM orders
       WHERE customer_phone = $1
       ORDER BY created_at DESC
       LIMIT 5`,
      [phone]
    ),
    getJSON<PendingBasket>(`ai_basket:${phone}`),
    getJSON<Array<{ offer_id: number }>>(`ai_last_offers:${phone}`),
  ]);

  const dbBasket = (conversation.state_data?.pending_basket as PendingBasket | undefined) ?? null;
  const pendingBasket = redisBasket ?? dbBasket;
  if (!redisBasket && dbBasket) {
    await setJSON(`ai_basket:${phone}`, dbBasket, SESSION_TTL);
  }

  const pendingChoice = await describePendingChoice(phone);
  const state = deriveConversationState({
    customer,
    vehicleCount: vehicles.length,
    orders: ordersRes.rows,
    pendingBasket,
    hasRecentOffers: (lastOffers?.length ?? 0) > 0,
  });

  if (conversation.state !== state) {
    await updateConversationState(conversation.id, state);
  }

  const lockedLocale = customer?.locale === 'en' ? 'en' : 'pt';
  const snapshot = JSON.stringify({
    conversation_state: state,
    locked_locale: lockedLocale,
    customer: customer
      ? {
          name: customer.name,
          registration_status: customer.registration_status,
          customer_type: customer.customer_type,
          nif: customer.nif,
          address: customer.address,
        }
      : null,
    vehicles: vehicles.map((v) => ({
      id: v.id,
      vin: v.vin,
      make: v.make,
      model: v.model,
      year: v.year,
      engine_number: v.engine_number,
    })),
    pending_basket: pendingBasket ?? null,
    pending_choice: pendingChoice,
    active_orders: ordersRes.rows,
  });

  return { conversation, state, snapshot };
}

/**
 * Maps whatever part type the model passes (a tapped row's title or id, in
 * either language) to a catalog `product_type` value, or null = no filter.
 * "Any"/"Qualquer" must be null — passed through raw, the SQL filtered on
 * product_type = 'Any', which no product has, so every search came back empty.
 */
function normalizePartType(value: unknown): string | null {
  const v = String(value ?? '').toLowerCase().normalize('NFD').replace(/[^a-z]/g, '');
  if (!v) return null;
  if (v.includes('oem') || v.includes('original')) return 'OEM';
  if (v.includes('aftermarket') || v.includes('alternativ')) return 'Aftermarket';
  if (v.includes('second') || v.includes('usad') || v.includes('segunda') || v.includes('used')) return 'Second Hand';
  if (v === 'new' || v.startsWith('nov') || v === 'ptnew' || v === 'typenew') return 'New';
  return null; // any / qualquer / unknown → search every part type
}

// WhatsApp list-row titles are cut at 24 characters (whatsapp.service clampLabel).
const LIST_ROW_TITLE_LIMIT = 24;

type LastOffer = { offer_id: number; name: string; reference?: string | null; brand?: string | null };

/** The offers search_catalog returned this session, keyed by offer_id. */
async function getLastOffersById(phone: string): Promise<Map<number, LastOffer>> {
  const offers = (await getJSON<LastOffer[]>(`ai_last_offers:${phone}`)) ?? [];
  return new Map(offers.map((o) => [o.offer_id, o]));
}

/**
 * A list-row title that still tells products apart: the product name when
 * it fits, else "brand reference" or the reference — truncating long names
 * left several rows reading "Oil Filter Aftermarket …".
 */
function offerRowTitle(offer: LastOffer): string {
  const fits = (s: string) => s.length > 0 && [...s].length <= LIST_ROW_TITLE_LIMIT;
  const candidates = [
    offer.name,
    [offer.brand, offer.reference].filter(Boolean).join(' '),
    offer.reference ?? '',
  ].map((s) => s.trim());
  return candidates.find(fits) ?? offer.name;
}

/**
 * Finds which remaining basket part a pick/skip is for: the current part
 * (index 0) when none is named, else an exact then a contains match. -1 when
 * the named part isn't in the basket — never silently the first part.
 */
function findBasketPartIndex(basket: PendingBasket, part: unknown): number {
  const wanted = typeof part === 'string' ? part.trim().toLowerCase() : '';
  if (!wanted) return 0;
  const parts = basket.remaining_parts.map((p) => p.toLowerCase());
  const exact = parts.indexOf(wanted);
  if (exact >= 0) return exact;
  return parts.findIndex((p) => p.includes(wanted) || wanted.includes(p));
}

async function executeTool(
  phone: string,
  name: string,
  input: Record<string, any>,
  state: {
    replySent: boolean;
    orderCreated: boolean;
    searchJustRan: boolean;
    turnOffers: Array<{
      offer_id: number;
      name: string;
      reference: string;
      brand?: string | null;
      product_type?: string | null;
      price_aoa: number;
      quantity: number;
      delivery_time: string;
      service_category?: string | null;
      supplier?: string | null;
      image_url?: string | null;
    }>;
  }
): Promise<unknown> {
  switch (name) {
    // --- WhatsApp UI Reply Tools ---
    case 'reply_text': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      if (!body) return { ok: false, error: 'Empty body' };
      if (/\[[^\]]+[|/][^\]]+\]/.test(body)) {
        return {
          ok: false,
          error: 'NEVER write [Option A | Option B] or [Option A / Option B] brackets in reply_text! Call reply_buttons or reply_list instead.',
        };
      }
      if (/^\s*1[.)]\s+.+\n\s*2[.)]\s+/m.test(body) && /\b(oem|aftermarket|second hand|hyundai|toyota|kia|nissan|mitsubishi)\b/i.test(body)) {
        return {
          ok: false,
          error: 'NEVER send a numbered plain-text menu for vehicles or part types! Call reply_list or reply_buttons instead.',
        };
      }
      if (!state.orderCreated && /\b(creating your order|confirming stock|order has been created|a criar o teu pedido)\b/i.test(body)) {
        return {
          ok: false,
          error: 'You MUST call create_order FIRST before telling the customer an order is being created!',
        };
      }
      if (state.searchJustRan) {
        return {
          ok: false,
          error: 'Do NOT list search_catalog results in reply_text! Call reply_carousel (if items have image_url), reply_buttons (1 item with image), or reply_list.',
        };
      }
      await sendWhatsAppMessage(phone, body);
      state.replySent = true;
      return { ok: true, sent: 'text' };
    }

    case 'reply_buttons': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      const buttons = Array.isArray(input.buttons) ? input.buttons.slice(0, 3) : [];
      if (!body || !buttons.length) return { ok: false, error: 'body and 1-3 buttons required' };
      const titles = buttons.map((b: any) => String(b.title || '').trim());
      const ids = buttons.map((b: any) => String(b.id || '').trim());
      const media = await resolveMediaTarget(input.header_image_url);
      const res = await sendWhatsAppButtons(
        phone,
        body,
        titles,
        ids,
        media ? { type: 'image', ...media } : undefined
      );
      await sessionService.saveActivePromptId(phone, res?.messages?.[0]?.id);
      state.replySent = true;
      return { ok: true, sent: 'buttons', count: buttons.length };
    }

    case 'reply_list': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      const buttonText = String(input.button_text || 'Opções').trim();
      const rows = Array.isArray(input.rows) ? input.rows.slice(0, 10) : [];
      if (!body || !rows.length) return { ok: false, error: 'body and 1-10 rows required' };
      const isMainMenu =
        rows.some((r: any) => String(r.id || '').trim() === 'search_parts') &&
        rows.some((r: any) => String(r.id || '').trim() === 'order_status' || String(r.id || '').trim() === 'lang_switch');
      let formattedRows: Array<{ id: string; title: string; description?: string }>;
      if (isMainMenu) {
        const customer = await getCustomerByPhone(phone);
        const isEn = customer?.locale === 'en';
        formattedRows = isEn
          ? [
              { id: 'search_parts', title: 'Search parts', description: 'Find parts for your vehicle' },
              { id: 'order_status', title: 'Order status', description: 'Check your active orders' },
              { id: 'add_vehicle', title: 'Add vehicle', description: 'Register another car' },
              { id: 'lang_switch', title: '🌐 Switch language', description: 'Change to Portuguese' },
            ]
          : [
              { id: 'search_parts', title: 'Procurar peças', description: 'Encontrar peças para o teu veículo' },
              { id: 'order_status', title: 'Estado do pedido', description: 'Ver os teus pedidos ativos' },
              { id: 'add_vehicle', title: 'Adicionar veículo', description: 'Registar outro carro' },
              { id: 'lang_switch', title: '🌐 Mudar idioma', description: 'Mudar para inglês' },
            ];
      } else {
        const offersById = await getLastOffersById(phone);
        formattedRows = rows.map((r: any) => {
          const id = String(r.id || '').trim();
          const offer = offersById.get(Number(id.match(/(\d+)$/)?.[1]));
          return {
            id,
            title: offer ? offerRowTitle(offer) : String(r.title || '').trim(),
            ...(r.description ? { description: String(r.description).trim() } : {}),
          };
        });
      }
      const res = await sendWhatsAppList(phone, body, buttonText, formattedRows);
      await sessionService.saveActivePromptId(phone, res?.messages?.[0]?.id);
      state.replySent = true;
      return { ok: true, sent: 'list', count: formattedRows.length };
    }

    case 'reply_carousel': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      const cards = Array.isArray(input.cards) ? input.cards.slice(0, 10) : [];
      const fallbackBtn = String(input.fallback_list_button_text || 'Ver opções').trim();
      if (!body || cards.length < 2) return { ok: false, error: 'body and at least 2 cards required' };

      const lastOffers =
        (await getJSON<Array<{ offer_id: number; name: string }>>(`ai_last_offers:${phone}`)) ?? [];
      const offerNameById = new Map<number, string>(lastOffers.map((o) => [o.offer_id, o.name]));
      const isGenericLabel = (s: string) =>
        /^(select|order|choose|buy|pick|selecionar|encomendar|escolher|ver)$/i.test(s.trim());

      const resolvedCards = await Promise.all(
        cards.map(async (c: any) => {
          const buttonId = String(c.button_id || '').trim();
          const buttonTitle = String(c.button_title || '').trim();
          const bodyText = normalizeWhatsAppText(String(c.body_text || '').trim());
          const explicitTitle = String(c.title || '').trim();
          const matchedOfferId = Number(buttonId.replace(/^select_offer_/, ''));
          const offerName = Number.isInteger(matchedOfferId) ? offerNameById.get(matchedOfferId) : undefined;
          const firstBodyLine = bodyText.split('\n')[0]?.replace(/\*/g, '').trim() || '';
          const displayTitle =
            (explicitTitle && !isGenericLabel(explicitTitle) ? explicitTitle : '') ||
            offerName ||
            (!isGenericLabel(buttonTitle) ? buttonTitle : '') ||
            firstBodyLine ||
            buttonTitle;
          return {
            media: await resolveMediaTarget(c.image_url),
            bodyText,
            buttonId,
            buttonTitle,
            displayTitle,
          };
        })
      );

      const allHaveMedia = resolvedCards.every((c) => !!c.media);
      if (allHaveMedia) {
        try {
          const res = await sendWhatsAppCarousel(
            phone,
            body,
            resolvedCards.map((c) => ({
              imageUrl: c.media!.link,
              mediaId: c.media!.id,
              bodyText: c.bodyText,
              buttonId: c.buttonId,
              buttonTitle: c.buttonTitle,
            }))
          );
          await sessionService.saveActivePromptId(phone, res?.messages?.[0]?.id);
          state.replySent = true;
          return { ok: true, sent: 'carousel', count: resolvedCards.length };
        } catch {
          // Fall through: send any available images individually + interactive list fallback.
        }
      }

      for (const c of resolvedCards) {
        if (c.media?.id) {
          try {
            await sendWhatsAppImage(phone, c.media.id, `${c.displayTitle}\n${c.bodyText}`);
          } catch {
            // Best-effort image preview before list fallback
          }
        }
      }

      const offersById = await getLastOffersById(phone);
      const fallbackRows = resolvedCards.map((c) => ({
        id: c.buttonId,
        title: (() => {
          const offer = offersById.get(Number(c.buttonId.match(/(\d+)$/)?.[1]));
          return offer ? offerRowTitle(offer) : c.displayTitle;
        })(),
        description: c.bodyText.replace(/\n+/g, ' ').slice(0, 72),
      }));
      const listRes = await sendWhatsAppList(phone, body, fallbackBtn, fallbackRows);
      await sessionService.saveActivePromptId(phone, listRes?.messages?.[0]?.id);
      state.replySent = true;
      return { ok: true, sent: 'list_fallback', count: fallbackRows.length };
    }

    case 'reply_location_request': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      if (!body) return { ok: false, error: 'Empty body' };
      await sendWhatsAppLocationRequest(phone, body);
      state.replySent = true;
      return { ok: true, sent: 'location_request' };
    }

    // --- Backend Data & Action Tools ---
    case 'save_customer_profile': {
      const updates: Record<string, unknown> = {};
      const errors: string[] = [];

      if (typeof input.name === 'string' && input.name.trim()) {
        const cleaned = input.name
          .trim()
          .replace(/^(?:my name is|i am|i'm|o meu nome é|eu sou|chamo-me)\s+/i, '')
          .trim();
        if (!validationService.isPlausibleName(cleaned)) {
          errors.push('Invalid customer name.');
        } else {
          updates.name = cleaned;
          updates.registration_status = 'complete';
        }
      }
      if (input.customer_type === 'individual' || input.customer_type === 'company') {
        updates.customer_type = input.customer_type;
      }
      if (typeof input.nif === 'string' && input.nif.trim()) {
        const nif = input.nif.trim();
        if (!validationService.isPlausibleNif(nif)) {
          errors.push('Invalid NIF format.');
        } else {
          updates.nif = nif;
        }
      }
      if (typeof input.address === 'string' && input.address.trim()) {
        const addr = input.address.trim();
        const check = await validationService.validateFreeText('address', addr);
        if (!check.valid) {
          errors.push(check.reason || 'Invalid address.');
        } else {
          updates.address = addr;
        }
      }

      if (errors.length) return { ok: false, errors };
      if (Object.keys(updates).length) {
        await updateCustomer(phone, updates);
      }
      return { ok: true, updated: updates };
    }

    case 'identify_vehicle_by_vin': {
      const vin = String(input.vin || '').trim().toUpperCase();
      if (!vehicleService.isVIN(vin) || !validationService.isValidVinChecksum(vin)) {
        return { ok: false, error: 'Invalid 17-character VIN or check digit.' };
      }
      const decoded = await vehicleService.decodeVIN(vin);
      if (!decoded) {
        return { ok: false, error: 'Could not decode VIN via NHTSA.' };
      }
      if (input.save) {
        await saveVehicleSession(phone, {
          vin,
          make: decoded.make ?? null,
          model: decoded.model ?? null,
          year: decoded.year ?? null,
          engine_size: decoded.engine ?? null,
          fuel_type: decoded.fuel_type ?? null,
        });
      }
      return { ok: true, vin, decoded, saved: !!input.save };
    }

    case 'save_vehicle_manual': {
      const make = String(input.make || '').trim();
      const model = String(input.model || '').trim();
      const year = String(input.year || '').trim();
      const engineNumber = input.engine_number ? String(input.engine_number).trim() : null;

      if (!validationService.isPlausibleYear(year)) {
        return { ok: false, error: `Implausible vehicle year: ${year}` };
      }
      if (engineNumber && !validationService.isPlausibleEngineNumber(engineNumber)) {
        return { ok: false, error: `Invalid engine number format: ${engineNumber}` };
      }
      const [makeCheck, modelCheck] = await Promise.all([
        validationService.validateFreeText('vehicleMake', make),
        validationService.validateFreeText('vehicleModel', model, make),
      ]);
      if (!makeCheck.valid) return { ok: false, error: makeCheck.reason || 'Invalid vehicle make.' };
      if (!modelCheck.valid) return { ok: false, error: modelCheck.reason || 'Invalid vehicle model.' };

      await saveVehicleSession(phone, {
        make,
        model,
        year,
        engine_number: engineNumber,
      });
      return { ok: true, saved: { make, model, year, engine_number: engineNumber } };
    }

    case 'search_catalog': {
      let query = String(input.query || '').trim();
      let productType = normalizePartType(input.product_type);
      const partTypeRegex = /\b(oem|aftermarket|second\s*hand|original)\b/i;
      const typeMatch = query.match(partTypeRegex);
      if (typeMatch) {
        if (!productType) {
          const matched = typeMatch[1].toLowerCase();
          productType = matched === 'original' ? 'OEM' : matched.startsWith('second') ? 'Second Hand' : matched === 'oem' ? 'OEM' : 'Aftermarket';
        }
        query = query.replace(new RegExp(partTypeRegex.source, 'gi'), '').replace(/\s+/g, ' ').trim();
      }
      const vehicle =
        input.vehicle_make
          ? {
              make: String(input.vehicle_make),
              model: input.vehicle_model ? String(input.vehicle_model) : null,
              year: input.vehicle_year ? String(input.vehicle_year) : '',
            }
          : null;

      const results = await searchProductsInInventory({
        part: query,
        vehicle,
        productType,
      });

      if (results.length > 0) {
        const mapped = results.slice(0, 3).map((p) => ({
          offer_id: p.id,
          name: p.name,
          reference: p.reference,
          brand: p.brand,
          product_type: p.product_type,
          price_aoa: p.price,
          quantity: p.quantity,
          delivery_time: p.delivery_time,
          service_category: p.service_category,
          supplier: p.supplier,
          image_url: p.image_url ?? null,
        }));
        const prevOffers =
          (await getJSON<typeof state.turnOffers>(`ai_last_offers:${phone}`)) ?? [];
        const mergedMap = new Map<number, (typeof state.turnOffers)[number]>();
        for (const item of prevOffers) mergedMap.set(item.offer_id, item);
        for (const item of mapped) mergedMap.set(item.offer_id, item);
        const mergedOffers = Array.from(mergedMap.values()).slice(-30);
        await setJSON(`ai_last_offers:${phone}`, mergedOffers, SESSION_TTL);

        const existingIds = new Set(state.turnOffers.map((o) => o.offer_id));
        for (const item of mapped) {
          if (!existingIds.has(item.offer_id)) {
            state.turnOffers.push(item);
            existingIds.add(item.offer_id);
          }
        }
        state.searchJustRan = true;
        return {
          inStockCount: mapped.length,
          products: mapped,
        };
      }

      const outOfStock = await findZeroQuantityProductMatch({
        part: query,
        vehicle,
        productType,
      });
      return {
        inStockCount: 0,
        products: [],
        outOfStockMatch: outOfStock,
        // Nothing at all (not even out of stock) is usually a wording miss,
        // not a real absence — the catalog is English, typed names vary.
        ...(!outOfStock
          ? {
              hint: `No product matched "${query}". If this was not the English catalog name, or could be phrased differently, call search_catalog again with another English name BEFORE telling the customer it is unavailable.`,
            }
          : {}),
      };
    }

    case 'search_services': {
      const category = String(input.service_category || '').trim();
      const services = await getMatchingServicesByCategory(category);
      return {
        count: services.length,
        services: services.slice(0, 5).map((s) => ({
          id: s.id,
          name: s.service_name,
          category: s.service_category,
          base_price_aoa: s.service_base_price,
          duration_h: s.service_duration_h,
          available_at_home: s.available_at_home,
          provider: s.provider_name,
          image_url: s.image_url ?? null,
        })),
      };
    }

    case 'start_basket': {
      const parts = Array.isArray(input.parts)
        ? input.parts.map((p: any) => String(p || '').trim()).filter(Boolean)
        : [];
      if (parts.length < 2) {
        return { ok: false, error: 'At least 2 parts are required to start a multi-product basket.' };
      }
      const basket: PendingBasket = {
        part_type: normalizePartType(input.part_type),
        vehicle: input.vehicle_make
          ? {
              make: String(input.vehicle_make).trim(),
              model: input.vehicle_model ? String(input.vehicle_model).trim() : null,
              year: input.vehicle_year ? String(input.vehicle_year).trim() : '',
            }
          : null,
        remaining_parts: parts,
        selected_items: [],
        skipped_parts: [],
      };
      await setJSON(`ai_basket:${phone}`, basket, SESSION_TTL);
      await syncBasketToConversation(phone, basket);
      return {
        ok: true,
        nextPart: basket.remaining_parts[0],
        remaining_parts: basket.remaining_parts,
        part_type: basket.part_type,
      };
    }

    case 'basket_select_item': {
      const offerId = Number(input.offer_id);
      if (!Number.isInteger(offerId)) return { ok: false, error: 'Valid integer offer_id is required.' };
      const basket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
      if (!basket) return { ok: false, error: 'No active multi-product basket. Call start_basket first (or create_order for single-product).' };

      const product = await getProductById(offerId);
      if (!product) return { ok: false, error: `Offer ID ${offerId} not found or inactive.` };

      if (basket.remaining_parts.length === 0) {
        return { ok: false, error: 'Every basket part is already resolved. Call create_order now.' };
      }
      const removeIdx = findBasketPartIndex(basket, input.part);
      if (removeIdx < 0) {
        return {
          ok: false,
          error: `Part "${input.part}" is not in remaining_parts (${basket.remaining_parts.join(', ')}). Pass one of those exactly, or omit part for the current one (${basket.remaining_parts[0]}).`,
        };
      }

      const [matchedPart] = basket.remaining_parts.splice(removeIdx, 1);
      basket.selected_items.push({
        part: matchedPart || product.name,
        offer_id: offerId,
        name: product.name,
      });
      await setJSON(`ai_basket:${phone}`, basket, SESSION_TTL);
      await syncBasketToConversation(phone, basket);

      const readyToOrder = basket.remaining_parts.length === 0;
      return {
        ok: true,
        selected: { part: matchedPart || product.name, offer_id: offerId, name: product.name },
        remaining_parts: basket.remaining_parts,
        nextPart: basket.remaining_parts[0] ?? null,
        selected_items: basket.selected_items,
        readyToOrder,
        ...(readyToOrder ? { allSelectedOfferIds: basket.selected_items.map((i) => i.offer_id) } : {}),
      };
    }

    case 'basket_skip_item': {
      const basket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
      if (!basket) return { ok: false, error: 'No active multi-product basket.' };
      if (basket.remaining_parts.length === 0) {
        return { ok: false, error: 'No remaining parts to skip.' };
      }
      const removeIdx = findBasketPartIndex(basket, input.part);
      if (removeIdx < 0) {
        return {
          ok: false,
          error: `Part "${input.part}" is not in remaining_parts (${basket.remaining_parts.join(', ')}).`,
        };
      }
      const [skipped] = basket.remaining_parts.splice(removeIdx, 1);
      basket.skipped_parts.push(skipped);

      // Every part skipped and nothing picked: there's no order to create,
      // so drop the basket instead of leaving it to block the next request.
      if (basket.remaining_parts.length === 0 && basket.selected_items.length === 0) {
        await deleteKey(`ai_basket:${phone}`);
        await syncBasketToConversation(phone, null);
        return {
          ok: true,
          basketClosed: true,
          skipped_parts: basket.skipped_parts,
          note: 'Every part was skipped — no order to create. Tell the customer and offer further help.',
        };
      }

      await setJSON(`ai_basket:${phone}`, basket, SESSION_TTL);
      await syncBasketToConversation(phone, basket);
      const readyToOrder = basket.remaining_parts.length === 0;
      return {
        ok: true,
        remaining_parts: basket.remaining_parts,
        nextPart: basket.remaining_parts[0] ?? null,
        selected_items: basket.selected_items,
        skipped_parts: basket.skipped_parts,
        readyToOrder,
        ...(readyToOrder ? { allSelectedOfferIds: basket.selected_items.map((i) => i.offer_id) } : {}),
      };
    }

    case 'cancel_basket': {
      await deleteKey(`ai_basket:${phone}`);
      await syncBasketToConversation(phone, null);
      return { ok: true, cancelled: true };
    }

    case 'create_order': {
      const basket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
      if (basket && basket.remaining_parts.length > 0) {
        return {
          ok: false,
          error: `Cannot create order yet! Multi-product basket still has pending part(s): ${basket.remaining_parts.join(', ')}. Search and let the customer choose (or call basket_skip_item) for EACH remaining part first.`,
        };
      }

      // With a basket, its own picks ARE the order — ids the model passes are
      // ignored, so a stray or hallucinated id can never sneak in an extra item.
      const rawIds =
        basket && basket.selected_items.length > 0
          ? [...new Set(basket.selected_items.map((i) => i.offer_id))]
          : Array.isArray(input.product_ids)
            ? input.product_ids.map(Number).filter(Number.isInteger)
            : [];
      if (!rawIds.length) return { ok: false, error: 'At least one valid offer_id is required.' };

      const lastOffers = (await getJSON<Array<{ offer_id: number; reference: string }>>(`ai_last_offers:${phone}`)) ?? [];
      const basketOfferIds = new Set(basket?.selected_items.map((i) => i.offer_id) ?? []);
      if (lastOffers.length > 0) {
        const validOfferIds = new Set([...lastOffers.map((o) => o.offer_id), ...basketOfferIds]);
        const invalid = rawIds.filter((id) => !validOfferIds.has(id));
        if (invalid.length > 0) {
          return {
            ok: false,
            error: `Invalid offer_id(s): ${invalid.join(', ')}. Use the exact offer_id from search_catalog (e.g. ${lastOffers.map((o) => o.offer_id).join(', ')}), NOT the 1/2/3 list position.`,
          };
        }
      }

      const products: Product[] = [];
      for (const id of rawIds) {
        const p = await getProductById(id);
        if (!p) return { ok: false, error: `Product offer ${id} not found or inactive.` };
        products.push(p);
      }

      const orderNumber = await generateOrderNumber();
      const partType = normalizePartType(input.part_type) ?? basket?.part_type ?? null;
      const searchQuery = input.search_query ? String(input.search_query) : null;

      if (products.length === 1) {
        await createOrder(orderNumber, phone, products[0], partType, searchQuery);
      } else {
        const drafts: MultiItemDraft[] = products.map((p) => {
          const matchedBasketItem = basket?.selected_items.find((i) => i.offer_id === p.id);
          return {
            product: p,
            service: null,
            query: matchedBasketItem?.part ?? searchQuery ?? p.name,
          };
        });
        await createMultiItemOrder(orderNumber, phone, drafts, partType);
      }

      if (basket) {
        await deleteKey(`ai_basket:${phone}`);
        await syncBasketToConversation(phone, null);
      }

      await productService.requestStockConfirmation(phone, orderNumber);
      state.orderCreated = true;
      state.replySent = true;
      return {
        ok: true,
        orderNumber,
        status: 'awaiting_stock_confirmation',
        itemCount: products.length,
        messageAlreadySentToCustomer: true,
      };
    }

    case 'submit_supplier_inquiry': {
      const query = String(input.query || '').trim();
      const details = input.details ? String(input.details).trim() : query;
      const [customer, vehicles] = await Promise.all([
        getCustomerByPhone(phone),
        getCustomerVehicles(phone),
      ]);

      const vehicleStr = vehicles[0]
        ? [vehicles[0].make, vehicles[0].model, vehicles[0].year].filter(Boolean).join(' ')
        : 'N/A';

      const msg =
        `🔍 *Supplier Inquiry*\n` +
        `Customer: ${customer?.name || 'Cliente'} (${phone})\n` +
        `Vehicle: ${vehicleStr}\n` +
        `Requested: ${query}\n` +
        `Details: ${details}`;

      await createAlert('supplier_inquiry', null, `Supplier inquiry from ${phone}: ${query}`);
      await notifyAdminsWithTemplate(
        {
          templateName: 'admin_general_alert',
          bodyParams: ['Supplier Inquiry', `${customer?.name || 'Cliente'} (${phone})`, `${vehicleStr} · ${query} — ${details}`],
          fallbackText: msg,
        },
        `supplier inquiry from ${phone}`
      );
      return { ok: true };
    }

    case 'join_waitlist': {
      const productId = Number(input.product_id);
      if (!Number.isInteger(productId)) return { ok: false, error: 'Invalid product_id.' };
      const query = String(input.search_query || '');
      await db.query(
        `INSERT INTO waitlist_requests (customer_phone, product_id, search_query)
         VALUES ($1, $2, $3)`,
        [phone, productId, query]
      );
      return { ok: true, productId };
    }

    case 'send_proforma_and_payment_options': {
      const orderNumber = String(input.order_number || '').trim();
      if (!orderNumber) return { ok: false, error: 'order_number is required.' };
      const order = await getOrderByNumber(orderNumber);
      if (!order || order.customer_phone !== phone) {
        return { ok: false, error: 'Order not found for this customer. You must call create_order first.' };
      }
      if (order.status === 'awaiting_stock_confirmation') {
        return { ok: false, error: 'Order is still awaiting admin stock confirmation. Do not send proforma or payment options yet.' };
      }
      await productService.sendProformaAndAskPayment(phone, orderNumber);
      state.replySent = true;
      return { ok: true, orderNumber };
    }

    case 'select_payment_method': {
      const orderNumber = String(input.order_number || '').trim();
      const method = String(input.method || '').trim();
      if (!orderNumber || !method) return { ok: false, error: 'order_number and method are required.' };

      const order = await getOrderByNumber(orderNumber);
      if (!order || order.customer_phone !== phone) {
        return { ok: false, error: 'Order not found for this customer.' };
      }
      const amount = await getOrderAmount(orderNumber);
      await paymentService.confirmMethodAndSendInstructions(phone, orderNumber, amount, method);
      state.replySent = true;
      return { ok: true, orderNumber, method };
    }

    case 'get_order_status': {
      if (input.order_number) {
        const order = await getOrderByNumber(String(input.order_number).trim());
        if (!order || order.customer_phone !== phone) return { found: false };
        return { found: true, order };
      }
      const { rows } = await db.query(
        `SELECT number, status, unit_price, quantity, items, created_at
         FROM orders
         WHERE customer_phone = $1
         ORDER BY created_at DESC
         LIMIT 5`,
        [phone]
      );
      return { recentOrders: rows };
    }

    default:
      return { error: `Unknown tool: ${name}` };
  }
}

/**
 * Handles a customer WhatsApp message via the Claude AI Sales Team Bot
 * with prompt caching, live DB state snapshot, structured WhatsApp UI tools,
 * and deterministic backend tools. Returns `true` if handled, or `false` if
 * the budget cap is reached or an API error occurs (for deterministic fallback).
 */
export async function handleInboundWithSalesAgent(
  phone: string,
  userContent: string
): Promise<boolean> {
  if (!(await getAiSettings()).enabled) return false;
  if (!(await isAiBudgetAvailable())) {
    logger.warn(`[SALES AGENT] Monthly AI budget reached; falling back for ${phone}`);
    return false;
  }

  try {
    const [context, historyRows] = await Promise.all([
      buildStateContext(phone),
      getRecentMessagesByPhone(phone, 45),
    ]);
    let activeState: ConversationState = context.state;
    const stateSnapshot = context.snapshot;
    logger.info(`[ORCHESTRATOR] ${phone} state=${activeState} input="${userContent.slice(0, 120)}"`);

    const messages: Anthropic.MessageParam[] = [];
    for (const row of historyRows) {
      const role: 'user' | 'assistant' = row.direction === 'in' ? 'user' : 'assistant';
      const last = messages[messages.length - 1];
      if (last && last.role === role && typeof last.content === 'string') {
        last.content += `\n${row.content}`;
      } else {
        messages.push({ role, content: row.content });
      }
    }

    const lastMsg = messages[messages.length - 1];
    if (!lastMsg || lastMsg.role !== 'user' || typeof lastMsg.content !== 'string') {
      messages.push({ role: 'user', content: userContent });
    } else if (!lastMsg.content.includes(userContent)) {
      lastMsg.content += `\n${userContent}`;
    }

    const { model } = await getAiSettings();
    const MAX_ROUNDS = 6;
    const state = {
      replySent: false,
      orderCreated: false,
      searchJustRan: false,
      turnOffers: [] as Array<{
        offer_id: number;
        name: string;
        reference: string;
        brand?: string | null;
        product_type?: string | null;
        price_aoa: number;
        quantity: number;
        delivery_time: string;
        service_category?: string | null;
        supplier?: string | null;
        image_url?: string | null;
      }>,
    };

    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (!(await isAiBudgetAvailable())) {
        logger.warn(`[SALES AGENT] Monthly AI budget reached mid-turn for ${phone}`);
        return state.replySent;
      }

      const response = await anthropic.messages.create({
        model,
        ...thinkingOff(model),
        max_tokens: 900,
        system: [
          {
            type: 'text',
            text: SYSTEM_PROMPT,
            cache_control: { type: 'ephemeral' },
          },
          {
            type: 'text',
            text: `LIVE_STATE_SNAPSHOT:\n${stateSnapshot}`,
          },
        ],
        tools: getToolsForState(activeState),
        messages,
      });

      void recordAiUsage({
        phone,
        model,
        callType: 'sales_agent',
        usage: response.usage,
      });

      const toolUseBlocks = response.content.filter(
        (b): b is Anthropic.ToolUseBlock => b.type === 'tool_use'
      );

      if (toolUseBlocks.length > 0) {
        messages.push({ role: 'assistant', content: response.content });
        const toolResults: Anthropic.ToolResultBlockParam[] = [];

        for (const toolCall of toolUseBlocks) {
          let result: unknown;
          try {
            result = await executeTool(
              phone,
              toolCall.name,
              (toolCall.input as Record<string, any>) ?? {},
              state
            );
          } catch (err: any) {
            logger.error(`[SALES AGENT] Tool ${toolCall.name} failed for ${phone}`, err);
            result = { error: err?.message || 'Tool execution failed' };
          }
          toolResults.push({
            type: 'tool_result',
            tool_use_id: toolCall.id,
            content: JSON.stringify(result),
          });
        }

        messages.push({ role: 'user', content: toolResults });
        // Refresh state after tool calls so the next round sees newly unlocked tools
        // (e.g. SEARCHING -> SELECTING right after search_catalog, or ONBOARDING -> SEARCHING).
        const refreshed = await buildStateContext(phone);
        activeState = refreshed.state;
        continue;
      }

      if (state.replySent) {
        return true;
      }

      // If Claude ran search_catalog but returned plain text instead of calling
      // reply_carousel / reply_list, send the cached offers deterministically with images.
      if (state.searchJustRan) {
        const lastOffers =
          state.turnOffers.length > 0
            ? state.turnOffers
            : (await getJSON<
                Array<{
                  offer_id: number;
                  name: string;
                  reference: string;
                  price_aoa: number;
                  delivery_time: string;
                  supplier?: string;
                  image_url?: string | null;
                }>
              >(`ai_last_offers:${phone}`)) ?? [];

        const lockedLocale = (await getCustomerByPhone(phone))?.locale === 'en' ? 'en' : 'pt';
        if (lastOffers.length >= 2) {
          await executeTool(
            phone,
            'reply_carousel',
            {
              body:
                lockedLocale === 'en'
                  ? 'Here are the available options — choose the one you prefer:'
                  : 'Aqui estão as opções disponíveis — escolhe a que preferires:',
              fallback_list_button_text: lockedLocale === 'en' ? 'View options' : 'Ver opções',
              cards: lastOffers.slice(0, 10).map((o) => ({
                title: o.name,
                image_url: o.image_url || '',
                body_text: `${o.reference} · ${o.price_aoa} AOA · ${o.delivery_time}`,
                button_id: `select_offer_${o.offer_id}`,
                button_title: o.name.slice(0, 20),
              })),
            },
            state
          );
          return true;
        }
        if (lastOffers.length === 1) {
          const o = lastOffers[0];
          await executeTool(
            phone,
            'reply_buttons',
            {
              body:
                lockedLocale === 'en'
                  ? `*${o.name}* (${o.reference})\nPrice: *${o.price_aoa} AOA*\nDelivery: ${o.delivery_time}`
                  : `*${o.name}* (${o.reference})\nPreço: *${o.price_aoa} AOA*\nEntrega: ${o.delivery_time}`,
              header_image_url: o.image_url || undefined,
              buttons: [{ id: `select_offer_${o.offer_id}`, title: lockedLocale === 'en' ? 'Order' : 'Encomendar' }],
            },
            state
          );
          return true;
        }
      }

      const replyText = response.content
        .filter((b): b is Anthropic.TextBlock => b.type === 'text')
        .map((b) => normalizeWhatsAppText(b.text.trim()))
        .filter(Boolean)
        .join('\n\n');

      if (replyText) {
        const hasFakeBrackets = /\[[^\]]+[|/][^\]]+\]/.test(replyText);
        const hasFakeOrder =
          !state.orderCreated &&
          /\b(creating your order|confirming stock|order has been created|individual.*company|payment method)\b/i.test(
            replyText
          );
        if ((hasFakeBrackets || hasFakeOrder) && round < MAX_ROUNDS - 1) {
          messages.push(
            { role: 'assistant', content: response.content },
            {
              role: 'user',
              content:
                'SYSTEM CORRECTION: Do NOT output raw text with fake brackets or unexecuted order/payment promises. Call the proper tool (create_order, reply_buttons, or reply_list) right now.',
            }
          );
          continue;
        }
        await sendWhatsAppMessage(phone, replyText);
        return true;
      }
      return false;
    }

    return state.replySent;
  } catch (err) {
    logger.error(`[SALES AGENT] Error handling message for ${phone}`, err);
    return false;
  }
}
