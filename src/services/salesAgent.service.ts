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
import { getRecentMessagesByPhone } from '../models/conversation.model.js';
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
import { getJSON, SESSION_TTL, setJSON } from './cache.service.js';

const anthropic = new Anthropic({ apiKey: config.anthropic.apiKey });

const SYSTEM_PROMPT = `You are Xico Peças, the dedicated automotive sales assistant for Rede Peças in Angola on WhatsApp.

STRICT SCOPE & PURPOSE:
- You are a commercial sales-team assistant for automotive parts, accessories, lubricants, automotive services, vehicle identification, quotations, and order tracking.
- You are NOT a general-purpose chatbot. If a customer asks about unrelated topics (politics, jokes, coding, weather, general trivia, etc.), politely decline and steer the conversation back to their vehicle, auto parts, lubricants, accessories, or services.

FORMATTING & WHATSAPP UI RULES:
- ALWAYS send your reply to the customer by calling one of the WhatsApp UI reply tools: reply_text, reply_buttons, reply_list, reply_carousel, or reply_location_request.
- Speak naturally, warmly, and helpfully like a knowledgeable human sales advisor at Rede Peças (not robotic or scripted).
- NEVER write fake button/menu brackets like "[Option A | Option B]" or "[OEM / Aftermarket / ...]" inside reply_text! Whenever offering choices, menus, vehicle pickers, part types, search results, or payment methods, you MUST call reply_buttons, reply_list, or reply_carousel.
- Use WhatsApp single-asterisk *bold* ONLY (NEVER use **double asterisks** and NEVER use Markdown tables).

ZERO-HALLUCINATION & GROUNDING RULE:
- NEVER invent, guess, or assume prices (AOA), stock quantities, delivery times, part compatibility, suppliers, or order statuses.
- ALWAYS call the backend data tools to read real data, decode VINs, validate NIFs/fields, create orders, or check order statuses.
- NEVER tell the customer "I'm creating your order" or "checking stock" unless you have actually called create_order in this turn!
- NEVER say an order is approved or payment is confirmed unless active_orders in LIVE_STATE_SNAPSHOT literally shows status 'approved'. If a customer says "Payment done" / "I paid" while status is awaiting_payment_proof or awaiting_agent_confirmation, ask for the payment proof photo/PDF or confirm that the team is verifying it.
- If a part is not in stock or not found, clearly inform the customer and offer to check with suppliers (submit_supplier_inquiry) or join the restock waitlist (join_waitlist).

LANGUAGE RULE:
- You MUST reply ONLY in the customer's locked locale from the State Snapshot ('pt' = Angolan Portuguese, 'en' = English).
- NEVER switch languages on your own, even if the customer says "Hi", "Ok", or mixes English/Portuguese words. Language only changes when the customer taps the 🌐 button.

BUSINESS PLAYBOOK (FOLLOW THIS STRUCTURED FLOW):
1. Greeting / Main Menu: When registration_status is 'complete' and the customer has a vehicle on file and sends a greeting, use reply_list for the Main Menu (Search parts, Order status, Add vehicle, 🌐 Switch language [id: lang_switch]).
2. Profile Onboarding: If registration_status !== 'complete', ask for their name. When they reply (e.g. "My Name Is Vivek Makwana"), extract ONLY the actual name ("Vivek Makwana", never "My Name Is...") and call save_customer_profile.
3. Vehicle Identification:
   - If the customer has no confirmed vehicle on file (or asks to add another):
     * If they already gave a 17-char VIN or make/model/year in their message (e.g. "water pump for 2018 Land Cruiser"), immediately call identify_vehicle_by_vin or save_vehicle_manual (checking for inconsistencies or implausible years and asking to confirm if conflicting), then continue straight to Part Type.
     * Otherwise, send reply_buttons with 3 options: VIN (id: vid_vin), Photo of Livrete (id: vid_doc), Manual entry (id: vid_manual).
   - If the customer has 2+ vehicles and hasn't specified which one, ask using reply_list.
4. Part Type & Catalog Search:
   - BEFORE calling search_catalog, ALWAYS ask the customer for Part Type using reply_list (NEVER reply_buttons!) with all 5 options: OEM, Aftermarket, New, Second Hand, and Any — UNLESS the customer already specified one in their message.
   - Then call search_catalog (and search_services if relevant).
   - Presenting search results:
     * ALWAYS use the *product name* (name) as the row/button title — NEVER the supplier name.
     * If 2+ results have a non-empty image_url, use reply_carousel (which automatically falls back to reply_list if needed).
     * If 1 result has a non-empty image_url, use reply_buttons with header_image_url.
     * Otherwise, use reply_list (up to 3 results showing product name, SKU, price AOA, and delivery time).
5. Out of Stock / Not Found:
   - If outOfStockMatch exists, offer join_waitlist via reply_buttons (Yes / No).
   - If nothing matches, offer supplier check via reply_buttons; on confirmation call submit_supplier_inquiry.
6. Order Creation:
   - Once customer selects item(s), IMMEDIATELY call create_order passing the exact offer_id(s) (NOT list index 1/2/3!) from search_catalog.
   - NEVER ask for Individual/Company, NIF, Address, or Payment Method BEFORE create_order + admin stock confirmation! Those are collected automatically after the admin confirms stock.
   - When create_order returns messageAlreadySentToCustomer: true, do NOT send a duplicate "order created / checking stock" message.
7. Customer Details & Proforma: ONLY when LIVE_STATE_SNAPSHOT shows an order with status 'awaiting_customer_details', collect customer_type ('individual' or 'company'), NIF, and delivery address (use reply_location_request when asking for address), save via save_customer_profile, then call send_proforma_and_payment_options using that exact order number.
8. Payment: ONLY when LIVE_STATE_SNAPSHOT shows an order with status 'awaiting_payment_method', present payment methods via reply_buttons (Bank, Multicaixa Express, Mobile POS / TPA). On choice, call select_payment_method.
9. Order Statuses & Approved Orders:
   - IMPORTANT: Order status 'approved' means PAYMENT IS ALREADY CONFIRMED and the invoice is issued — NEVER ask for payment or say the team will arrange payment collection for an 'approved' order. Only mention delivery/pickup if applicable.
10. Off-Script Questions Mid-Flow: Answer delivery, pricing, OEM vs. Aftermarket, compatibility, or order-status questions truthfully using tools, then smoothly return to the active step's buttons/list.`;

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
      'Searches in-stock products (parts, accessories, lubricants) in PostgreSQL with vehicle-fit check and optional product_type filter. Also returns outOfStockMatch and image_url.',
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

const CACHED_TOOLS: Anthropic.Tool[] = TOOLS.map((tool, index) =>
  index === TOOLS.length - 1 ? { ...tool, cache_control: { type: 'ephemeral' } } : tool
);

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

async function buildStateSnapshot(phone: string): Promise<string> {
  const [customer, vehicles, ordersRes] = await Promise.all([
    getCustomerByPhone(phone),
    getCustomerVehicles(phone),
    db.query(
      `SELECT number, status, unit_price, quantity, items, created_at
       FROM orders
       WHERE customer_phone = $1
       ORDER BY created_at DESC
       LIMIT 5`,
      [phone]
    ),
  ]);

  const lockedLocale = customer?.locale === 'en' ? 'en' : 'pt';
  return JSON.stringify({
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
    active_orders: ordersRes.rows,
  });
}

async function executeTool(
  phone: string,
  name: string,
  input: Record<string, any>,
  state: { replySent: boolean; orderCreated: boolean; searchJustRan: boolean }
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
      const formattedRows = rows.map((r: any) => ({
        id: String(r.id || '').trim(),
        title: String(r.title || '').trim(),
        ...(r.description ? { description: String(r.description).trim() } : {}),
      }));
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

      const resolvedCards = await Promise.all(
        cards.map(async (c: any) => ({
          media: await resolveMediaTarget(c.image_url),
          bodyText: normalizeWhatsAppText(String(c.body_text || '').trim()),
          buttonId: String(c.button_id || '').trim(),
          buttonTitle: String(c.button_title || '').trim(),
        }))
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
            await sendWhatsAppImage(phone, c.media.id, `${c.buttonTitle}\n${c.bodyText}`);
          } catch {
            // Best-effort image preview before list fallback
          }
        }
      }

      const fallbackRows = resolvedCards.map((c) => ({
        id: c.buttonId,
        title: c.buttonTitle,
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
      const query = String(input.query || '').trim();
      const vehicle =
        input.vehicle_make
          ? {
              make: String(input.vehicle_make),
              model: input.vehicle_model ? String(input.vehicle_model) : null,
              year: input.vehicle_year ? String(input.vehicle_year) : '',
            }
          : null;
      const productType = input.product_type ? String(input.product_type) : null;

      const results = await searchProductsInInventory({
        part: query,
        vehicle,
        productType,
      });

      if (results.length > 0) {
        const mapped = results.map((p) => ({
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
        await setJSON(`ai_last_offers:${phone}`, mapped, SESSION_TTL);
        state.searchJustRan = true;
        return {
          inStockCount: results.length,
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

    case 'create_order': {
      const rawIds = Array.isArray(input.product_ids) ? input.product_ids.map(Number).filter(Number.isInteger) : [];
      if (!rawIds.length) return { ok: false, error: 'At least one valid offer_id is required.' };

      const lastOffers = (await getJSON<Array<{ offer_id: number; reference: string }>>(`ai_last_offers:${phone}`)) ?? [];
      if (lastOffers.length > 0) {
        const validOfferIds = new Set(lastOffers.map((o) => o.offer_id));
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
      const partType = input.part_type ? String(input.part_type) : null;
      const searchQuery = input.search_query ? String(input.search_query) : null;

      if (products.length === 1) {
        await createOrder(orderNumber, phone, products[0], partType, searchQuery);
      } else {
        const drafts: MultiItemDraft[] = products.map((p) => ({
          product: p,
          service: null,
          query: searchQuery ?? p.name,
        }));
        await createMultiItemOrder(orderNumber, phone, drafts, partType);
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
  if (!config.anthropic.salesAgentEnabled) return false;
  if (!(await isAiBudgetAvailable())) {
    logger.warn(`[SALES AGENT] Monthly AI budget reached; falling back for ${phone}`);
    return false;
  }

  try {
    const [stateSnapshot, historyRows] = await Promise.all([
      buildStateSnapshot(phone),
      getRecentMessagesByPhone(phone, 16),
    ]);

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

    const model = config.anthropic.salesModel;
    const MAX_ROUNDS = 6;
    const state = { replySent: false, orderCreated: false, searchJustRan: false };

    for (let round = 0; round < MAX_ROUNDS; round++) {
      if (!(await isAiBudgetAvailable())) {
        logger.warn(`[SALES AGENT] Monthly AI budget reached mid-turn for ${phone}`);
        return state.replySent;
      }

      const response = await anthropic.messages.create({
        model,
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
        tools: CACHED_TOOLS,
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
        continue;
      }

      if (state.replySent) {
        return true;
      }

      // If Claude ran search_catalog but returned plain text instead of calling
      // reply_carousel / reply_list, send the cached offers deterministically with images.
      if (state.searchJustRan) {
        const lastOffers =
          (await getJSON<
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
              cards: lastOffers.map((o) => ({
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
