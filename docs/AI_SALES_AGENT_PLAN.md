# Xico Peças — Pure Claude AI Sales Agent + Structured WhatsApp UI Plan

> **Status:** **Current design.** Implemented and confirmed as the only path on 2026-12-22 (agent-only; the step-by-step pipeline and the "Guided AI" alternative were dropped and their code deleted).  
> **Date:** 2026-12-18, updated 2026-12-22  
> **Branch:** `feat/phase1-acceptance-changes`  
> **Goal:** Satisfy the client's Phase 1 Acceptance requirement for a **true Claude AI-driven sales assistant** (§4.1–§4.3) while keeping the **clean WhatsApp interactive formatting** (buttons, lists, location requests, Proforma PDFs) and **strict business rules** of `whatsapp.controller.ts`.

---

## 0. Changes Since the 2026-12-18 Plan (as built)

* **No deterministic fallback any more.** `processMessageFlow`'s step pipeline was deleted (2026-12-22). When the agent can't answer (AI switched off, monthly budget used up, or an API error), `handleAgentUnavailable` in `whatsapp.controller.ts` sends the customer one "our team will reply shortly" notice and pushes every admin the reason — at most once per hour per customer.
* **AI controls live in the admin panel**, not env vars: on/off, model (`claude-haiku-5-5` | `claude-sonnet-5-5`), monthly budget and alert thresholds are the single-row `ai_settings` table (`aiSettings.service.ts`), edited under AI Usage → Settings. `AI_*` env vars only seed that row on first boot.
* **Post-order choices go through the agent.** When the system has sent buttons/lists for an existing order (alternative pick, alternatives-or-waitlist, waitlist opt-in, restock re-order), the snapshot carries `pending_choice` and Claude gets the `answer_pending_choice` tool, which hands the answer to the existing `product.service` handler.
* **The agent owns the order details form.** `startOrderProfileCapture` only moves the order to `awaiting_customer_details` and sends the first question; the agent collects type/NIF/address with `save_customer_profile`. A shared location pin is kept 30 min and saved as `address_lat`/`address_lng` with the address. `send_proforma_and_payment_options` refuses until type, address and (company) NIF are on file.
* **Removed:** the `agent:replay` script and `WHATSAPP_DRY_RUN` mode; the humanize rewrite (now a pass-through) and its persona prompt.

---

## 1. Why This Architecture
* **Problem with rigid pipeline + AI fallback only:** Keeping `processMessageFlow` as the primary router contradicts the client's acceptance document (§4.1), because off-script messages or combined vehicle+part requests at button steps still hit canned *"Não percebi"* responses.
* **Problem with plain-text-only AI:** Routing to Claude with only `sendWhatsAppMessage` produces long text walls, loses WhatsApp quick-reply buttons/lists, and can drift from the business sequence or switch languages.
* **Solution:** **Claude AI drives 100% of the customer conversation**, backed by:
  1. **Structured WhatsApp UI tools** (`reply_buttons`, `reply_list`, `reply_location_request`, `reply_text`) so the customer experience looks and feels just as clean as the structured flow.
  2. **A live State Snapshot + Business Playbook** injected on every turn so Claude knows the exact customer/vehicle/order state and follows the Rede Peças sales sequence.
  3. **Deterministic backend tools** for all DB reads/writes, validations, NHTSA VIN decoding, orders, Proforma PDFs, and admin alerts.

---

## 2. Request Lifecycle (Pre-AI Guards → Claude AI → Team Notice)

```text
Inbound Meta Webhook (POST /v1/webhook/whatsapp)
  ├─ 1. HMAC signature check + immediate 200 + dedupe (claimInboundMessage) + runSerialized(phone)
  ├─ 2. Admin short-circuit (getAdminByPhone) → deterministic admin buttons only
  ├─ 3. Customer lookup/create + persist inbound message to PostgreSQL (`conversations` + `messages`)
  ├─ 4. Inactive customer check (`customers.active === false`) → block + admin alert
  ├─ 5. Deterministic button/media fast-paths:
  │     ├─ `order_status_<number>` → orderStatusService.processOrderStatusButton
  │     ├─ `lang_switch` (🌐) → customerService.switchLanguage (toggles pt ⇄ en in DB)
  │     ├─ shared location pin → kept 30 min (saveSharedLocation), then passed to the agent as text
  │     └─ `image` / `document` media → Claude Vision (payment proof if awaiting proof, else vehicle doc)
  └─ 6. Claude AI Sales Agent (`handleInboundWithSalesAgent`)
        └─ If it can't answer — AI switched off in ai_settings, monthly budget reached
           (`isAiBudgetAvailable() === false`), or an Anthropic API error — handleAgentUnavailable
           sends the customer one "team will reply" notice and alerts admins (once per hour per customer).
```

---

## 3. Structured WhatsApp UI Tools (Replacing Plain-Text Walls)

Instead of Claude only returning raw text (which turned product lists into Markdown tables), Claude will reply by calling one of **4 WhatsApp UI tools** (wired to `whatsapp.service.ts` with Meta's character-limit clamping):

| Tool | Parameters | WhatsApp Output | When Claude Uses It |
|---|---|---|---|
| `reply_text` | `body` | Plain text message | Answering questions, clarifications, off-topic redirects, confirmations |
| `reply_buttons` | `body`, `buttons` (1–3 items: `{ id, title }` ≤ 20 chars) | Quick-reply buttons | Vehicle ID options (VIN / Photo / Manual), Sim/Não confirmation, Payment methods |
| `reply_list` | `body`, `button_text` (≤ 20 chars), `rows` (1–10 items: `{ id, title ≤ 24, description ≤ 72 }`) | Interactive list message | Main Menu, Part Type (OEM/Aftermarket/New/Second Hand), Search Results fallback (when no images or carousel fails), Vehicle Picker |
| `reply_carousel` | `body`, `cards` (2–10 items: `{ image_url, body_text, button_id, button_title ≤ 20 }`) | Interactive Media Card Carousel (`type: "carousel"`) | Presenting 2+ products/services that have `image_url`; **automatically falls back to `reply_list`** if images are missing, URLs are unreachable, or Meta rejects the carousel |
| `reply_location_request` | `body` | Native WhatsApp 📍 location pin request | Asking for delivery address during order profile capture |

* **Rule:** Every turn must call at least one reply tool. If Claude finishes with plain text and didn't call a reply tool, the orchestrator sends that text via `sendWhatsAppMessage` as a safety net (with Markdown tables stripped/avoided).
* **Button/List IDs:** Interactive taps send the tapped `title` + `buttonReplyId`/`listRowId` to Claude as structured context (e.g. `[Tapped button: id="part_type_oem", title="OEM"]`), so Claude handles both **button taps** and **free-text replies** seamlessly.

---

## 4. Live State Snapshot + Business Playbook

On every customer turn, we pass two system blocks to Claude:
1. **Cached System Prompt (`cache_control: { type: 'ephemeral' }`):**
   * **Sales-Only Persona:** Xico Peças — Rede Peças automotive commercial assistant in Angola (parts, accessories, lubricants, automotive services, vehicle ID, quotations, orders). Politely declines unrelated topics and steers back to auto parts/services.
   * **Zero Hallucination:** Strictly forbidden from inventing prices (AOA), stock, delivery times, compatibility, suppliers, or order statuses. Must always read from tools.
   * **Formatting:** Concise WhatsApp messages, polite Angolan Portuguese ("tu", never Brazilian slang), **never** Markdown tables.
   * **Business Playbook (Step-by-Step Sequence):**
     1. **Greeting / Main Menu:** When profile + vehicle are complete and the user greets, send the Main Menu via `reply_list` (Search parts / Order status / Add vehicle / 🌐 Switch language).
     2. **Profile Registration:** If `registration_status !== 'complete'`, ask for name → `save_customer_profile`.
     3. **Vehicle Identification:**
        * If the customer has no confirmed vehicle (or asks to add another):
          * If they already provided VIN or make/model/year in their message (e.g. *"water pump for a 2018 Land Cruiser VXR"*), immediately call `identify_vehicle_by_vin` or `save_vehicle_manual` (checking for inconsistencies/implausible years and confirming if needed), **then** proceed straight to Part Type / Search without forcing them back through the menu.
          * Otherwise, send the 3-option `reply_buttons` (VIN / Photo / Manual).
        * If the customer has 2+ vehicles and hasn't specified which one, ask via `reply_list`.
     4. **Part Type & Catalog Search:**
        * Offer Part Type via `reply_list` (OEM / Aftermarket / New / Second Hand / Any) unless already specified → call `search_catalog` (and `search_services` if relevant) → present up to 3 in-stock results via `reply_list` (reference, brand, AOA price, delivery time).
     5. **No Stock / Not Found:**
        * If `outOfStockMatch` exists → offer `join_waitlist` via `reply_buttons` (Sim / Não).
        * If nothing matches → offer to check with suppliers via `reply_buttons`; on acceptance call `submit_supplier_inquiry` (alerts all admins on WhatsApp + `admin_alerts`).
     6. **Order Creation & Admin Stock Confirmation:**
        * Once customer selects item(s), call `create_order` → creates order (`awaiting_stock_confirmation`) and notifies admins.
     7. **Order Profile & Proforma PDF:**
        * When an order is `awaiting_customer_details`, collect `customer_type` (`individual`/`company`), `nif`, and delivery address (using `reply_location_request`) → call `send_proforma_and_payment_options` (generates & sends Proforma PDF).
     8. **Payment:**
        * Present payment methods via `reply_buttons` (Bank / Multicaixa Express / Mobile POS) → on choice call `select_payment_method` → instruct customer to send payment proof photo/PDF.
     9. **Off-Script Questions Mid-Flow:**
        * Answer delivery, pricing, OEM vs. Aftermarket, compatibility, or order-status questions truthfully using tools/platform facts, then re-present the active step's prompt/buttons so the customer never gets stuck.

2. **Dynamic Per-Turn State Snapshot (uncached, ~150 tokens):**
   * `locked_locale`: `'pt'` or `'en'` (from `customers.locale` — **Claude is forbidden from switching languages on its own**; language only changes via the 🌐 `lang_switch` button).
   * `customer`: `{ name, registration_status, customer_type, nif, address }`.
   * `vehicles`: confirmed vehicles on file.
   * `active_orders`: latest pending/recent orders and their `status`.

---

## 5. Deterministic Data & Action Tools (16 Tools, plus the 5 UI tools above)

All existing validations (`isPlausibleName`, `isPlausibleNif`, `validateFreeText`, `isPlausibleYear`, `isPlausibleEngineNumber`, `isValidVinChecksum`) remain enforced inside the tools. Each turn Claude only receives the tools allowed for the conversation state (`STATE_ALLOWED_TOOLS` in `salesAgent.service.ts`, states derived from the customer, vehicles, orders and basket: ONBOARDING, SEARCHING, SELECTING, AWAITING_STOCK, UNAVAILABLE, AWAITING_PAYMENT, VERIFYING, CONFIRMED, WAITLISTED):
1. `save_customer_profile` (name, customer_type, nif, address — stores a recently shared pin's coordinates with the address)
2. `identify_vehicle_by_vin` (NHTSA decode + save)
3. `save_vehicle_manual` (make, model, year, engine_number + inconsistency/plausibility validation)
4. `search_catalog` (in-stock + out-of-stock search with vehicle-fit check)
5. `search_services` (add-on services by `service_category`)
6. `start_basket` / 7. `basket_select_item` / 8. `basket_skip_item` / 9. `cancel_basket` (one-part-at-a-time multi-product basket, kept in `ai_basket:<phone>` and the conversation's `state_data`)
10. `create_order` (single or multi-item basket + admin WhatsApp stock-confirmation alert)
11. `submit_supplier_inquiry` (admin WhatsApp push + `admin_alerts`)
12. `join_waitlist` (records `waitlist_requests`)
13. `send_proforma_and_payment_options` (generates & sends Proforma PDF; refuses until the customer's details are complete)
14. `select_payment_method` (records method + sends payment instructions)
15. `get_order_status` (real-time order status lookup)
16. `answer_pending_choice` (only offered while `pending_choice` is set: passes the customer's answer to a system-sent post-order list/buttons to the existing handler)

*(Note: `set_language` tool is intentionally omitted so Claude cannot change language mid-conversation; only the 🌐 `lang_switch` button toggles `customers.locale`.)*

---

## 6. Cost Control (USD 30/Month) & Persistence
* **Model:** read per call from `ai_settings` (`claude-haiku-5-5` by default, `claude-sonnet-5-5` selectable), thinking off, prompt caching on the system prompt and tool schemas + a 45-message DB context window (`getRecentMessagesByPhone`).
* **Budget enforcement:** `isAiBudgetAvailable()` checked before every turn and every round; `recordAiUsage()` logs tokens & USD cost to `ai_usage_logs` and sends admin alerts at the configured thresholds (80%/90%/100% by default). When the budget is reached the customer gets the "team will reply" notice and admins are alerted (see §0) — there is no deterministic fallback.
* **Conversation storage:** All inbound/outbound messages (including button/list titles) continue to be persisted user-wise in `conversations` and `messages` for Phase 2 admin history viewing.

---

## 7. Acceptance Test Scenarios (Before Committing Workstream B)
1. **Happy Path (PT):** New customer `"Olá"` → structured welcome / name → Vehicle ID buttons → Part Type list → Search Results list → Order created → Admin confirms stock → Location pin + NIF → Proforma PDF → Payment method buttons → Proof Vision → Final Invoice.
2. **Combined Vehicle + Part on Turn 1:** *"Preciso de bomba de água para Land Cruiser 2018"* → vehicle extracted & saved + Part Type / Search without *"Não percebi"*.
3. **Mid-Flow Question + Recovery:** Customer asks *"Qual é a diferença entre OEM e Aftermarket?"* during Part Type selection → Claude answers in PT and re-sends the Part Type list.
4. **Inconsistent Vehicle Detection:** Customer has a Toyota Hilux 2015 and mentions *"Corolla 2022"* (or an invalid year like `1890`) → Claude detects inconsistency and asks to confirm.
5. **Out-of-Stock / Not Found:** Triggers waitlist opt-in or `submit_supplier_inquiry` (verifying admin WhatsApp alert).
6. **Language Lock:** Customer says `"Hi"` or `"ok"` → bot stays in Angolan Portuguese; only 🌐 `lang_switch` switches to English.
7. **AI Unavailable:** Switch AI off (or set a tiny budget) in admin panel → AI Usage → Settings → the customer gets one "team will reply" notice, admins get an alert naming the reason, and further messages within the hour get no reply.

---

## 8. Admin WhatsApp Utility & Auth Templates (No 24h Window Dependency)

All proactive admin WhatsApp notifications currently use free-form messages, which Meta rejects (`131047`) if the admin hasn't messaged the bot within 24 hours. We will add `sendWhatsAppTemplate` in `whatsapp.service.ts` and route proactive admin pushes through **5 consolidated Meta templates** (while keeping direct acknowledgements to admin button taps as free-form replies inside the opened 24h window):

| Template Name | Category | Format | Covers |
|---|---|---|---|
| `admin_stock_confirmation` | Utility | Quick-Reply Buttons (`Confirm` / `Unavailable`) | Initial stock confirmation requests (single & basket) + 5-min admin reminders |
| `admin_payment_proof_review` | Utility | Media Header (Image/PDF) + Quick-Reply Buttons (`Approve` / `Reject`) | Payment proof received notifications |
| `admin_general_alert` | Utility | Text (`{{1}}` title, `{{2}}` subject, `{{3}}` details) | In-person Mobile POS payment requested, customer order-status request, supplier inquiry (text), inactive customer attempt, AI budget alerts (80%/90%/100%) |
| `admin_supplier_inquiry_media` | Utility | Image Header + Text | Supplier inquiry when customer attaches a part photo |
| `admin_password_reset_otp` | Authentication | Copy-Code Button | Admin forgot-password 6-digit OTP |

*Note: If a template is not yet approved/configured (e.g. local dev with Meta test number), `sendWhatsAppTemplate` can log a warning and optionally fall back to `sendWhatsAppMessage` when `NODE_ENV !== 'production'`.*

---

## 9. Product & Service Carousel with Interactive List Fallback

* **When presenting search results (`search_catalog` / `search_services`):**
  * **2+ items with `image_url`:** Send an interactive **Media Card Carousel** (`reply_carousel` — each card displays the product/service image, name/SKU/price/delivery summary, and a quick-reply selection button).
  * **1 item with `image_url`:** Send **Interactive Reply Buttons with an Image Header** (`reply_buttons` with media header).
  * **Automatic Fallback to `reply_list`:** If any item lacks `image_url`, if `APP_URL` is not public HTTPS (and media upload fails), or if the Meta Carousel API returns an error, automatically fall back to the existing `reply_list` interactive list so the customer always receives results without failure.
* **Several photos per item (2026-12-23):** products and services carry an ordered `images` list of image-library names (see CLAUDE.md, *Catalog images*). The card/header shows photo 1 (`image_url`, derived). An item with 2+ photos gets a second quick-reply **"📷 Mais fotos" / "📷 More photos"** (`more_photos_<offer_id>`); if Meta rejects a second card button the carousel is resent without it. The tap, or a typed request such as "mostra mais fotos", calls `send_product_photos` (allowed in every state): it sends photos 2…n only, then the agent asks about ordering in a plain text/buttons message with no image header and no repeat button.

---

## 10. Log-Review Fixes Included in Implementation

*(Historical, 2026-12-18. Items 2 and 4 referred to the old step pipeline, which no longer exists; `humanize` in item 5 is now a pass-through.)*

1. **Name extraction:** `save_customer_profile` extracts only the customer's actual name (e.g. `"My Name Is Vivek Makwana"` → `"Vivek Makwana"`, never `"My"`).
2. **No double `welcomeBack` before AI:** Under `AI_SALES_AGENT_ENABLED=true`, `freshSession` does not send a separate `welcomeBack` before `salesAgent` runs.
3. **`approved` order status clarity:** System prompt explicitly instructs Claude that `status: 'approved'` means **payment is already confirmed** — never ask for payment or arrange a TPA payment visit for an approved order.
4. **No `ORDER_STATUS_PATTERN` hijacking:** Bypass regex `ORDER_STATUS_PATTERN` when `salesAgent` is active so follow-up questions containing `"order status"` are answered naturally instead of triggering duplicate admin alerts.
5. **WhatsApp formatting & English `humanize`:** Enforce single-asterisk `*bold*` (never `**double**`), and allow `"Peças"` / `"Rede Peças"` in `humanize.service.ts`'s English-output check.

---

## 11. Remaining Phase 1 Checks (2026-12-23)

- [ ] **Installation service add-on: phone test** (committed 563ba94): single product + service, basket + services, and "Só a peça" / "Part only". Confirm the service price shows in the order total, the proforma PDF, the admin stock-confirmation message and the admin panel order view.
- [ ] **Meta templates** created and approved in `en`: `admin_stock_confirmation`, `admin_payment_proof_review`, `admin_general_alert`, `admin_password_reset_otp` (§8). The code is already wired, with a free-form fallback.
- [ ] **`WHATSAPP_BUSINESS_ACCOUNT_ID` / token permission**: Meta rejects the current value, so templates cannot be listed.
- [ ] **§7 acceptance scenarios** run in Portuguese.
- [ ] **Client demo.**
- [x] **Proforma PDF page break** for orders with 8+ items: proforma and invoice tables break across pages with a repeated header (9c3248e).
- [x] **Agent tool to edit an existing vehicle**: `edit_vehicle` updates a vehicle on file (same validation as `save_vehicle_manual`; clears the VIN when make/model/year change) or removes it. Needs a phone test.
- [x] **Tighter product search**: "air filter" no longer returns the cabin filter; rows naming the exact part win when any exist (abbafea). Needs a phone test.
- [ ] **Catalog image library: phone + admin test** (branch `feat/catalog-image-library`): bulk upload, sheet `images` column (products and services), missing-names warning, admin gallery (reorder/remove/add), carousel + "📷 Mais fotos". See TEST_DATA_PHASE1.md section E.
- [ ] **Railway Volume**: attach a volume to rede-pecas-api and set `STORAGE_DIR` to its mount path before relying on uploaded images in production (a redeploy wipes the container disk).
- [x] **Admin alerts feed**: built 2026-12-24 — a bell in the admin header (unread badge, list, mark read / mark all read, link to the order) polling `GET /v1/admin/alerts`. Needs a panel test.

*Out of scope:* the Vendus invoicing integration (Workstream E) was dropped on 2026-12-23. The PDFKit final invoice stays the only implementation.
