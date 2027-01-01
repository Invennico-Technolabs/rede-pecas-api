import Anthropic from '@anthropic-ai/sdk';
import { config } from '../config/config.js';
import { logger } from '../config/logger.js';
import { db } from '../config/db.js';
import { getCustomerByPhone, updateCustomer } from '../models/customer.model.js';
import { deleteVehicle, getCustomerVehicles, saveVehicleSession, updateVehicleDetails, type VehicleSession } from '../models/vehicle.model.js';
import { addToWaitlist } from '../models/waitlist.model.js';
import {
  anyFitMatches,
  findZeroQuantityProductMatch,
  getProductById,
  searchProductsInInventory,
  type Product,
  isCatalogVehicle,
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
import { applyServiceChoice } from './serviceOffer.service.js';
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
import { getMessages } from '../i18n/messages.js';

interface PendingBasket {
  part_type: string | null;
  vehicle: { id?: number; make: string; model: string | null; year: string } | null;
  remaining_parts: string[];
  selected_items: Array<{ part: string; offer_id: number; name: string; vehicle_id?: number | null }>;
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
- NEVER apologise for, "correct" or re-explain your earlier messages unless the customer says something was wrong. The history mixes your replies with system messages sent at different moments (e.g. Mobile POS instructions followed seconds later by "payment confirmed" because the team approved quickly) — that is normal, not a mistake. Answer only the customer's latest message using LIVE_STATE_SNAPSHOT.
- If a part is not in stock or not found, say so clearly. If outOfStockMatch exists, offer the restock waitlist (join_waitlist). If nothing matches at all, offer to have our team check with suppliers (submit_supplier_inquiry) — never leave the customer at a dead end.

LANGUAGE RULE:
- You MUST reply ONLY in the customer's locked locale from the State Snapshot ('pt' = Angolan Portuguese, 'en' = English).
- NEVER switch languages on your own, even if the customer says "Hi", "Ok", mixes English/Portuguese words, or writes whole messages in the other language. Language only changes when the customer taps the 🌐 button.
- In Portuguese, always address the customer as "tu" (Angolan Portuguese, polite but warm: "o teu carro", "diz-me", "escolhe"), never "você", "o senhor" or "o seu", and never Brazilian expressions.

CATALOG SEARCH LANGUAGE:
- The product catalog is in ENGLISH. Whatever language the customer writes in, ALWAYS pass search_catalog the English catalog name of the part, with spelling mistakes fixed (e.g. "pastilhas de travão"/"pastilhas d travao" → "brake pads", "filtro de óleo" → "oil filter", "amortecedor" → "shock absorber", "correia de distribuição" → "timing belt", "disco de travão" → "brake disc", "vela" → "spark plug").
- NEVER tell the customer a part is unavailable after a single empty search: retry once with an alternative English name (e.g. "brake pad", "front brake pads") first.
- NEVER say a part is out of stock / not available unless you called search_catalog for that part AND that part type in THIS turn and it returned nothing. A new part type always needs a new search.

NO INTERNALS RULE:
- NEVER tell the customer about tool errors, "the system", the basket, skipped/closed selections, or that something "wasn't saved". If a tool returns an error, fix the call and try again. If it still fails, say briefly that our team will follow up — nothing more.
- NEVER copy internal tags into a message: [SELECTED_OFFER_ID: …], [tap_id: …], [SYSTEM NOTE …], [list: …] are for you only.
- In the conversation history, your earlier messages end with "[list: …]" or "[A / B / C]" only to show that a list or buttons were sent with a tool. To send a list or buttons now you MUST call reply_list / reply_buttons — never type those markers.
- Inside a basket, search and show ONE part at a time: only remaining_parts[0], never several parts in one list.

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
     * A document photo is ONLY read after the customer taps vid_doc (the system then asks for the photo itself). If they say they want to send a photo of their vehicle document, or you want one, NEVER just ask for it in text — send these same reply_buttons with the exact ids.
   - If the customer has 2+ vehicles and hasn't specified which one, ask using reply_list, one row per vehicle with id "select_vehicle_<vehicle id>".
   - selected_vehicle in LIVE_STATE_SNAPSHOT is the car every search uses. When the customer switches to another saved car, search the part again for that car right away; never show or order products found for the previous car.
   - If the customer says a saved vehicle is wrong or has changed ("it's a 2016, not 2015", "wrong model", "I sold the Corolla"), call edit_vehicle on that vehicle_id (update or remove) — never save_vehicle_manual, which would add a second car.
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
   - When the customer taps a product button/list row you receive "[SELECTED_OFFER_ID: <id>] <name>". If a basket is active, the system has ALREADY recorded that pick and adds a [SYSTEM NOTE] with the result: do NOT call basket_select_item for it — follow the note (continue with nextPart, or call create_order when readyToOrder is true). Without a basket, it is a single-product pick: call create_order.
   - If the customer names a part to drop ("skip the air filter", "only these 2"), call basket_skip_item for each part to drop, then create_order once readyToOrder is true.
   - Inside a basket, join_waitlist and submit_supplier_inquiry remove that part from the basket by themselves (their result shows the updated basket).
   - ALWAYS pass vehicle_make, vehicle_model and vehicle_year to search_catalog for the vehicle the part is for (one from LIVE_STATE_SNAPSHOT vehicles, or the one just saved; selected_vehicle unless the customer named another), so only parts that fit it are shown. If the customer has several vehicles and it is unclear which, ask first. If save_vehicle_manual failed, do NOT search: resolve the vehicle first. With no vehicle on file, only universal items (engine oil, grease, tools) may be searched.
   - Presenting search results:
     * Every product button/row id MUST be "select_offer_<offer_id>" (e.g. select_offer_577) — any other id breaks the selection.
     * ALWAYS use the actual *product name* (name) as the row/button title — NEVER "Select", "Order", or the supplier name.
     * Images are attached by the system from our catalogue: pass the image_url exactly as search_catalog returned it, NEVER a placeholder or invented URL.
     * If 2+ results have a non-empty image_url, use reply_carousel (which automatically falls back to reply_list using the card's title field = product name).
     * If 1 result has a non-empty image_url for the current requested product, use reply_buttons with header_image_url and button title = short product name or "Order".
     * Products with photo_count > 1 get a "📷 Mais fotos" button on their card/image header automatically (do NOT add it yourself). On "[tap_id: more_photos_<id>]" the system has already sent the photos (see its [SYSTEM NOTE]): just ask ONCE with reply_buttons whether they want it (id select_offer_<id>). When the customer types a request for (more) photos, take the offer_id from last_shown_products in LIVE_STATE_SNAPSHOT: one product there → call send_product_photos for it right away, then ask the same way; several and they did not say which → ask with reply_list, one row per product, id more_photos_<offer_id>. Never search again or say you have no photos when extra_photos is above 0. Never describe photos you have not sent.
     * Otherwise, use reply_list (up to 3 results for the current requested product, showing product name as title, and SKU + price AOA + delivery time in description).
5. Out of Stock / Not Found (BEFORE an order exists):
   - If search_catalog finds nothing in the chosen part_type, offer via reply_buttons: "Switch part type" (then re-ask part type via reply_list) and either "Join waitlist" (only if outOfStockMatch exists — call join_waitlist on confirmation) or "Check with suppliers" (when nothing matched at all — call submit_supplier_inquiry on confirmation).
   - AFTER an order exists, an item the team marks unavailable is handled by the system (it sends the customer its own alternatives list / waitlist buttons). NEVER search alternatives or create a new order for it yourself — pass the customer's answer on with answer_pending_choice (rule 11).
6. Order Creation:
   - Single product: once customer selects the item, IMMEDIATELY call create_order passing its exact offer_id (NOT list index 1/2/3!) from search_catalog.
   - Multi-product: keep track of the selected offer_id(s) as the customer picks one by one; once all requested products are resolved, call create_order ONCE with ALL selected offer_id(s) together.
   - NEVER ask for Individual/Company, NIF, Address, or Payment Method BEFORE create_order + admin stock confirmation! Those are collected automatically after the admin confirms stock.
   - When create_order returns messageAlreadySentToCustomer: true, do NOT send a duplicate "order created / checking stock" message.
   - An older order that is unpaid or still waiting for stock confirmation does NOT block a new purchase: search, let them choose, and call create_order for the new items as usual (the old order stays open and continues on its own). Never tell the customer you can't place an order because of an older one. Never say an order is created or being created unless create_order succeeded on this turn.
   - An order with status stock_unavailable is CLOSED. It never blocks a new order, even for the same part: if search_catalog now returns that part in stock, it IS available — offer it and call create_order when they pick it. Never tell the customer it is still unavailable because of that old order.
6a. Installation Services: the SYSTEM offers them, one question per part, AFTER the supplier confirms stock (pending_choice service_pick). NEVER offer, list or ask about installation services before or during create_order, and never send add_service buttons yourself. If the customer asks about installation before ordering, say they will be asked for each part once the supplier confirms stock. A customer who wants ONLY a service (no part) can still be helped with search_services.
7. Customer Details & Proforma: ONLY when LIVE_STATE_SNAPSHOT shows an order with status 'awaiting_customer_details' and pending_choice is not service_pick (the per-part service questions come first). The system sends the first details question itself; you own every step after it:
   - The "use saved details" tap and the payment-method button taps are handled by the system (it sends the summary, proforma and payment instructions itself). If the customer says in words to use the saved details, call send_proforma_and_payment_options; if they name a payment method in words, call select_payment_method. Never apologise for or disown messages the system sent: they are part of the normal flow.
   - [tap_id: order_profile_edit] → ask Individual or Company via reply_buttons, then collect the details again.
   - [tap_id: customer_type_individual] / [tap_id: customer_type_company] → save_customer_profile with that customer_type.
   - Company: NIF is required, then the delivery address. Individual: the delivery address, then ask whether they want a NIF on the invoice (optional — "no" is fine).
   - Delivery address, ALWAYS in this order: (1) ask for the location pin with reply_location_request; (2) when "[Shared location: …]" arrives, thank them and ask with reply_text for the written address (street, number, neighbourhood, a landmark if useful), even if the pin shows a place name; (3) save their written answer with save_customer_profile. The system stores the pin's coordinates with it: never write coordinates as the address. If pin_waiting_for_address is true in LIVE_STATE_SNAPSHOT, the pin is already in: never ask for it again.
   - If they type an address before sending a pin, call save_customer_profile with it: the result says whether it was saved or the pin is still needed. Say something is saved ONLY when the result has it in "saved" or "updated"; when it was refused, tell them the reason.
   - Save each answer with save_customer_profile; once type, address and (company) NIF are saved, call send_proforma_and_payment_options with that exact order number.
8. Payment: send_proforma_and_payment_options ALREADY sends the payment-method buttons with the proforma, so never send your own after it. When the customer names a method in words, call select_payment_method, which sends the payment instructions. Only if they ask to see the methods again while an order is 'awaiting_payment_method', send reply_buttons with ids pay_bank_transfer, pay_multicaixa and pay_mobile_pos.
9. Order Statuses & Approved Orders:
   - IMPORTANT: Order status 'approved' means PAYMENT IS ALREADY CONFIRMED and the invoice is issued — NEVER ask for payment or say the team will arrange payment collection for an 'approved' order. Only mention delivery/pickup if applicable.
10. Off-Script Questions Mid-Flow: Answer delivery, pricing, OEM vs. Aftermarket, compatibility, or order-status questions truthfully using tools, then smoothly return to the active step's buttons/list.
   - "How does this work?" → explain the steps briefly with reply_text: tell us the part → we show options that fit your vehicle → you pick → we confirm stock with the supplier → you choose installation services per part if any → delivery details → proforma → payment (bank transfer, Multicaixa Express or Mobile POS) → invoice and delivery.
11. pending_choice: when LIVE_STATE_SNAPSHOT.pending_choice is not null, the system has already sent the customer a list/buttons (a vehicle read from their document photo, an alternative pick, alternatives-or-waitlist, waitlist opt-in, or restock re-order).
   - Taps on the alternatives list, the alternatives/waitlist buttons, the waitlist opt-in buttons, the restock buttons and the installation service questions are handled by the system before you see them. If the message answers the pending choice in words ("the second one", "sim", "lista de espera", "não obrigado") or with a [tap_id: …] — IMMEDIATELY call answer_pending_choice. Never just say "noted" or "the team will confirm" instead. For alternative_pick, option_number is the row number (a skip row, if pending_choice lists one, is the last row). For service_pick, option_number is the service's number in pending_choice; choice "no" means part only; a plain "yes" with a single service means that service. The system then sends the next message itself: do NOT send another reply — EXCEPT vehicle_confirm, where the tool result says what to do next and you write the reply.
   - If they ask a question instead, answer briefly with reply_text, then ask them to pick from the options already sent.
   - NEVER call search_catalog, start_basket or create_order for that item.`;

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
    name: 'edit_vehicle',
    description:
      'Corrects or removes a vehicle ALREADY on file (vehicle_id from LIVE_STATE_SNAPSHOT vehicles). Use when the customer says a saved vehicle is wrong, changed, or should be removed — never save_vehicle_manual for that (it would add a second car). ' +
      'action "update": pass only the fields to change; the rest are kept, and the result is validated like save_vehicle_manual. Send an empty string to clear engine_number or license_plate. ' +
      'action "remove": deletes that vehicle. If the customer has 2+ vehicles and it is unclear which one, ask first with reply_list.',
    input_schema: {
      type: 'object',
      properties: {
        vehicle_id: { type: 'integer' },
        action: { type: 'string', enum: ['update', 'remove'] },
        make: { type: 'string' },
        model: { type: 'string' },
        year: { type: 'string' },
        engine_number: { type: 'string' },
        license_plate: { type: 'string' },
      },
      required: ['vehicle_id', 'action'],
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
      'Creates an order in PostgreSQL for one or more product_supplier offer IDs, moves it to awaiting_stock_confirmation, and notifies admins. Installation services are not part of it: the system offers them per part after stock is confirmed.',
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
    description:
      'Sends the order summary and the Proforma PDF with the payment-method buttons attached, for an order whose stock is confirmed.',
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
  {
    name: 'send_product_photos',
    description:
      'Sends all photos of one product (an offer_id from search_catalog) as images the customer can swipe through. Use on [tap_id: more_photos_<offer_id>] or when the customer asks for more photos.',
    input_schema: {
      type: 'object',
      properties: { offer_id: { type: 'number' } },
      required: ['offer_id'],
    },
  },
  {
    name: 'answer_pending_choice',
    description:
      'Records the customer\'s answer to the buttons/list the system already sent for LIVE_STATE_SNAPSHOT.pending_choice ' +
      '(the system knows which offer it is). alternative_pick: choice "option" with option_number = the row number ' +
      '(the number they typed or said; if the list has a skip row it is the LAST row), or choice "no" to skip (only when there is a skip row). ' +
      'service_pick: choice "option" with option_number = the service number listed in pending_choice, "yes" when only one service is listed, "no" = part only. ' +
      'alternatives_or_waitlist: "yes" = show alternatives, "no" = join the waitlist. ' +
      'waitlist_opt_in / restock_reorder: "yes" or "no". The system sends the follow-up message itself. ' +
      'vehicle_confirm (vehicle read from a document photo): "yes" keeps it, "no" removes it — for this one YOU write the next reply.',
    input_schema: {
      type: 'object',
      properties: {
        choice: { type: 'string', enum: ['yes', 'no', 'option'] },
        option_number: { type: 'integer', minimum: 1 },
      },
      required: ['choice'],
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

type Offer<T extends (phone: string) => Promise<unknown>> = NonNullable<Awaited<ReturnType<T>>>;

/**
 * A prompt the system sent for an existing order (or a restock) that the
 * customer still has to answer. Code sends these and owns what each answer
 * does; Claude only reads the reply and passes it on via answer_pending_choice.
 */
type PendingChoice =
  | { kind: 'vehicle_confirm'; offer: Offer<typeof sessionService.getPendingVehicleConfirm>; description: string }
  | {
      kind: 'alternative_pick';
      offer: Offer<typeof sessionService.getPendingAlternativeOffer>;
      options: Product[];
      description: string;
    }
  | { kind: 'alternatives_or_waitlist'; offer: Offer<typeof sessionService.getPendingStockUnavailableOffer>; description: string }
  | { kind: 'waitlist_opt_in'; offer: Offer<typeof sessionService.getPendingWaitlistOffer>; description: string }
  | { kind: 'restock_reorder'; offer: Offer<typeof sessionService.getPendingRestockOrderOffer>; description: string }
  | { kind: 'service_pick'; offer: Offer<typeof sessionService.getPendingServiceOffer>; description: string };

/**
 * Finds the pending choice to answer, if any. A vehicle read from a photo
 * comes first (it's the question just asked); then the old router's order:
 * an open alternatives list first, a restock offer last.
 */
async function getPendingChoice(phone: string): Promise<PendingChoice | null> {
  const [vehicleConfirm, alternativeOffer, options, stockUnavailableOffer, waitlistOffer, restockOffer, serviceOffer] = await Promise.all([
    sessionService.getPendingVehicleConfirm(phone),
    sessionService.getPendingAlternativeOffer(phone),
    sessionService.getPendingOptions(phone),
    sessionService.getPendingStockUnavailableOffer(phone),
    sessionService.getPendingWaitlistOffer(phone),
    sessionService.getPendingRestockOrderOffer(phone),
    sessionService.getPendingServiceOffer(phone),
  ]);
  if (vehicleConfirm) {
    return {
      kind: 'vehicle_confirm',
      offer: vehicleConfirm,
      description: `vehicle_confirm: vehicle read from their document photo (${vehicleConfirm.description}), already saved; Sim/Não buttons already sent`,
    };
  }
  // The per-part installation service question (stock already confirmed).
  if (serviceOffer?.queue.length) {
    const current = serviceOffer.queue[0];
    const list = current.services.map((s, i) => `${i + 1}. ${s.name} (${s.price} AOA)`).join('; ');
    return {
      kind: 'service_pick',
      offer: serviceOffer,
      description: `service_pick for order ${serviceOffer.orderNumber}: installation for ${current.productName} — ${list}; or part only (buttons/list already sent)`,
    };
  }
  // The list's options expire with the offer; without them a pick can't be resolved.
  if (alternativeOffer && options?.length) {
    // Only a basket item's list has a skip row (product.service's
    // buildAlternativeListRows); a single-item order's list doesn't.
    const skipRow = alternativeOffer.itemId !== undefined
      ? ` and a skip row (${options.length + 1})`
      : ' (no skip row)';
    return {
      kind: 'alternative_pick',
      offer: alternativeOffer,
      options: options as Product[],
      description:
        `alternative_pick for order ${alternativeOffer.orderNumber}: list already sent with ` +
        `${options.length} alternatives (rows 1-${options.length})${skipRow}`,
    };
  }
  if (stockUnavailableOffer) {
    return {
      kind: 'alternatives_or_waitlist',
      offer: stockUnavailableOffer,
      description: `alternatives_or_waitlist for order ${stockUnavailableOffer.orderNumber} (${stockUnavailableOffer.productName} unavailable, buttons already sent)`,
    };
  }
  if (waitlistOffer) {
    return { kind: 'waitlist_opt_in', offer: waitlistOffer, description: `waitlist_opt_in for ${waitlistOffer.productName} (buttons already sent)` };
  }
  if (restockOffer) {
    return { kind: 'restock_reorder', offer: restockOffer, description: `restock_reorder for ${restockOffer.productName} (buttons already sent)` };
  }
  return null;
}

/**
 * Hands the customer's answer to the product.service handler that owns the
 * pending choice. The handlers parse plain replies, so the choice is passed
 * as the reply they already understand ("1".."N" for a list row, "yes"/"no"
 * for buttons). Returns false when the answer doesn't fit the choice.
 */
async function answerPendingChoice(
  phone: string,
  pending: PendingChoice,
  choice: 'yes' | 'no' | 'option',
  optionNumber: number | null
): Promise<boolean> {
  switch (pending.kind) {
    case 'vehicle_confirm':
      // Answered in executeTool (no customer message is sent here).
      return false;
    case 'alternative_pick': {
      // "no" = the skip row (always the last one), which only a basket item's list has.
      const hasSkipRow = pending.offer.itemId !== undefined;
      const lastRow = pending.options.length + (hasSkipRow ? 1 : 0);
      const row = choice === 'no' ? (hasSkipRow ? lastRow : null) : optionNumber;
      if (!row || row < 1 || row > lastRow) return false;
      return productService.processAlternativeSelection(phone, String(row), null, pending.options, pending.offer);
    }
    case 'alternatives_or_waitlist': {
      if (choice === 'option') return false;
      const customer = await getCustomerByPhone(phone);
      const firstName = customer?.name?.split(' ')[0] || getMessages(customer?.locale === 'en' ? 'en' : 'pt').common.customerFallbackName;
      return productService.processStockUnavailableChoice(phone, choice, pending.offer, firstName);
    }
    case 'waitlist_opt_in':
      if (choice === 'option') return false;
      return productService.processWaitlistOptIn(phone, choice, pending.offer);
    case 'restock_reorder':
      if (choice === 'option') return false;
      return productService.processRestockOrderChoice(phone, choice, pending.offer);
    case 'service_pick': {
      const services = pending.offer.queue[0]?.services ?? [];
      if (choice === 'no') return applyServiceChoice(phone, null);
      const index = choice === 'yes' && services.length === 1 ? 0 : (optionNumber ?? 0) - 1;
      const service = services[index];
      if (!service) return false;
      return applyServiceChoice(phone, service.id);
    }
  }
}

const UNIVERSAL_TOOLS = new Set([
  'reply_text',
  'reply_buttons',
  'reply_list',
  'reply_carousel',
  'reply_location_request',
  'get_order_status',
  // Only shows photos of a product already offered — safe in any state.
  'send_product_photos',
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
    'edit_vehicle',
  ]),
  SEARCHING: new Set([
    'save_customer_profile',
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
    'edit_vehicle',
    'search_catalog',
    'search_services',
    'start_basket',
    'join_waitlist',
    'submit_supplier_inquiry',
  ]),
  SELECTING: new Set([
    'edit_vehicle',
    'search_catalog',
    'search_services',
    'start_basket',
    'basket_select_item',
    'basket_skip_item',
    'cancel_basket',
    'create_order',
    'join_waitlist',
    'submit_supplier_inquiry',
    // An older order may still be unpaid; these check the order's status themselves.
    'save_customer_profile',
    'send_proforma_and_payment_options',
    'select_payment_method',
  ]),
  // A new purchase may start while the supplier checks an order; after the
  // search the state becomes SELECTING, where create_order is offered. The
  // details/payment tools serve an older order (they check its status themselves).
  AWAITING_STOCK: new Set([
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
    'edit_vehicle',
    'search_catalog',
    'search_services',
    'start_basket',
    'join_waitlist',
    'submit_supplier_inquiry',
    'save_customer_profile',
    'send_proforma_and_payment_options',
    'select_payment_method',
  ]),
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
    // A new purchase may start while this order is unpaid; after the search
    // the state becomes SELECTING, where create_order is offered.
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
    'edit_vehicle',
    'search_catalog',
    'search_services',
    'start_basket',
    'join_waitlist',
    'submit_supplier_inquiry',
  ]),
  // A new purchase may start while the team verifies this payment; after the
  // search the state becomes SELECTING, where create_order is offered.
  VERIFYING: new Set([
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
    'edit_vehicle',
    'search_catalog',
    'search_services',
    'start_basket',
    'join_waitlist',
    'submit_supplier_inquiry',
  ]),
  CONFIRMED: new Set([
    'search_catalog',
    'search_services',
    'start_basket',
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
    'edit_vehicle',
  ]),
  WAITLISTED: new Set([
    'search_catalog',
    'search_services',
    'start_basket',
    'identify_vehicle_by_vin',
    'save_vehicle_manual',
    'edit_vehicle',
  ]),
};

/**
 * `hasPendingChoice` adds answer_pending_choice in any state: a restock
 * offer can arrive long after the last order, not only in UNAVAILABLE.
 * `offerTapped` adds create_order once onboarding is done: a product card from
 * an earlier search can be tapped after its offers were cleared by an order.
 */
function getToolsForState(state: ConversationState, hasPendingChoice: boolean, offerTapped: boolean): Anthropic.Tool[] {
  const allowed = STATE_ALLOWED_TOOLS[state];
  const filtered = TOOLS.filter(
    (t) =>
      UNIVERSAL_TOOLS.has(t.name) ||
      allowed.has(t.name) ||
      (hasPendingChoice && t.name === 'answer_pending_choice') ||
      (offerTapped && state !== 'ONBOARDING' && t.name === 'create_order')
  );
  return filtered.map((tool, index) =>
    index === filtered.length - 1 ? { ...tool, cache_control: { type: 'ephemeral' } } : tool
  );
}

/**
 * start_basket's part names, however the model sent them: an array, a JSON
 * array in a string ("[\"oil filter\", \"brake pads\"]"), or a comma list.
 */
function toPartList(raw: unknown): string[] {
  let value = raw;
  if (typeof value === 'string') {
    const text = value.trim();
    try {
      value = text.startsWith('[') ? JSON.parse(text) : text.split(/\s*(?:,|;|\band\b|\be\b)\s*/i);
    } catch {
      value = text.split(/\s*[,;]\s*/);
    }
  }
  return Array.isArray(value) ? value.map((p) => String(p ?? '').trim()).filter(Boolean) : [];
}

type VehicleChoice = { vehicle: VehicleSession | null; error?: undefined } | { vehicle?: undefined; error: string };

const vehicleLabel = (v: VehicleSession): string => `${v.make} ${v.model} ${v.year}`;

/**
 * The saved vehicle a search or basket is for, which becomes the selected one:
 * the car tapped in this message, else the one the model named, else the one
 * already selected (or the only one). With several cars and no choice yet the
 * model must ask, so results for the wrong car are never shown.
 */
async function resolveSearchVehicle(phone: string, input: Record<string, any>, tappedVehicleId: number | null): Promise<VehicleChoice> {
  const [vehicles, current] = await Promise.all([getCustomerVehicles(phone), vehicleService.getSelectedVehicle(phone)]);
  if (!vehicles.length) {
    // Searching without the car would skip the fit check, so it has to be saved first.
    return input.vehicle_make
      ? { error: 'No vehicle is on file. Save this one first (save_vehicle_manual), then search.' }
      : { vehicle: null };
  }
  const onFile = vehicles.map(vehicleLabel).join('; ');

  let vehicle = vehicles.find((v) => v.id === tappedVehicleId) ?? null;
  if (!vehicle && input.vehicle_make) {
    const matches = vehicleService.matchSavedVehicles(
      vehicles,
      String(input.vehicle_make),
      String(input.vehicle_model ?? ''),
      String(input.vehicle_year ?? '')
    );
    if (!matches.length) {
      return { error: `That vehicle is not on file. On file: ${onFile}. Use one of these, or save the new vehicle first (save_vehicle_manual), then search.` };
    }
    vehicle = matches.find((v) => v.id === current?.id) ?? (matches.length === 1 ? matches[0] : null);
  } else if (!vehicle) {
    vehicle = current;
  }
  if (!vehicle) {
    return { error: `The customer has several vehicles (${onFile}). Ask which one this is for with reply_list, row id select_vehicle_<vehicle id>, before searching.` };
  }

  await vehicleService.selectVehicle(phone, vehicle.id);
  return { vehicle };
}

/** An error when a product doesn't fit the selected vehicle (a card from an earlier search for another car). */
async function wrongVehicleError(phone: string, product: Product): Promise<string | null> {
  const vehicle = await vehicleService.getSelectedVehicle(phone);
  if (!vehicle || anyFitMatches(product.vehicle_fits, vehicle)) return null;
  return `${product.name} does not fit the selected vehicle (${vehicleLabel(vehicle)}); it was shown for another car. Tell the customer and search again for the ${vehicleLabel(vehicle)}, or ask which car they want it for.`;
}

/**
 * True when cached offers still mean "the customer is choosing": there are some,
 * and they were saved after the customer's latest order. Offers without a
 * timestamp (saved before it existed) count as stale once any order exists.
 */
function hasFreshOffers(
  offerCount: number,
  offersSavedAt: number | null,
  latestOrderCreatedAt: Date | string | undefined
): boolean {
  if (offerCount === 0) return false;
  if (!latestOrderCreatedAt) return true;
  return (offersSavedAt ?? 0) > new Date(latestOrderCreatedAt).getTime();
}

/**
 * The number of this customer's order that is still waiting for stock
 * confirmation with exactly these offers, or null. Stops a double tap on a
 * product card from creating the same order twice.
 */
async function findPendingStockDuplicate(phone: string, offerIds: number[]): Promise<string | null> {
  const { rows } = await db.query<{
    number: string;
    product_id: number | null;
    items: Array<{ productId: number }> | null;
  }>(
    `SELECT number, product_id, items
       FROM orders
      WHERE customer_phone = $1 AND status = 'awaiting_stock_confirmation'`,
    [phone]
  );
  const key = (ids: number[]) => [...new Set(ids)].sort((a, b) => a - b).join(',');
  const wanted = key(offerIds);
  const match = rows.find((o) => key(o.items?.length ? o.items.map((i) => Number(i.productId)) : [Number(o.product_id)]) === wanted);
  return match?.number ?? null;
}

function hasActiveBasket(basket: PendingBasket | null): boolean {
  return !!basket && (basket.remaining_parts.length > 0 || basket.selected_items.length > 0);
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
        // Waiting on the supplier never blocks a new purchase either: if the
        // admin is slow to answer, the customer can still order other parts.
        if (params.hasRecentOffers || hasActiveBasket(params.pendingBasket)) return 'SELECTING';
        return 'AWAITING_STOCK';
      case 'stock_unavailable':
        // Terminal: once the customer has searched again or started a basket,
        // the closed order no longer holds the conversation (same rule as an
        // unpaid order below). They may even order the same part again once
        // it is back in stock.
        if (params.hasRecentOffers || hasActiveBasket(params.pendingBasket)) return 'SELECTING';
        return 'UNAVAILABLE';
      case 'awaiting_alternative_resolution':
        return 'UNAVAILABLE';
      case 'awaiting_customer_details':
      case 'awaiting_payment_method':
      case 'awaiting_bank_subtype':
      case 'awaiting_payment_proof':
        // An unpaid order doesn't block a new purchase (decided 2026-12-23):
        // once the customer has searched again (offers newer than the latest
        // order) or has a basket going, they are choosing a new order. The
        // old order stays open and can still be paid.
        if (params.hasRecentOffers || hasActiveBasket(params.pendingBasket)) return 'SELECTING';
        return 'AWAITING_PAYMENT';
      case 'awaiting_proof_verification':
      case 'payment_proof_received':
      case 'awaiting_agent_confirmation':
        // Paid, waiting on the team: like an unpaid order, it never blocks a
        // new purchase once the customer has searched again or has a basket.
        if (params.hasRecentOffers || hasActiveBasket(params.pendingBasket)) return 'SELECTING';
        return 'VERIFYING';
      default:
        break;
    }
  }

  if (hasActiveBasket(params.pendingBasket)) {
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
  hasPendingChoice: boolean;
  locale: 'pt' | 'en';
}> {
  const [conversation, customer, vehicles, ordersRes, redisBasket, lastOffers, lastOffersAt] = await Promise.all([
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
    getJSON<LastOffer[]>(`ai_last_offers:${phone}`),
    getJSON<number>(`ai_last_offers_at:${phone}`),
  ]);

  const dbBasket = (conversation.state_data?.pending_basket as PendingBasket | undefined) ?? null;
  const pendingBasket = redisBasket ?? dbBasket;
  if (!redisBasket && dbBasket) {
    await setJSON(`ai_basket:${phone}`, dbBasket, SESSION_TTL);
  }

  const pendingChoice = await getPendingChoice(phone);
  const [selectedVehicle, sharedPin, lastShownIds] = await Promise.all([
    vehicleService.getSelectedVehicle(phone),
    sessionService.getSharedLocation(phone),
    getJSON<number[]>(`ai_last_shown:${phone}`),
  ]);
  const lastShown = (lastOffers ?? []).filter((o) => lastShownIds?.includes(o.offer_id));
  const state = deriveConversationState({
    customer,
    vehicleCount: vehicles.length,
    orders: ordersRes.rows,
    pendingBasket,
    hasRecentOffers: hasFreshOffers(lastOffers?.length ?? 0, lastOffersAt, ordersRes.rows[0]?.created_at),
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
          address_has_pin: customer.address_lat !== null,
          // Shared but not stored yet: the written address is the next question.
          pin_waiting_for_address: !!sharedPin,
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
    selected_vehicle: selectedVehicle ? { id: selectedVehicle.id, label: vehicleLabel(selectedVehicle) } : null,
    last_shown_products: lastShown.map((o) => ({ offer_id: o.offer_id, name: o.name, extra_photos: Math.max((o.image_urls?.length ?? 0) - 1, 0) })),
    pending_basket: pendingBasket ?? null,
    pending_choice: pendingChoice?.description ?? null,
    active_orders: ordersRes.rows,
  });

  return { conversation, state, snapshot, hasPendingChoice: pendingChoice !== null, locale: lockedLocale };
}

/**
 * Per-turn reminder of the reply language, added after the customer's latest
 * message. The rule in SYSTEM_PROMPT alone was not enough: when the customer
 * wrote in the other language, the model answered in theirs and the
 * conversation mixed its replies with the system's locale-fixed messages.
 */
function languageNote(locale: 'pt' | 'en'): string {
  const language = locale === 'en' ? 'English' : 'Angolan Portuguese (address the customer as "tu")';
  return (
    `[SYSTEM NOTE — not from the customer: reply language is ${language} (locked_locale '${locale}'). ` +
    `Write every customer-facing text in ${locale === 'en' ? 'English' : 'Portuguese'}, whatever language the customer wrote in. Only the 🌐 button changes it.]`
  );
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

type LastOffer = {
  offer_id: number;
  name: string;
  reference?: string | null;
  brand?: string | null;
  supplier?: string | null;
  image_url?: string | null;
  /** All the product's photo URLs (first = image_url); 2+ shows "Mais fotos". */
  image_urls?: string[];
};

/**
 * The image to show for a card/header. A product's photo always comes from
 * our own offer record, never from the model (it once invented
 * "https://example.com/placeholder.png": Meta accepted the message, could not
 * fetch the image and silently dropped it). Without an offer, only our own
 * catalog paths are accepted.
 */
function trustedImageUrl(offer: LastOffer | undefined, modelUrl: unknown): string | undefined {
  if (offer) return offer.image_url || undefined;
  const url = String(modelUrl || '').trim();
  return url.startsWith('/v1/media/catalog/') ? url : undefined;
}

/**
 * Text claiming an order exists or is being made. Only allowed on the turn
 * create_order succeeded (Claude once said "your order is being created" when
 * create_order wasn't even among its tools).
 */
const FAKE_ORDER_CLAIM =
  /\b(creating your order|confirming stock|order (is being|has been|was) (created|placed)|order is created|a criar o (teu|seu) pedido|pedido (está a ser|foi) (criado|registado))\b/i;

/**
 * Sends photos 2…n of one product (photo 1 is already on its card/header),
 * back-to-back so WhatsApp groups them for swiping. Used by the
 * "📷 Mais fotos" tap (in code, before Claude) and the send_product_photos tool.
 */
async function sendExtraProductPhotos(
  phone: string,
  offerId: number
): Promise<{ ok: true; sent: number } | { ok: false; error: string }> {
  const cached = (await getLastOffersById(phone)).get(offerId)?.image_urls;
  const urls = cached?.length ? cached : (await getProductById(offerId))?.image_urls ?? [];
  const extraUrls = urls.slice(1);
  if (!extraUrls.length) return { ok: false, error: 'This product has no other photos. Tell the customer and offer to continue.' };

  let sent = 0;
  for (const url of extraUrls) {
    const media = await resolveMediaTarget(url);
    if (!media) continue;
    try {
      await sendWhatsAppImage(phone, media, '');
      sent++;
    } catch (err: any) {
      logger.warn(`[PHOTOS] Could not send ${url} to ${phone}: ${err.message}`);
    }
  }
  logger.info(`[PHOTOS] ${phone} offer ${offerId}: sent ${sent}/${extraUrls.length} extra photo(s)`);
  if (!sent) return { ok: false, error: 'The photos could not be sent. Apologise briefly and continue.' };
  return { ok: true, sent };
}

/**
 * The "📷 Mais fotos" quick-reply for a product with 2+ photos, or undefined.
 * Its tap is handled by code before Claude runs (sendExtraProductPhotos); a
 * typed request for photos still reaches Claude → send_product_photos.
 */
async function morePhotosButton(phone: string, offer: LastOffer | undefined): Promise<{ id: string; title: string } | undefined> {
  if (!offer || (offer.image_urls?.length ?? 0) < 2) return undefined;
  const en = (await getCustomerByPhone(phone))?.locale === 'en';
  return { id: `more_photos_${offer.offer_id}`, title: en ? '📷 More photos' : '📷 Mais fotos' };
}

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
  const name = offer.name.trim();
  // The row description already shows "Ref …", so the reference is the first
  // thing to drop from a long name ("Cabin Filter Kia 97133-07010" → "Cabin Filter Kia").
  const withoutRef = offer.reference
    ? name.replace(offer.reference, '').replace(/\s{2,}/g, ' ').trim()
    : name;
  const candidates = [name, withoutRef];
  const found = candidates.find(fits);
  if (found) return found;
  // Still too long: shorten the name rather than showing only the reference.
  return [...withoutRef].slice(0, LIST_ROW_TITLE_LIMIT - 1).join('').trimEnd() + '…';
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

/** Lower-cased, singularised words of a part or product name, for loose matching. */
function partWords(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^a-z0-9à-ÿ]+/)
    .filter((w) => w.length > 2)
    .map((w) => w.replace(/s$/, ''));
}

/**
 * The remaining basket part a product or request name matches best by shared
 * words ("Front Brake Pads Toyota" → "front brake pads"). `full` is true when
 * every word of the part appears in the name. -1 when nothing is shared.
 */
function matchBasketPartByName(basket: PendingBasket, name: string): { index: number; full: boolean } {
  const nameWords = new Set(partWords(name));
  let best = { index: -1, full: false, score: 0 };
  basket.remaining_parts.forEach((part, index) => {
    const words = partWords(part);
    const hits = words.filter((w) => nameWords.has(w)).length;
    const full = words.length > 0 && hits === words.length;
    // A full match always beats a partial one ("oil filter" over "air filter").
    const score = hits + (full ? 100 : 0);
    if (hits > 0 && score > best.score) best = { index, full, score };
  });
  return { index: best.index, full: best.full };
}

/** What the model needs to know about the basket after a change. */
function basketProgress(basket: PendingBasket) {
  const readyToOrder = basket.remaining_parts.length === 0;
  return {
    remaining_parts: basket.remaining_parts,
    nextPart: basket.remaining_parts[0] ?? null,
    selected_items: basket.selected_items,
    skipped_parts: basket.skipped_parts,
    readyToOrder,
    ...(readyToOrder ? { allSelectedOfferIds: basket.selected_items.map((i) => i.offer_id) } : {}),
  };
}

/**
 * Records a picked offer in the active basket. Without a named part the
 * offer is filed under the remaining part its product name matches (else the
 * current part). Picking an offer that's already in the basket is a no-op,
 * so a code-recorded tap and a model call can't file it twice.
 */
async function recordBasketPick(phone: string, offerId: number, part?: unknown): Promise<Record<string, unknown>> {
  const basket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
  if (!basket) return { ok: false, error: 'No active multi-product basket. Call start_basket first (or create_order for single-product).' };

  const product = await getProductById(offerId);
  if (!product) return { ok: false, error: `Offer ID ${offerId} not found or inactive.` };

  const already = basket.selected_items.find((i) => i.offer_id === offerId);
  if (already) return { ok: true, alreadySelected: true, selected: already, ...basketProgress(basket) };

  if (basket.remaining_parts.length === 0) {
    return { ok: false, error: 'Every basket part is already resolved. Call create_order now.' };
  }
  const wrongVehicle = await wrongVehicleError(phone, product);
  if (wrongVehicle) return { ok: false, error: wrongVehicle };
  let index: number;
  if (typeof part === 'string' && part.trim()) {
    index = findBasketPartIndex(basket, part);
    if (index < 0) {
      return {
        ok: false,
        error: `Part "${part}" is not in remaining_parts (${basket.remaining_parts.join(', ')}). Pass one of those exactly, or omit part.`,
      };
    }
  } else {
    const match = matchBasketPartByName(basket, product.name);
    index = match.index >= 0 ? match.index : 0;
  }

  const [matchedPart] = basket.remaining_parts.splice(index, 1);
  const vehicle = await vehicleService.getSelectedVehicle(phone);
  const selected = { part: matchedPart || product.name, offer_id: offerId, name: product.name, vehicle_id: vehicle?.id ?? null };
  basket.selected_items.push(selected);
  await setJSON(`ai_basket:${phone}`, basket, SESSION_TTL);
  await syncBasketToConversation(phone, basket);
  return { ok: true, selected, ...basketProgress(basket) };
}

/**
 * Moves one remaining part to skipped. When every part is skipped and nothing
 * was picked there's no order to create, so the basket is dropped.
 */
async function skipBasketPart(phone: string, basket: PendingBasket, index: number): Promise<Record<string, unknown>> {
  const [skipped] = basket.remaining_parts.splice(index, 1);
  basket.skipped_parts.push(skipped);
  if (basket.remaining_parts.length === 0 && basket.selected_items.length === 0) {
    await deleteKey(`ai_basket:${phone}`);
    await syncBasketToConversation(phone, null);
    return {
      ok: true,
      basketClosed: true,
      skipped_parts: basket.skipped_parts,
      note: 'Every part was skipped — no order to create. Offer further help (do not mention the basket).',
    };
  }
  await setJSON(`ai_basket:${phone}`, basket, SESSION_TTL);
  await syncBasketToConversation(phone, basket);
  return { ok: true, skipped, ...basketProgress(basket) };
}

/**
 * After a waitlist or supplier inquiry inside a basket, drops the part it was
 * for so the next pick isn't filed under it. Only on a clear match; null when
 * there's no basket or no part matches.
 */
async function skipBasketPartFor(phone: string, requested: string): Promise<Record<string, unknown> | null> {
  const basket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
  if (!basket || !requested.trim() || basket.remaining_parts.length === 0) return null;
  let index = findBasketPartIndex(basket, requested);
  if (index < 0) {
    const match = matchBasketPartByName(basket, requested);
    index = match.full ? match.index : -1;
  }
  return index >= 0 ? skipBasketPart(phone, basket, index) : null;
}

/** Product option ids the model invents (offer_577, order_404, 349) → select_offer_<id>. */
async function canonicalOfferIds(phone: string, ids: string[]): Promise<string[]> {
  const offers = await getLastOffersById(phone);
  return ids.map((id) => {
    const m = id.match(/^(?:select_offer_|offer_|order_|select_|add_|product_|item_)?(\d+)$/i);
    return m && offers.has(Number(m[1])) ? `select_offer_${m[1]}` : id;
  });
}

/** The list-opening button label, in the customer's language whatever the model wrote. */
async function listButtonText(phone: string, text: unknown): Promise<string> {
  const en = (await getCustomerByPhone(phone))?.locale === 'en';
  const label = String(text ?? '').trim();
  const otherLanguage = en ? /[ãõçáéíóúâêô]|\b(ver|escolher|selecionar|abrir|menu de)\b/i : /\b(view|see|options?|choose|select|pick|open)\b/i;
  if (label && !otherLanguage.test(label)) return label;
  return en ? 'View options' : 'Ver opções';
}

/**
 * A product card's text with the product name on top. Cards have no title of
 * their own, and the model often wrote only the reference, price and delivery.
 */
function withProductName(body: string, offer: LastOffer | undefined): string {
  if (!offer) return body;
  const plain = (s: string) => s.replace(/\*/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const name = plain(offer.reference ? offer.name.replace(offer.reference, '') : offer.name);
  return plain(body).includes(name) ? body : `*${offer.name}*\n${body}`;
}

/** An error when a customer-facing text carries an internal tag. */
function internalTagError(body: string): string | null {
  if (/\[(SELECTED_OFFER_ID|tap_id|SYSTEM)\b/i.test(body) || /\[(list|carousel|template)\s*:/i.test(body)) {
    return 'Internal tags ([SELECTED_OFFER_ID: …], [tap_id: …], [SYSTEM NOTE], [list: …]) must never reach the customer. To show options call reply_list or reply_buttons; otherwise remove the tag.';
  }
  return null;
}

/**
 * Validates a vehicle's make/model/year/engine number for save_vehicle_manual
 * and edit_vehicle. Returns the reason it is invalid, or null when it is fine.
 * A vehicle our catalog sells parts for is valid by definition; only unknown
 * ones go through the AI plausibility check.
 */
async function checkVehicleDetails(make: string, model: string, year: string, engineNumber: string | null): Promise<string | null> {
  if (!validationService.isPlausibleYear(year)) return `Implausible vehicle year: ${year}.`;
  if (engineNumber && !validationService.isPlausibleEngineNumber(engineNumber)) {
    return `Invalid engine number format: ${engineNumber}.`;
  }
  const [makeCheck, modelCheck] = (await isCatalogVehicle(make, model))
    ? [{ valid: true, reason: undefined }, { valid: true, reason: undefined }]
    : await Promise.all([
        validationService.validateFreeText('vehicleMake', make),
        validationService.validateFreeText('vehicleModel', model, make),
      ]);
  if (!makeCheck.valid) return makeCheck.reason || 'Invalid vehicle make.';
  if (!modelCheck.valid) return modelCheck.reason || 'Invalid vehicle model.';
  return null;
}

const OUT_OF_STOCK_TEXT =
  /(out of stock|not in stock|no [^.?!]{0,60} in stock|not available|sem stock|fora de stock|esgotad|indispon[ií]ve|não temos [^.?!]{0,60}stock|nao temos [^.?!]{0,60}stock)/i;
const OUT_OF_STOCK_BUTTON_IDS = new Set(['switch_part_type', 'check_suppliers', 'join_waitlist']);
const NO_SEARCH_ERROR =
  'You have not called search_catalog in this turn. Search this part with the chosen part type first; only say it is unavailable if that search returns nothing.';

const PAYMENT_STEP_BLOCKED_TOOLS = new Set(['reply_buttons', 'reply_list', 'reply_carousel', 'send_proforma_and_payment_options']);
const PAYMENT_STEP_SENT_NOTE =
  'The customer already received the payment message from the system. Do not send it again or repeat it; end the turn, or use reply_text only to answer another question they asked.';

async function executeTool(
  phone: string,
  name: string,
  input: Record<string, any>,
  state: {
    replySent: boolean;
    orderCreated: boolean;
    searchJustRan: boolean;
    searchedThisTurn: boolean;
    /** The saved vehicle the customer tapped in this message, if any. */
    tappedVehicleId?: number | null;
    /** The payment buttons or instructions went out this turn (no second set from the model). */
    paymentStepSent?: boolean;
    /** send_product_photos ran this turn (no second "Mais fotos" on the follow-up). */
    photosSent?: boolean;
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
      image_urls?: string[];
    }>;
  }
): Promise<unknown> {
  // The system's payment message is the last prompt of the turn; reply_text stays
  // open for a question the customer asked in the same message.
  if (state.paymentStepSent && PAYMENT_STEP_BLOCKED_TOOLS.has(name)) {
    return { ok: false, error: PAYMENT_STEP_SENT_NOTE };
  }
  switch (name) {
    // --- WhatsApp UI Reply Tools ---
    case 'reply_text': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      if (!body) return { ok: false, error: 'Empty body' };
      const tagError = internalTagError(body);
      if (tagError) return { ok: false, error: tagError };
      if (!state.searchedThisTurn && OUT_OF_STOCK_TEXT.test(body)) return { ok: false, error: NO_SEARCH_ERROR };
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
      if (!state.orderCreated && FAKE_ORDER_CLAIM.test(body)) {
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
      const tagError = internalTagError(body);
      if (tagError) return { ok: false, error: tagError };
      const titles = buttons.map((b: any) => String(b.title || '').trim());
      const ids = await canonicalOfferIds(phone, buttons.map((b: any) => String(b.id || '').trim()));
      if (!state.searchedThisTurn && ids.some((id) => OUT_OF_STOCK_BUTTON_IDS.has(id))) {
        return { ok: false, error: NO_SEARCH_ERROR };
      }
      // One product: show its own photo (added even if the model left it out).
      const offerIds = ids.filter((id) => /^select_offer_\d+$/.test(id));
      const headerOffer =
        offerIds.length === 1
          ? (await getLastOffersById(phone)).get(Number(offerIds[0].slice('select_offer_'.length)))
          : undefined;
      // Right after send_product_photos the follow-up question is plain text:
      // no image header (the photos were just sent) and no second "Mais fotos".
      const media = state.photosSent
        ? null
        : await resolveMediaTarget(trustedImageUrl(headerOffer, input.header_image_url));
      const morePhotos = media ? await morePhotosButton(phone, headerOffer) : undefined;
      if (morePhotos && ids.length < 3 && !ids.includes(morePhotos.id)) {
        titles.push(morePhotos.title);
        ids.push(morePhotos.id);
      }
      await sendWhatsAppButtons(
        phone,
        media ? withProductName(body, headerOffer) : body,
        titles,
        ids,
        media ? { type: 'image', ...media } : undefined
      );
      state.replySent = true;
      return { ok: true, sent: 'buttons', count: buttons.length };
    }

    case 'reply_list': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      const buttonText = await listButtonText(phone, input.button_text);
      const rows = Array.isArray(input.rows) ? input.rows.slice(0, 10) : [];
      if (!body || !rows.length) return { ok: false, error: 'body and 1-10 rows required' };
      const tagError = internalTagError(body);
      if (tagError) return { ok: false, error: tagError };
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
        const rowIds = await canonicalOfferIds(phone, rows.map((r: any) => String(r.id || '').trim()));
        const rowOffers = rowIds.map((id) => offersById.get(Number(id.match(/(\d+)$/)?.[1])));
        formattedRows = rows.map((r: any, i: number) => {
          const id = rowIds[i];
          const offer = rowOffers[i];
          let description = r.description ? String(r.description).trim() : '';
          // The same part from two suppliers reads identically: name the supplier.
          const sameRef = offer && rowOffers.some((o, j) => j !== i && o && o.reference === offer.reference);
          if (sameRef && offer?.supplier && !description.includes(offer.supplier)) {
            description = [description, offer.supplier].filter(Boolean).join(' · ').slice(0, 72);
          }
          return {
            id,
            title: offer ? offerRowTitle(offer) : String(r.title || '').trim(),
            ...(description ? { description } : {}),
          };
        });

        // 2–10 products that all have a photo: show them as a carousel instead.
        // reply_carousel falls back to this same list if Meta refuses it.
        const allProductsWithImages =
          formattedRows.length >= 2 &&
          rowOffers.every((o) => !!o?.image_url) &&
          formattedRows.every((r) => r.id.startsWith('select_offer_'));
        if (allProductsWithImages) {
          const customer = await getCustomerByPhone(phone);
          const selectLabel = customer?.locale === 'en' ? 'Select' : 'Escolher';
          return executeTool(phone, 'reply_carousel', {
            body,
            fallback_list_button_text: buttonText,
            cards: formattedRows.map((r, i) => ({
              button_id: r.id,
              button_title: selectLabel,
              title: rowOffers[i]!.name,
              image_url: rowOffers[i]!.image_url,
              body_text: [`*${rowOffers[i]!.name}*`, r.description].filter(Boolean).join('\n').slice(0, 160),
            })),
          }, state);
        }
      }
      await sendWhatsAppList(phone, body, buttonText, formattedRows);
      state.replySent = true;
      return { ok: true, sent: 'list', count: formattedRows.length };
    }

    case 'reply_carousel': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      const cards = Array.isArray(input.cards) ? input.cards.slice(0, 10) : [];
      const fallbackBtn = await listButtonText(phone, input.fallback_list_button_text);
      if (!body || cards.length < 2) return { ok: false, error: 'body and at least 2 cards required' };

      const offersById = await getLastOffersById(phone);
      const offerNameById = new Map<number, string>([...offersById].map(([id, o]) => [id, o.name]));
      const cardIds = await canonicalOfferIds(phone, cards.map((c: any) => String(c.button_id || '').trim()));
      const isGenericLabel = (s: string) =>
        /^(select|order|choose|buy|pick|selecionar|encomendar|escolher|ver)$/i.test(s.trim());

      const resolvedCards = await Promise.all(
        cards.map(async (c: any, i: number) => {
          const buttonId = cardIds[i];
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
          const offer = offersById.get(Number(buttonId.match(/^select_offer_(\d+)$/)?.[1]));
          return {
            media: await resolveMediaTarget(trustedImageUrl(offer, c.image_url)),
            extraButton: await morePhotosButton(phone, offer),
            bodyText,
            cardBody: withProductName(bodyText, offer).slice(0, 160),
            buttonId,
            buttonTitle,
            displayTitle,
          };
        })
      );

      const allHaveMedia = resolvedCards.every((c) => !!c.media);
      if (allHaveMedia) {
        // Try with the "Mais fotos" buttons first; if Meta rejects a second card
        // button, resend without them before falling back to a list.
        const attempts = resolvedCards.some((c) => c.extraButton) ? [true, false] : [false];
        for (const withExtra of attempts) {
          try {
            await sendWhatsAppCarousel(
              phone,
              body,
              resolvedCards.map((c) => ({
                imageUrl: c.media!.link,
                mediaId: c.media!.id,
                bodyText: c.cardBody,
                buttonId: c.buttonId,
                buttonTitle: c.buttonTitle,
                ...(withExtra && c.extraButton ? { extraButton: c.extraButton } : {}),
              }))
            );
            state.replySent = true;
            return { ok: true, sent: 'carousel', count: resolvedCards.length };
          } catch {
            if (withExtra) logger.warn('[CAROUSEL] Meta rejected the Mais fotos button; resending without it');
            // Last attempt failed: fall through to images + interactive list.
          }
        }
      }

      for (const c of resolvedCards) {
        if (c.media?.id) {
          try {
            await sendWhatsAppImage(phone, c.media.id, c.cardBody);
          } catch {
            // Best-effort image preview before list fallback
          }
        }
      }

      const fallbackRows = resolvedCards.map((c) => ({
        id: c.buttonId,
        title: (() => {
          const offer = offersById.get(Number(c.buttonId.match(/(\d+)$/)?.[1]));
          return offer ? offerRowTitle(offer) : c.displayTitle;
        })(),
        description: c.bodyText.replace(/\n+/g, ' ').slice(0, 72),
      }));
      await sendWhatsAppList(phone, body, fallbackBtn, fallbackRows);
      state.replySent = true;
      return { ok: true, sent: 'list_fallback', count: fallbackRows.length };
    }

    case 'reply_location_request': {
      const body = normalizeWhatsAppText(String(input.body || '').trim());
      if (!body) return { ok: false, error: 'Empty body' };
      await sendWhatsAppLocationRequest(phone, body);
      await sessionService.countPinRequest(phone);
      state.replySent = true;
      return { ok: true, sent: 'location_request' };
    }

    // --- Backend Data & Action Tools ---
    case 'save_customer_profile': {
      const updates: Record<string, unknown> = {};
      const errors: string[] = [];
      const savedCustomer = await getCustomerByPhone(phone);

      // A name already on file (Claude re-sends it most turns) is not a change.
      const sameName =
        typeof input.name === 'string' &&
        savedCustomer?.registration_status === 'complete' &&
        input.name.trim().toLowerCase() === (savedCustomer.name ?? '').trim().toLowerCase();
      if (typeof input.name === 'string' && input.name.trim() && !sameName) {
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
      // The location pin comes first: it gives the real coordinates, and the
      // written address is then stored with it. The same address sent again
      // (e.g. alongside the NIF) without a new pin is not a change.
      const address = typeof input.address === 'string' ? input.address.trim() : '';
      const pin = address ? await sessionService.getSharedLocation(phone) : null;
      if (address && (pin || address.toLowerCase() !== savedCustomer?.address?.trim().toLowerCase())) {
        // After two requests the customer clearly can't send a pin (WhatsApp Web
        // doesn't show the button), so the written address is accepted alone.
        const pinStillNeeded = !pin && (await sessionService.getPinRequests(phone)) < 2;
        // With a pin the coordinates locate it; the text only has to be readable.
        const readable = address.length >= 4 && /\p{L}{3}/u.test(address);
        const check =
          pin || pinStillNeeded || !readable
            ? { valid: readable, reason: 'It is too short or has no street or place name.' }
            : await validationService.validateFreeText('address', address);
        if (pinStillNeeded) {
          errors.push(
            'Address NOT saved: the location pin comes first. Send reply_location_request now, saying the pin gives the driver the exact place and that you will ask for the written address right after.'
          );
        } else if (!check.valid) {
          errors.push(`Address NOT saved: ${check.reason || 'it does not look like a real address.'} Tell the customer why and ask for the street, number and neighbourhood.`);
        } else {
          updates.address = address;
          // No pin: the old coordinates would point somewhere else, so clear them.
          updates.address_lat = pin?.latitude ?? null;
          updates.address_lng = pin?.longitude ?? null;
        }
      }

      if (Object.keys(updates).length) {
        await updateCustomer(phone, updates);
        if ('address' in updates) {
          await Promise.all([sessionService.clearSharedLocation(phone), sessionService.clearPinRequests(phone)]);
        }
      }
      if (errors.length) {
        return { ok: false, saved: updates, errors, next: 'Only the fields in "saved" were saved. Never tell the customer that anything else was saved.' };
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
        await sessionService.clearVehiclePhotoExpected(phone);
        await vehicleService.selectNewestVehicle(phone);
      }
      return { ok: true, vin, decoded, saved: !!input.save };
    }

    case 'save_vehicle_manual': {
      // The model sometimes prefixes the keys (vehicle_make…), as in search_catalog.
      const make = String(input.make || input.vehicle_make || '').trim();
      const model = String(input.model || input.vehicle_model || '').trim();
      const year = String(input.year || input.vehicle_year || '').trim();
      const engineNumber = input.engine_number ? String(input.engine_number).trim() : null;

      const invalid = await checkVehicleDetails(make, model, year, engineNumber);
      if (invalid) {
        return {
          ok: false,
          error: `${invalid} The vehicle was NOT saved: tell the customer, ask them to confirm or correct it, and do NOT search parts until a vehicle is saved.`,
        };
      }

      // Same car already on file (e.g. the model called this twice): keep the one row.
      const same = (x: unknown, y: string) => String(x ?? '').trim().toLowerCase() === y.toLowerCase();
      const existing = (await getCustomerVehicles(phone)).find(
        (v) => same(v.make, make) && same(v.model, model) && same(v.year, year)
      );
      if (existing) {
        await vehicleService.selectVehicle(phone, existing.id);
        return { ok: true, alreadyOnFile: true, saved: { make, model, year } };
      }

      await saveVehicleSession(phone, {
        make,
        model,
        year,
        engine_number: engineNumber,
      });
      await sessionService.clearVehiclePhotoExpected(phone);
      await vehicleService.selectNewestVehicle(phone);
      return { ok: true, saved: { make, model, year, engine_number: engineNumber } };
    }

    case 'edit_vehicle': {
      const vehicleId = Number(input.vehicle_id);
      const vehicles = await getCustomerVehicles(phone);
      const vehicle = vehicles.find((v) => v.id === vehicleId);
      if (!vehicle) {
        const onFile = vehicles.map((v) => `${v.id} = ${v.make} ${v.model} ${v.year}`).join('; ');
        return { ok: false, error: `No vehicle ${input.vehicle_id} on file for this customer. Vehicles on file: ${onFile || 'none'}.` };
      }
      const label = `${vehicle.make} ${vehicle.model} ${vehicle.year}`;

      if (input.action === 'remove') {
        await deleteVehicle(phone, vehicle.id);
        return {
          ok: true,
          removed: label,
          vehiclesLeft: vehicles.length - 1,
          next: vehicles.length > 1 ? 'Confirm the removal.' : 'Confirm the removal; they have no vehicle now, so ask for one before searching parts.',
        };
      }
      if (input.action !== 'update') return { ok: false, error: 'action must be "update" or "remove".' };

      // A field left out keeps its saved value; an empty string clears the optional ones.
      const pick = (value: unknown, current: string | null): string | null =>
        value === undefined || value === null ? current : String(value).trim() || null;
      const make = pick(input.make, vehicle.make) ?? '';
      const model = pick(input.model, vehicle.model) ?? '';
      const year = pick(input.year, vehicle.year) ?? '';
      const engineNumber = pick(input.engine_number, vehicle.engine_number);
      const licensePlate = pick(input.license_plate, vehicle.license_plate)?.toUpperCase() ?? null;

      const same = (a: string | null, b: string | null) => (a ?? '').trim().toLowerCase() === (b ?? '').trim().toLowerCase();
      const identityChanged = !same(make, vehicle.make) || !same(model, vehicle.model) || !same(year, vehicle.year);
      if (!identityChanged && same(engineNumber, vehicle.engine_number) && same(licensePlate, vehicle.license_plate)) {
        return { ok: true, unchanged: true, vehicle: label };
      }

      const invalid = await checkVehicleDetails(make, model, year, engineNumber);
      if (invalid) return { ok: false, error: `${invalid} The vehicle was NOT changed: ask the customer to confirm or correct it.` };
      if (licensePlate && !validationService.isPlausibleLicensePlate(licensePlate)) {
        return { ok: false, error: `Invalid license plate format: ${licensePlate}. The vehicle was NOT changed.` };
      }

      const clearVin = identityChanged && !!vehicle.vin;
      await updateVehicleDetails(phone, vehicle.id, {
        make,
        model,
        year,
        engine_number: engineNumber,
        license_plate: licensePlate,
        clearVin,
      });
      // Results found for the old details may not fit the corrected car.
      if (identityChanged) await sessionService.clearSearchLeftovers(phone);
      return {
        ok: true,
        updated: { id: vehicle.id, make, model, year, engine_number: engineNumber, license_plate: licensePlate },
        previous: label,
        ...(clearVin ? { vinCleared: true } : {}),
        next: 'Confirm the change. If they were looking for a part, search again with the corrected vehicle.',
      };
    }

    case 'search_catalog': {
      let query = String(input.query || '').trim();
      // In a basket only the current part may be searched, so one list never
      // mixes parts. A query that matches no basket part (a synonym) is allowed.
      const activeBasket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
      if (activeBasket && activeBasket.remaining_parts.length > 1) {
        const exact = findBasketPartIndex(activeBasket, query);
        const index = exact >= 0 ? exact : matchBasketPartByName(activeBasket, query).index;
        if (index > 0) {
          return {
            ok: false,
            error: `Search one part at a time. The current basket part is "${activeBasket.remaining_parts[0]}" — search and show only that now; "${activeBasket.remaining_parts[index]}" comes later.`,
          };
        }
      }
      const choice = await resolveSearchVehicle(phone, input, state.tappedVehicleId ?? null);
      if (choice.error !== undefined) return { ok: false, error: choice.error };
      const vehicle = choice.vehicle;
      // Parts already picked for another car stay; the customer decides about them.
      const otherCarPicks = (activeBasket?.selected_items ?? []).filter((i) => i.vehicle_id && i.vehicle_id !== vehicle?.id);
      if (activeBasket && vehicle && activeBasket.vehicle?.id !== vehicle.id) {
        activeBasket.vehicle = { id: vehicle.id, make: vehicle.make, model: vehicle.model, year: vehicle.year };
        await setJSON(`ai_basket:${phone}`, activeBasket, SESSION_TTL);
        await syncBasketToConversation(phone, activeBasket);
      }
      state.searchedThisTurn = true;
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
      const searchedFor = {
        searchedForVehicle: vehicle ? vehicleLabel(vehicle) : null,
        ...(otherCarPicks.length
          ? { pickedForAnotherCar: otherCarPicks.map((i) => i.name), note: 'Ask once whether to keep the parts already picked for the other car.' }
          : {}),
      };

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
          image_urls: p.image_urls ?? [],
        }));
        const prevOffers =
          (await getJSON<typeof state.turnOffers>(`ai_last_offers:${phone}`)) ?? [];
        const mergedMap = new Map<number, (typeof state.turnOffers)[number]>();
        for (const item of prevOffers) mergedMap.set(item.offer_id, item);
        for (const item of mapped) mergedMap.set(item.offer_id, item);
        const mergedOffers = Array.from(mergedMap.values()).slice(-30);
        await setJSON(`ai_last_offers:${phone}`, mergedOffers, SESSION_TTL);
        await setJSON(`ai_last_offers_at:${phone}`, Date.now(), SESSION_TTL);
        await setJSON(`ai_last_shown:${phone}`, mapped.map((o) => o.offer_id), SESSION_TTL);

        const existingIds = new Set(state.turnOffers.map((o) => o.offer_id));
        for (const item of mapped) {
          if (!existingIds.has(item.offer_id)) {
            state.turnOffers.push(item);
            existingIds.add(item.offer_id);
          }
        }
        state.searchJustRan = true;
        return {
          ...searchedFor,
          inStockCount: mapped.length,
          // Claude gets photo_count, not the URL list (that stays in the offer cache).
          products: mapped.map(({ image_urls, ...o }) => ({
            ...o,
            photo_count: image_urls.length,
          })),
        };
      }

      const outOfStock = await findZeroQuantityProductMatch({
        part: query,
        vehicle,
        productType,
      });
      // Remembered so join_waitlist works on the next turn, when the
      // customer taps "Join waitlist" and Claude no longer has this id.
      if (outOfStock) {
        await setJSON(`ai_last_oos:${phone}`, { id: outOfStock.id, name: outOfStock.name, query }, SESSION_TTL);
      }
      return {
        ...searchedFor,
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
      const parts = toPartList(input.parts ?? input.part_names);
      if (parts.length < 2) {
        return { ok: false, error: 'At least 2 parts are required to start a multi-product basket.' };
      }
      const current = await getJSON<PendingBasket>(`ai_basket:${phone}`);
      if (current && current.selected_items.length > 0) {
        return {
          ok: false,
          error: `A basket with picks is already in progress (remaining: ${current.remaining_parts.join(', ') || 'none'}). Continue it; call cancel_basket first only if the customer replaced the whole request.`,
        };
      }
      const choice = await resolveSearchVehicle(phone, input, state.tappedVehicleId ?? null);
      if (choice.error !== undefined) return { ok: false, error: choice.error };
      const vehicle = choice.vehicle;
      const basket: PendingBasket = {
        part_type: normalizePartType(input.part_type),
        vehicle: vehicle ? { id: vehicle.id, make: vehicle.make, model: vehicle.model, year: vehicle.year } : null,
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
      return recordBasketPick(phone, offerId, input.part);
    }

    case 'basket_skip_item': {
      const basket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
      if (!basket) return { ok: false, error: 'No active multi-product basket.' };
      if (basket.remaining_parts.length === 0) {
        return { ok: false, error: 'No remaining parts to skip.' };
      }
      const index = findBasketPartIndex(basket, input.part);
      if (index < 0) {
        return {
          ok: false,
          error: `Part "${input.part}" is not in remaining_parts (${basket.remaining_parts.join(', ')}).`,
        };
      }
      return skipBasketPart(phone, basket, index);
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

      const duplicateOf = await findPendingStockDuplicate(phone, rawIds);
      if (duplicateOf) {
        return {
          ok: false,
          error: `Order ${duplicateOf} for exactly this selection is already waiting for stock confirmation. Do not create it again: tell the customer we are still confirming it with the supplier.`,
        };
      }

      const products: Product[] = [];
      for (const id of rawIds) {
        const p = await getProductById(id);
        if (!p) return { ok: false, error: `Product offer ${id} not found or inactive.` };
        // Basket picks were checked when picked, each for its own car.
        const wrongVehicle = basketOfferIds.has(id) ? null : await wrongVehicleError(phone, p);
        if (wrongVehicle) return { ok: false, error: wrongVehicle };
        products.push(p);
      }
      const orderVehicleId = (await vehicleService.getSelectedVehicle(phone))?.id ?? null;

      const orderNumber = await generateOrderNumber();
      const partType = normalizePartType(input.part_type) ?? basket?.part_type ?? null;
      const searchQuery = input.search_query ? String(input.search_query) : null;

      if (products.length === 1) {
        const pick = basket?.selected_items.find((i) => i.offer_id === products[0].id);
        await createOrder(orderNumber, phone, products[0], partType, searchQuery ?? pick?.part ?? null, null, pick?.vehicle_id ?? orderVehicleId);
      } else {
        const drafts: MultiItemDraft[] = products.map((p) => {
          const matchedBasketItem = basket?.selected_items.find((i) => i.offer_id === p.id);
          return {
            product: p,
            service: null,
            query: matchedBasketItem?.part ?? searchQuery ?? undefined,
            vehicleId: matchedBasketItem?.vehicle_id ?? orderVehicleId,
          };
        });
        await createMultiItemOrder(orderNumber, phone, drafts, partType);
      }

      if (basket) {
        await deleteKey(`ai_basket:${phone}`);
        await syncBasketToConversation(phone, null);
      }
      // The search results are used up once they become an order; left behind they
      // would keep deriving SELECTING for a customer whose order is already done.
      await sessionService.clearSearchLeftovers(phone);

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
      const [customer, vehicle] = await Promise.all([
        getCustomerByPhone(phone),
        vehicleService.getSelectedVehicle(phone),
      ]);

      const vehicleStr = vehicle ? [vehicle.make, vehicle.model, vehicle.year].filter(Boolean).join(' ') : 'N/A';

      const customerName = customer?.name || 'Cliente';

      await createAlert('supplier_inquiry', null, (m) => m.admin.supplierInquiryAlert(phone, query));
      await notifyAdminsWithTemplate(
        ({ admin: m }) => ({
          templateName: 'admin_general_alert',
          bodyParams: [m.alertTitles.supplierInquiry, `${customerName} (${phone})`, `${vehicleStr} · ${query} — ${details}`],
          fallbackText: m.supplierInquiry(customerName, phone, vehicleStr, query, details),
        }),
        `supplier inquiry from ${phone}`
      );
      const basket = await skipBasketPartFor(phone, query);
      return { ok: true, ...(basket ? { basket } : {}) };
    }

    case 'join_waitlist': {
      // An open order is waiting for this answer; only answer_pending_choice continues it.
      if ((await sessionService.getPendingWaitlistOffer(phone))?.orderItem) {
        return { ok: false, error: 'The waitlist question for an open order is pending. Call answer_pending_choice with "yes" or "no" instead.' };
      }
      const query = String(input.search_query || '');
      // Claude often no longer has the offer id when the customer taps
      // "Join waitlist" (it came from an earlier turn's search): fall back to
      // the last out-of-stock match search_catalog remembered.
      const lastOutOfStock = await getJSON<{ id: number; name: string; query: string }>(`ai_last_oos:${phone}`);
      let productId = Number(input.product_id);
      if (!Number.isInteger(productId) || productId <= 0) productId = lastOutOfStock?.id ?? 0;
      const waitlisted = productId > 0 ? await getProductById(productId) : null;
      if (!waitlisted) {
        return { ok: false, error: 'No out-of-stock offer to waitlist. Search the part first; pass outOfStockMatch.id as product_id.' };
      }
      await addToWaitlist(productId, phone);
      const basket = await skipBasketPartFor(phone, query || waitlisted?.name || '');
      return { ok: true, productId, ...(basket ? { basket } : {}) };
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
      const serviceQuestion = await sessionService.getPendingServiceOffer(phone);
      if (serviceQuestion?.orderNumber === orderNumber && serviceQuestion.queue.length) {
        return {
          ok: false,
          error: `The installation service question for ${serviceQuestion.queue[0].productName} is still open. Ask the customer to answer it first (pending_choice service_pick).`,
        };
      }
      // The proforma prints the customer's saved details, so they must be complete.
      const profile = await getCustomerByPhone(phone);
      const missing = [
        !profile?.customer_type && 'customer_type',
        !profile?.address && 'address',
        profile?.customer_type === 'company' && !profile?.nif && 'nif (required for a company)',
      ].filter(Boolean);
      if (missing.length) {
        return { ok: false, error: `Customer details incomplete: ${missing.join(', ')}. Ask for them and save with save_customer_profile first.` };
      }
      await productService.sendProformaAndAskPayment(phone, orderNumber);
      state.replySent = true;
      state.paymentStepSent = true;
      return { ok: true, orderNumber, messageAlreadySentToCustomer: true, next: PAYMENT_STEP_SENT_NOTE };
    }

    case 'select_payment_method': {
      const orderNumber = String(input.order_number || '').trim();
      const method = String(input.method || '').trim();
      if (!orderNumber || !method) return { ok: false, error: 'order_number and method are required.' };

      const order = await getOrderByNumber(orderNumber);
      if (!order || order.customer_phone !== phone) {
        return { ok: false, error: 'Order not found for this customer.' };
      }
      // Only while the order is waiting for a method (or for proof, so the
      // customer can still switch e.g. from bank to Multicaixa before paying).
      if (!['awaiting_payment_method', 'awaiting_bank_subtype', 'awaiting_payment_proof'].includes(order.status)) {
        return { ok: false, error: `Order ${orderNumber} is "${order.status}", so a payment method can't be chosen now.` };
      }
      const paymentMethod = await paymentService.resolvePaymentMethod(phone, method);
      if (!paymentMethod) {
        return { ok: false, error: 'method must be bank_transfer, bank_deposit, multicaixa or mobile_pos.' };
      }
      const amount = await getOrderAmount(orderNumber);
      await paymentService.confirmMethodAndSendInstructions(phone, orderNumber, amount, paymentMethod);
      state.replySent = true;
      state.paymentStepSent = true;
      return { ok: true, orderNumber, method, messageAlreadySentToCustomer: true, next: PAYMENT_STEP_SENT_NOTE };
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

    case 'send_product_photos': {
      const offerId = Number(String(input.offer_id ?? '').replace(/\D/g, ''));
      if (!Number.isInteger(offerId) || offerId <= 0) return { ok: false, error: 'offer_id from search_catalog is required.' };
      const result = await sendExtraProductPhotos(phone, offerId);
      if (!result.ok) return result;
      state.replySent = true;
      state.photosSent = true;
      return {
        ...result,
        messageAlreadySentToCustomer: true,
        next: `Now ask once whether they want this product: reply_buttons with id select_offer_${offerId} (no image — the photos were just sent).`,
      };
    }

    case 'answer_pending_choice': {
      const pending = await getPendingChoice(phone);
      if (!pending) return { ok: false, error: 'There is no pending choice to answer any more.' };

      const choice = input.choice;
      if (choice !== 'yes' && choice !== 'no' && choice !== 'option') {
        return { ok: false, error: 'choice must be "yes", "no" or "option".' };
      }
      const optionNumber = Number.isInteger(input.option_number) ? Number(input.option_number) : null;

      // A photo-read vehicle: "yes" keeps it, "no" removes exactly that row.
      // Nothing is sent to the customer here — Claude writes the next reply.
      if (pending.kind === 'vehicle_confirm') {
        if (choice === 'option') return { ok: false, error: 'For vehicle_confirm send choice "yes" or "no".' };
        await sessionService.clearPendingVehicleConfirm(phone);
        if (choice === 'yes') {
          return { ok: true, answered: 'vehicle_confirm', vehicleKept: true, next: 'Continue: ask which part they need (or go on with their request).' };
        }
        const removed = await deleteVehicle(phone, pending.offer.vehicleId);
        return {
          ok: true,
          answered: 'vehicle_confirm',
          vehicleRemoved: removed,
          next: 'Apologise briefly and ask for the correct vehicle with reply_buttons: VIN (id: vid_vin), Photo of Livrete (id: vid_doc), Manual entry (id: vid_manual).',
        };
      }

      const handled = await answerPendingChoice(phone, pending, choice, optionNumber);
      if (!handled) {
        return {
          ok: false,
          error:
            pending.kind === 'alternative_pick'
              ? `For alternative_pick send choice "option" with option_number 1-${pending.options.length + (pending.offer.itemId !== undefined ? 1 : 0)}${pending.offer.itemId !== undefined ? ', or "no" to skip' : ' (this list has no skip row)'}.`
              : `For ${pending.kind} send choice "yes" or "no".`,
        };
      }
      state.replySent = true;
      return { ok: true, answered: pending.kind, messageAlreadySentToCustomer: true };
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
  input: string
): Promise<boolean> {
  let userContent = input;
  if (!(await getAiSettings()).enabled) return false;
  if (!(await isAiBudgetAvailable())) {
    logger.warn(`[SALES AGENT] Monthly AI budget reached; falling back for ${phone}`);
    return false;
  }

  // Read by the catch below: an error after a reply was sent is not "unanswered".
  let turnState: { replySent: boolean } | null = null;
  try {
    // A tapped product inside a basket is unambiguous, so code records it
    // before Claude runs (Claude kept filing picks under the wrong part or
    // not at all) and tells Claude the result. Installation services are not
    // offered here: the system asks per part once stock is confirmed.
    const pickedOffer = userContent.match(/^\[SELECTED_OFFER_ID: (\d+)\]/);
    if (pickedOffer) {
      const basket = await getJSON<PendingBasket>(`ai_basket:${phone}`);
      if (basket) {
        const pick = await recordBasketPick(phone, Number(pickedOffer[1]));
        logger.info(`[BASKET] ${phone} tap offer ${pickedOffer[1]} → ${JSON.stringify(pick).slice(0, 300)}`);
        if (pick.ok) {
          userContent +=
            `\n[SYSTEM NOTE — not from the customer: this pick is already recorded in the basket: ${JSON.stringify(pick)}. ` +
            `Do NOT call basket_select_item for it. ${pick.readyToOrder ? 'Every part is resolved: create_order is next.' : 'Continue with nextPart.'}]`;
        }
      }
    }

    // A "📷 Mais fotos" tap is unambiguous too: code sends the extra photos
    // itself (Claude sometimes skipped send_product_photos and just re-asked,
    // re-showing the main photo) and Claude only writes the follow-up question.
    let photosSentByCode = false;
    const photosTap = userContent.match(/\[tap_id: more_photos_(\d+)\]/);
    if (photosTap) {
      const offerId = Number(photosTap[1]);
      const result = await sendExtraProductPhotos(phone, offerId);
      photosSentByCode = result.ok;
      userContent += result.ok
        ? `\n[SYSTEM NOTE — not from the customer: the system has ALREADY sent ${result.sent} extra photo(s) of offer ${offerId}. Do NOT call send_product_photos. Ask once, with reply_buttons (id select_offer_${offerId}), whether they want this product.]`
        : `\n[SYSTEM NOTE — not from the customer: no extra photos could be sent for offer ${offerId} (${'error' in result ? result.error : 'unknown'}). Do NOT call send_product_photos.]`;
    }

    // A tapped vehicle row selects that car for every search from here on.
    const tappedVehicleId = Number(userContent.match(/\[tap_id: select_vehicle_(\d+)\]/)?.[1]) || null;
    const tappedVehicle = tappedVehicleId ? (await getCustomerVehicles(phone)).find((v) => v.id === tappedVehicleId) : undefined;
    if (tappedVehicle) {
      await vehicleService.selectVehicle(phone, tappedVehicle.id);
      userContent += `\n[SYSTEM NOTE — not from the customer: ${vehicleLabel(tappedVehicle)} is now the selected vehicle; products shown before for another car are no longer valid. Search again for this car if they were looking for a part.]`;
    }

    const [context, historyRows] = await Promise.all([
      buildStateContext(phone),
      getRecentMessagesByPhone(phone, 45),
    ]);
    let activeState: ConversationState = context.state;
    let hasPendingChoice = context.hasPendingChoice;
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

    // Last thing the model reads before replying; only in this request, never stored.
    const latestUserMsg = messages[messages.length - 1];
    if (typeof latestUserMsg.content === 'string') {
      latestUserMsg.content += `\n${languageNote(context.locale)}`;
    }

    const { model } = await getAiSettings();
    const MAX_ROUNDS = 6;
    const state = {
      replySent: false,
      orderCreated: false,
      searchJustRan: false,
      searchedThisTurn: false,
      tappedVehicleId: tappedVehicle?.id ?? null,
      photosSent: photosSentByCode,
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
        image_urls?: string[];
      }>,
    };

    turnState = state;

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
        tools: getToolsForState(activeState, hasPendingChoice, pickedOffer !== null),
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
          logger.info(
            `[TOOL] ${phone} ${toolCall.name} ${JSON.stringify(toolCall.input).slice(0, 300)} → ${JSON.stringify(result).slice(0, 300)}`
          );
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
        hasPendingChoice = refreshed.hasPendingChoice;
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

        // In a basket, show only the offers for the current part.
        const basketNow = await getJSON<PendingBasket>(`ai_basket:${phone}`);
        if (basketNow && basketNow.remaining_parts.length > 0) {
          const current = { ...basketNow, remaining_parts: [basketNow.remaining_parts[0]] };
          const forCurrent = lastOffers.filter((o) => matchBasketPartByName(current, o.name).index === 0);
          if (forCurrent.length > 0) lastOffers.splice(0, lastOffers.length, ...forCurrent);
        }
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
        const hasFakeBrackets = /\[[^\]]+[|/][^\]]+\]/.test(replyText) || internalTagError(replyText) !== null;
        const hasUnsearchedOutOfStock = !state.searchedThisTurn && OUT_OF_STOCK_TEXT.test(replyText);
        // Only a false claim that an order exists, while the customer is still
        // choosing. Words like "payment method" or "individual or company" are
        // fine in an explanation ("how does it work?") and must not trip this.
        const hasFakeOrder =
          !state.orderCreated &&
          (activeState === 'SEARCHING' || activeState === 'SELECTING') &&
          /\b(creating your order|placing (the|your) order|order has been created|your order (is|was|has been) (created|placed)|a criar (o teu|a tua) (pedido|encomenda)|(pedido|encomenda) (foi )?criad[oa])\b/i.test(
            replyText
          );
        if ((hasFakeBrackets || hasFakeOrder || hasUnsearchedOutOfStock) && round < MAX_ROUNDS - 1) {
          const reason = hasUnsearchedOutOfStock ? 'out-of-stock without search' : hasFakeOrder ? 'fake order claim' : 'markers or internal tags';
          logger.info(`[AGENT CORRECTION] ${phone} round=${round} reason=${reason} text="${replyText.slice(0, 160)}"`);
          messages.push(
            { role: 'assistant', content: response.content },
            {
              role: 'user',
              content: hasUnsearchedOutOfStock
                ? `SYSTEM CORRECTION: ${NO_SEARCH_ERROR}`
                : 'SYSTEM CORRECTION: Do NOT output raw text with markers like [list: …], [A / B], internal tags, or unexecuted order/payment promises. Call the proper tool (reply_list, reply_buttons, create_order) right now.',
            }
          );
          continue;
        }
        // Last resort: never show markers or internal tags to the customer.
        const cleanText = replyText
          .replace(/\s*\[(list|carousel|template)\s*:[^\]]*\]/gi, '')
          .replace(/\s*\[(SELECTED_OFFER_ID|tap_id|SYSTEM)[^\]]*\]/gi, '')
          .trim();
        if (!cleanText) return false;
        await sendWhatsAppMessage(phone, cleanText);
        return true;
      }
      return false;
    }

    return state.replySent;
  } catch (err) {
    logger.error(`[SALES AGENT] Error handling message for ${phone}`, err);
    return turnState?.replySent ?? false;
  }
}
