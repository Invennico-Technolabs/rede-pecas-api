# Rede Peças — Phase 1 AI Sales Assistant & Acceptance Implementation Plan

> **Status:** Draft for Review  
> **Date:** 2026-12-16  
> **Backup Branches (from `development`):**
> - `rede-pecas-api`: `backup/hybrid-approach-chatbot`
> - `rede-pecas-admin`: `backup/hybrid-approach-chatbot`
>
> **Implementation Branches (from `development`):**
> - `rede-pecas-api`: `feat/phase1-acceptance-changes`
> - `rede-pecas-admin`: `feat/phase1-acceptance-changes`

---

## 1. Scope Overview: Phase 1 vs. Phase 2

### Included in Phase 1 (This Plan)
1. **Administrative Panel (`rede-pecas-admin` + `rede-pecas-api`):**
   - Supplier Contact column in relevant supplier/product records.
   - Supplier Address column in relevant supplier/product records.
   - Direct image upload (computer file picker, preview, replace/update) for **Products** and **Services** (replacing manual URL entry).
   - Reposition **Edit** action button to the **beginning of each table row** (fixed/sticky Actions column) on Products, Services, and other wide tables.
2. **Xico Peças — Claude AI Sales Team Bot (WhatsApp):**
   - Replace the rigid predefined conversation steps with a **Claude AI-driven sales conversation** while preserving **all existing business rules, validations, and order/payment flows**.
   - Strict **Sales Team Bot** guardrails (focused exclusively on Rede Peças auto parts, accessories, lubricants, services, vehicle identification, quotations, and orders — never a general-purpose chatbot, never inventing prices/stock/compatibility).
   - **User-wise conversation storage in PostgreSQL** (persisted per customer phone so Claude has context and Phase 2 can display it in the admin panel).
   - **USD 30/month AI usage & cost control** (token/cost logging, configurable monthly limit, approaching-limit alerts, hard cutoff to prevent unauthorized charges, and usage reporting).
3. **Order Management & Notifications (Phase 1 Scope):**
   - Incoming WhatsApp requests registered in the admin panel, trackable by status, confirmable/rejectable via WhatsApp or admin panel.
   - **Admin-only** WhatsApp alerts (existing behavior: stock confirmation, payment proof approve/reject, in-person payment, supplier inquiry).
4. **Invoicing Software Integration:**
   - Contact the alternative invoicing provider, obtain API documentation, implement, test, and demonstrate the agreed invoicing workflow.
   - https://rede-pecas.vendus.co.ao/app/users/api/

### Explicitly Excluded from Phase 1 (Deferred to Phase 2)
1. **Multi-user team access & role management** for the admin panel.
2. **Xico Peças full human handover** (live operator takeover).
3. **Forwarding & human handover enhancements:** keeping the current admin-alert behavior in Phase 1; forwarding supplier-confirmation requests to a broader human team and transferring live conversations to a human operator with history preserved move to **Phase 2**.
4. **Team-wide WhatsApp notifications:** only the admin receives WhatsApp notifications in Phase 1; broader team notifications move to **Phase 2**.
5. **Conversation history UI in the admin panel:** the panel viewer moves to **Phase 2** *(however, user-wise conversation history **will be stored in the DB in Phase 1** so Phase 2 can read it directly)*.

---

## 2. Workstream A — Admin Panel & Supporting APIs

### A1. Supplier Contact & Supplier Address Columns
- **`rede-pecas-api`:**
  - Add `address TEXT` column to `suppliers` in `db/schema.sql` (and update `db/seed.sql` / `db/schema.dbml`).
  - Update `supplier.model.ts`, `product.model.ts`, and inventory import/export to store and return `supplier_phone` and `supplier_address` (using `s.address`, falling back to `s.province` if `address` is null).
- **`rede-pecas-admin`:**
  - Display **Supplier Contact** (`supplier_phone`) and **Supplier Address** (`supplier_address`) columns in the Suppliers and Products tables (and Service Providers contact/address in Services where applicable).

### A2. Direct Image Upload for Products & Services
- **Proposed Technical Specification (to confirm with client per §3.2):**
  - **Supported formats:** JPEG (`.jpg`/`.jpeg`), PNG (`.png`), WebP (`.webp`) — validated by both MIME type and file magic bytes.
  - **Upload size limit:** `5 MB` max per image.
  - **Storage solution:** Local disk storage under `storage/catalog/products/` and `storage/catalog/services/` (backed by a persistent volume in Railway, or S3/Cloudflare R2 if preferred for multi-instance/ephemeral deploys), served via `GET /v1/media/catalog/:type/:filename`.
- **`rede-pecas-api`:**
  - Add `image_url TEXT` to `services` in `db/schema.sql` (plus `db/seed.sql` / `db/schema.dbml`).
  - Add `POST /v1/admin/products/:id/image` and `POST /v1/admin/services/:id/image` using `multer` (`memoryStorage`, 5 MB limit) to save/replace the image and update `image_url`.
  - Ensure `GET /products` and `GET /services` return `image_url`.
- **`rede-pecas-admin`:**
  - Replace the manual `image_url` text input with a direct file upload control (computer file picker), live image preview before/after saving, ability to replace/update existing images, and thumbnail rendering wherever products/services are shown.

### A3. Edit Button Positioning (`rede-pecas-admin`)
- Move the **Edit** action button to the **first column** (sticky/fixed left `Actions` column) in Products, Services, and other wide data tables so administrators can edit rows immediately without horizontal scrolling.

---

## 3. Workstream B — Xico Peças: Claude AI Sales Team Bot

### B1. Architecture: AI-Driven Conversation + Deterministic Business Tools
Instead of `processMessageFlow` forcing the customer through rigid scripted steps, **Claude** conducts the conversation naturally while calling **deterministic backend tools** that preserve every existing validation and business rule:

- **Inbound pipeline kept:**
  - Meta webhook HMAC verification (`whatsappSignature.ts`), immediate `200` response, message deduplication (`claimInboundMessage`), per-phone serialization (`runSerialized`), and **admin short-circuit** (admin approve/reject/stock buttons continue working unchanged).
  - Active/inactive customer check (`customers.active`).
- **Media handling kept (Vision + AI):**
  - Inbound photos/PDFs are routed to Claude Vision (`extractDataWithClaudeVision` for vehicle documents / `extractPaymentProofData` for payment receipts), and the structured extraction result is passed into the AI agent context + DB so Claude responds naturally (e.g., confirming extracted car details or reporting an invalid receipt).
- **Sales-Team Bot System Prompt & Guardrails:**
  - **Role:** Dedicated Rede Peças automotive sales assistant (parts, accessories, lubricants, services, vehicle ID, quotations, and order status).
  - **No off-topic drift:** Politely declines non-automotive / unrelated requests and steers back to helping with their vehicle or parts order.
  - **Zero hallucination:** Strictly forbidden from inventing prices, stock quantities, delivery times, part compatibility, suppliers, or order statuses. Must always call a tool to read DB data; if unavailable or uncertain, must state so clearly and offer supplier verification (admin alert).
  - **Language:** Angolan Portuguese (`pt`) by default; switches to English (`en`) only if requested by the customer (and persists `customers.locale`).
  - **Inconsistent vehicle detection:** Prompt + validation tools flag mismatches (e.g., wrong year range, impossible model/make combo, invalid VIN check digit) and ask the customer to confirm before saving.

### B2. Backend Tools Exposed to Claude (Preserving Current Flows)
All existing validated services are wrapped as Claude tools so no business logic is lost:
1. **`get_customer_and_vehicles`** — Loads customer profile (`name`, `nif`, `address`, `customer_type`, `locale`), registered vehicles, and active/recent orders.
2. **`save_customer_profile`** — Saves/validates `name`, `customer_type` (`individual`/`company`), `nif` (deterministic NIF validation), and `address` (with WhatsApp location pin support).
3. **`identify_vehicle`** — Supports 17-char VIN decode (NHTSA), manual make/model/year/engine registration (with multi-vehicle support and inconsistency checks), and vehicle confirmation/deletion.
4. **`search_products`** — Runs deterministic inventory search (`AND_TSQUERY` + `product_type` filter + vehicle-fit matching + `pg_trgm` typo fallback if enabled) for parts, accessories, and lubricants. Returns real prices (AOA), stock status, supplier rating, and delivery time.
5. **`search_services`** — Finds matching add-on services by `service_category`.
6. **`create_or_update_order`** — Creates single-item or multi-item basket orders, triggers admin stock-confirmation WhatsApp notification, handles alternative selection, waitlist opt-in, and supplier inquiry alerts (`admin_alerts` + admin WhatsApp push).
7. **`proceed_to_payment`** — Generates & sends the Proforma PDF via WhatsApp, captures payment method (`bank_transfer` / `bank_deposit` / `multicaixa` / `mobile_pos`), and returns payment instructions.
8. **`get_order_status`** — Fetches real-time status of the customer's orders.

> **Interactive WhatsApp UX:** Claude can also trigger WhatsApp quick-reply buttons (up to 3) or list messages (up to 10 rows) when presenting product options, vehicle confirmation, or payment methods, keeping mobile usability fast.

---

## 4. Workstream C — User-Wise Conversation Persistence (DB)

- Add two tables to `db/schema.sql` (and `db/seed.sql`, `db/schema.dbml`, `db/clear.js`):
  - **`conversations`**: `id`, `customer_phone` (`REFERENCES customers(phone)`), `channel` (`'whatsapp'`), `status` (`'active' | 'closed'`), `started_at`, `last_message_at`.
  - **`messages`**: `id`, `conversation_id` (`REFERENCES conversations(id)`), `customer_phone`, `direction` (`'in' | 'out'`), `sender_type` (`'customer' | 'ai' | 'system'`), `content`, `media_type`, `media_id`, `tool_calls` (`JSONB`), `created_at`.
- **Usage:**
  - Every inbound and outbound WhatsApp message is persisted per `customer_phone`.
  - On each turn, the AI agent loads the customer's recent message window from `messages` for continuity without re-asking already-answered questions.
  - Provides the exact data layer needed by **Phase 2** to render conversation history in `rede-pecas-admin`.

---

## 5. Workstream D — USD 30/Month AI Usage & Cost Control

- **Database tracking (`ai_usage_logs` + `ai_budget_config` in `db/schema.sql`):**
  - Log every Anthropic API call (`sales_agent`, `vision_doc`, `vision_proof`): `customer_phone`, `model`, `input_tokens`, `output_tokens`, `cache_read_tokens`, `estimated_cost_usd`, `created_at`.
- **Cost optimization:**
  - Enable **Anthropic prompt caching** on the system prompt and tool schemas.
  - Bound conversation history window sent per turn + cap `max_tokens`.
- **Configurable USD 30 Monthly Limit & Alerts:**
  - `AI_MONTHLY_BUDGET_USD=30` (configurable via env/DB).
  - **Approaching-limit notifications:** Send admin WhatsApp alert + `admin_alerts` entry when monthly spend crosses **80%** ($24) and **90%** ($27) (once per threshold per month).
  - **Hard/safe cutoff at 100% ($30):** Automatically stops further AI calls when the monthly cap is reached, notifies the admin, and replies to customers with a polite fallback message directing them to wait for team assistance — preventing any unauthorized charges.
- **Usage Visibility & Reporting:**
  - Add `GET /v1/admin/ai/usage` returning current-month spend, remaining budget, call/token breakdown by type, and daily usage so Rede Peças can monitor consumption.

---

## 6. Workstream E — Invoicing Software Integration

1. Contact the alternative invoicing provider shared by Rede Peças and obtain API documentation / credentials / sandbox access.
2. Map Rede Peças order & customer data (customer name, NIF, individual/company type, line items, AOA totals, tax rules) to the provider's invoice API.
3. Implement an `invoicing.service.ts` integration (called on payment approval alongside or replacing the local PDFKit invoice in `pdf.service.ts`), with clear error logging and fallback handling.
4. Test end-to-end in staging/sandbox and demonstrate the workflow to Rede Peças for sign-off.

---

## 7. Execution Sequence

1. **Phase 1A — Database & Cost Foundation (`rede-pecas-api`):**
   - Schema updates (`suppliers.address`, `services.image_url`, `conversations`, `messages`, `ai_usage_logs`), seed/DBML/clear updates, and `aiUsage.service.ts` (USD 30 cap + alerts + `/v1/admin/ai/usage`).
2. **Phase 1B — Claude AI Sales Agent (`rede-pecas-api`):**
   - Implement `salesAgent.service.ts` with the 8 deterministic tools, prompt-cached sales-team system prompt, DB conversation persistence, Vision integration, and WhatsApp interactive formatting.
   - Wire `whatsapp.controller.ts` to route customer messages through the AI agent while preserving admin short-circuit, dedupe, and per-phone serialization.
3. **Phase 1C — Admin Panel & Image Upload (`rede-pecas-api` + `rede-pecas-admin`):**
   - Implement product/service image upload endpoints + static/authenticated serving in `rede-pecas-api`.
   - Update `rede-pecas-admin`: Supplier Contact & Address columns, direct image upload + preview, and left-pinned Edit button on wide tables.
4. **Phase 1D — Invoicing Integration (`rede-pecas-api`):**
   - Integrate and test the alternative invoicing provider once API docs/credentials are received.
5. **Phase 1E — End-to-End QA & Client Acceptance Demo:**
   - Validate all Phase 1 acceptance criteria (WhatsApp AI flows, USD 30 budget cap, admin notifications & order actions, image uploads, table edits, invoicing demo) and fill in the Open Items Tracker (§8) with evidence.
