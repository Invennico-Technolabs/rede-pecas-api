# Xico Peças — How It Works Today (Current-State Audit)

> **⚠️ Historical (superseded 2026-12-22).** This audit describes the pre-agent step pipeline as of 2026-10-29. The bot is now agent-only — see `docs/AI_SALES_AGENT_PLAN.md` and CLAUDE.md for how it works today.

> **Purpose:** an accurate, code-referenced description of what Xico Peças actually does today, written in response to the client's feedback that it "behaves like a basic chatbot operating through a fixed, predefined script only". This is a **factual audit, not a fix plan** — the implementation plan is a separate deliverable.
>
> **As of:** 2026-10-29, `rede-pecas-api` @ `9fccadc` (main). Paths are relative to `rede-pecas-api/` unless prefixed.

---

## 1. TL;DR

There are **two different things called "Xico Peças"**, and neither has an AI driving the conversation.

| Channel                                        | What it really is                                                                                                                      | LLM?                                                                                                                                                                                                                                                                                   |
| ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Website chat widget** (`rede-pecas-website`) | A client-side keyword matcher over **14 hardcoded mock products**. No backend call, no session, no history. Fake 1.5s "typing…" delay. | **None** — yet the footer says _"Powered by Xico Peças AI"_ (`rede-pecas-website/src/components/chat/ChatPopup.tsx:185`).                                                                                                                                                              |
| **WhatsApp bot** (`rede-pecas-api`)            | A **hardcoded deterministic state machine** (~26 priority stages in one function). All replies are canned templates.                   | **Yes, but only as narrow helpers** — 6 single-shot Claude Haiku calls (extract part names, extract vehicle fields, read photos, validate typed fields, reword canned replies). **Claude never decides what happens next, never answers a question, never sees conversation history.** |

A **conversational Claude agent did exist** on WhatsApp (Sonnet, Redis history, JSON action dispatch) and was **removed on 2026-07-09** (commit `0ec7a2e`). Everything since has been built as deterministic flows.

**Bottom line:** the client's observation is accurate. The "structured flows" half of the agreed hybrid exists and is fairly mature; the "LLM steps in when the customer goes off-script" half does not exist.

---

## 2. Architecture

- **Stack:** Node + Express + TypeScript (ESM), raw `pg` on PostgreSQL, Redis (in-memory fallback), Winston, `@anthropic-ai/sdk`, PDFKit.
- **Channel:** Meta WhatsApp Cloud API (Graph v19.0) directly — `src/services/whatsapp.service.ts`. (The number is still in Meta sandbox mode.)
- **Inbound path:**
  1. `POST /v1/webhook/whatsapp` → HMAC signature check (`src/middlewares/whatsappSignature.ts`)
  2. Respond 200 immediately → dedupe by message id (`sessionService.claimInboundMessage`)
  3. Serialize per phone (`src/utils/keyedQueue.ts` → `runSerialized`)
  4. `processMessageFlow` (`src/controllers/whatsapp.controller.ts:96-535`) — **the entire bot brain**.
- **Admin panel** (`rede-pecas-admin`, Next.js): dashboard, customers, inventory, orders, profile. **No conversation inbox / transcript / live-agent view.** Admins act on orders via WhatsApp buttons pushed to their phones or the panel's order modals.

---

## 3. The WhatsApp conversation engine

### 3.1 How it's built

- **Not data-driven.** There are no flow definitions in the DB or config — the flow is a fixed chain of `if` blocks in `processMessageFlow`. The first stage that claims a message wins; order = priority.
- **State lives in three places:**
  - PostgreSQL status columns — `customers.registration_status`, `vehicles` rows, `orders.status`.
  - ~30 Redis keys per phone, mostly 4h TTL (`src/services/session.service.ts`, `cache.service.ts`).
  - Canned text — `src/i18n/messages.ts` (PT default + EN; language changes only via the 🌐 button).
- **Input matching** is by WhatsApp reply-button/list IDs (`menu_*`, `part_type_*`, …) plus regexes and word lists (`src/utils/greeting.ts`, `GENERIC_YES/NO_PATTERN` in `product.service.ts:1192-1193`, `HUMAN_HANDOFF_PATTERN` / `ORDER_STATUS_PATTERN` in `whatsapp.controller.ts:19-21`).

### 3.2 Pipeline (priority order)

The authoritative, maintained version is in `CLAUDE.md` → "The message pipeline". Summary:

| Stage                   | What it handles                                                                                                                                                          |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Admin short-circuit     | Admin phones: only approve/reject/stock buttons; admin free text ignored                                                                                                 |
| Session start           | New session (4h): greeting → main menu; vehicle missing → vehicle-ID buttons; profile incomplete → resume registration                                                   |
| Stale taps / menu       | Old button taps → "already answered"; 🌐 language; main menu (Search parts / Order status / Add vehicle)                                                                 |
| Registration            | Customer name (`customer.service.ts`)                                                                                                                                    |
| Vehicle ID              | VIN (NHTSA decode) / photo (Claude Vision) / manual wizard make→model→year→engine; Sim/Não confirm; multiple vehicles per customer                                       |
| Image routing           | Image = vehicle document if a vehicle is needed, otherwise payment proof                                                                                                 |
| Part type               | OEM / Aftermarket / New / Second Hand list → runs the search                                                                                                             |
| Pending offers          | Waitlist, basket waitlist, supplier inquiry, add-on service, stock-unavailable alternatives, saved-profile shortcut, order-profile wizard, restock re-order              |
| Payment                 | Method → bank subtype → proof (Vision) → admin approve/reject → invoice PDF                                                                                              |
| Results reply           | Selecting from a results list (alternative / basket item)                                                                                                                |
| Human handoff           | Keyword regex (see §7)                                                                                                                                                   |
| Courtesy / order status | "ok obrigado" → one polite reply; order-status keywords                                                                                                                  |
| **Fallback**            | Bare yes/no/number → rejected. Otherwise Claude `extractProductNames`: `[]` → canned _"didn't understand which part"_; else → "which vehicle?" → part-type list → search |

### 3.3 Sales journey sub-flows (what _is_ built)

- **Product search:** `product.service.ts` — `beginPartTypeChoice` → `sendPartTypePrompt` → `processPartTypeChoice` → `searchAndRespond` (single part) or `startBasketSearch` (2+ parts in one message). Results as a WhatsApp list, max 3, cheapest first.
- **Alternatives:** `processAlternativeSelection`, `markStockUnavailableAndOfferAlternative` (same subcategory, any-word match).
- **Services:** add-on service offer by `service_category` (`processServiceSelection`).
- **No stock:** out-of-stock match → waitlist; no match at all → "should our team check with suppliers?" → customer sends photo/reference → pushed to all admins + `admin_alerts` row (`submitSupplierInquiry`).
- **Quotation/order:** admin stock confirmation (WhatsApp buttons) → individual/company + address + NIF (`orderProfile.service.ts`) → order summary → proforma PDF → payment → approval → invoice.
- **Order statuses:** `awaiting_stock_confirmation`, `awaiting_alternative_resolution`, `stock_unavailable`, `awaiting_customer_details`, `awaiting_payment_method`, `awaiting_bank_subtype`, `awaiting_payment_proof`, `awaiting_agent_confirmation`, `payment_proof_received`, `approved`, `rejected`.

---

## 4. What happens when the customer goes off-script

This is the core of the client's complaint.

| Situation                                                                                                                  | Behaviour today                                                                                                                                                                                 | Reference                                   |
| -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| Free text at a button-only step (vehicle-ID choice, document retry, VIN already registered, vehicle confirm, bank subtype) | Re-ask same buttons: _"🤔 Não percebi essa resposta. Escolhe uma das opções abaixo:"_                                                                                                           | `messages.ts:326`, controller `390-409`     |
| Free text at the part-type step                                                                                            | Re-send the list: _"Por favor toca no botão acima…"_                                                                                                                                            | `product.service.ts:253-261`                |
| Free text at a yes/no offer (waitlist, add service, stock-unavailable, restock)                                            | Falls through the pipeline — usually treated as a **new part search**                                                                                                                           | see `CLAUDE.md` note dated 2026-07-20       |
| A **question** anywhere (delivery, prices, hours, compatibility, "do you have it in Viana?")                               | Claude correctly classifies it as "not a part request" → canned _"🤔 Não percebi que peça procuras. Escreve o nome da peça… ou diz olá para veres o menu."_ **The question is never answered.** | controller `520-526`, `messages.ts:594-596` |
| Tapping an old prompt                                                                                                      | _"Essa já foi respondida!"_                                                                                                                                                                     | stale-tap check                             |

### Worked example — the client's own scenario

> _"I am looking for a water pump for a 2018 Land Cruiser VXR"_

- **New customer, no vehicle on file:** the bot is waiting for a vehicle-ID button → replies **"Não percebi essa resposta"** + VIN/Photo/Manual buttons. The make/model/year in the sentence is **ignored** (`whatsapp.controller.ts:390-409`).
- **Returning customer with vehicle(s):** `extractProductNames` returns `["water pump"]`-style phrase ✅. But the **vehicle in the sentence is discarded** — the bot asks "which vehicle is this for?" from the customer's _registered_ vehicles (`vehicle.service.ts:103-116`). If the Land Cruiser isn't registered, they must go through "Add vehicle" and re-enter it. Then the part-type list, then search.
- Nothing about this request (vehicle mentioned, part wanted) is logged anywhere durable.

So the client's requirement _"the necessary information is taken and logged where it should"_ is only met for the part name.

---

## 5. LLM usage — exactly when and how

All 6 call sites use **`claude-haiku-4-5-20251001`**, are **single-shot** (no history, no system-level conversation, no tool use), return JSON/text that deterministic code validates, and fall back to scripted behaviour on any error.

| #   | Function                      | File                          | Triggered by                                                                                       | Returns                                       | max_tokens | On failure                      |
| --- | ----------------------------- | ----------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------- | ------------------------------- |
| 1   | `humanize`                    | `humanize.service.ts:299-363` | **Every** outgoing customer message (`reply.service.ts`) — _only if `CLAUDE_MESSAGE_ENABLED=true`_ | Reworded version of the canned text           | 512        | Sends original canned text      |
| 2   | `extractProductNames`         | `ai.service.ts:240-283`       | Fallback stage + post-payment check                                                                | `{"products":[…]}`; `[]` = not a part request | 300        | `null` → search raw text        |
| 3   | `extractVehicleDetails`       | `ai.service.ts:301-340`       | Manual vehicle wizard replies                                                                      | `{make, model, year}`                         | 150        | Raw reply used as current field |
| 4   | `extractDataWithClaudeVision` | `ai.service.ts:52-146`        | Vehicle document / VIN photo                                                                       | Vehicle JSON                                  | 1024       | Error → retry choice            |
| 5   | `extractPaymentProofData`     | `ai.service.ts:160-224`       | Payment proof image/PDF                                                                            | `{valid, amount, date, reference}`            | 512        | Error                           |
| 6   | `validateFreeText`            | `validation.service.ts:57-84` | Typed address, make, model, year                                                                   | `{valid, reason}`                             | 200        | Treated as valid                |

### What the prompts allow (and don't)

- **`humanize`** (persona in `src/i18n/persona.ts:13-76`) is explicitly told: _"Rewrite the message. Do NOT answer it, do NOT continue the conversation"_, _"Do NOT add a question, an offer, or a next step"_, _"Never invent stock, availability, prices…"_. Output is then validated (`humanize.service.ts:190-264`) — length, language, numbers/keywords preserved, no slang — and any violation sends the original. **By design it can only make canned text sound nicer; it cannot make the bot smarter.**
- **`extractProductNames`** is told to return `[]` for _"a question about delivery, payment, prices in general, opening hours or an order… or small talk"_. The model detects the question — the code then throws it away.
- None of the prompts receive platform data (catalog, prices, stock, policies). Claude cannot query the database.

### Important unknown: the `CLAUDE_MESSAGE_ENABLED` flag

`src/config/config.ts:47` — `enabled: process.env.CLAUDE_MESSAGE_ENABLED === 'true'`. `.env.example` ships `false`. **If production has it off, every reply is the raw template** — which would make the bot read even more scripted than the code is capable of. **Check the Railway env before the client demo.**

---

## 5a. The 6 Claude calls in plain English

The bot uses Claude in exactly 6 places. In each one, Claude does a single small job and hands the answer back. The bot itself still decides what to say and what happens next.

### 1. Making messages sound friendly

**When:** every time the bot sends a message to a customer. This only happens if the setting for it is switched on, and we haven't yet checked whether it's on in production.
**What Claude does:** rewrites the bot's ready-made message so it sounds like a real, polite person wrote it.

**Example:**

- Ready-made message: _"Peça encontrada. Escolhe uma opção."_
- After Claude: _"Boa notícia, João! Encontrei a peça que procuras. Escolhe uma das opções abaixo 👇"_

**Limits:** Claude may only reword the message. It can't add information, answer questions or change prices. If its version looks wrong, the bot sends the original message instead.

### 2. Understanding which part the customer wants

**When:** the customer types a message and the bot can't tell what it is.
**What Claude does:** reads the message and pulls out the part names. If the message isn't asking for a part at all, it says so.

**Example 1:**

- Customer: _"Preciso de um filtro de óleo e pastilhas de travão"_
- Claude: two parts, _"filtro de óleo"_ and _"pastilhas de travão"_
- The bot then searches for both.

**Example 2:**

- Customer: _"Vocês entregam em Viana?"_ ("Do you deliver to Viana?")
- Claude: this is not a part request
- The bot replies _"Não percebi que peça procuras"_ ("I didn't understand which part you want").
- ⚠️ **This is what the client is complaining about.** Claude understood it was a delivery question, but the bot has no way to answer questions.

### 3. Understanding the car details

**When:** the customer is adding their car by typing it in themselves (not with a VIN or a photo).
**What Claude does:** picks the make, model and year out of whatever the customer wrote.

**Example:**

- Bot asks: _"Qual é a marca do carro?"_ ("What make is the car?")
- Customer: _"Toyota Corolla 2009"_
- Claude: make **Toyota**, model **Corolla**, year **2009**
- The bot fills in all three and skips the next two questions.

### 4. Reading a photo of the car's document

**When:** the customer sends a photo of their vehicle registration document (_livrete_) or VIN plate.
**What Claude does:** looks at the photo and reads the car details from it.

**Example:**

- Customer sends a photo of their livrete.
- Claude reads it as Toyota Hilux, 2015, 2.5 L, with the VIN number.
- The bot asks _"É este o teu carro?"_ ("Is this your car?") with Sim/Não ("Yes/No") buttons.
- If the photo isn't a car document (for example a selfie), Claude says so and the bot asks the customer to try again.

### 5. Checking the payment proof

**When:** after the order, the customer sends a screenshot or PDF of their bank transfer.
**What Claude does:** checks that it really is a payment receipt and reads the amount, date and reference number.

**Example:**

- Customer sends a Multicaixa transfer screenshot.
- Claude: real receipt, **45,000 Kz**, 28 Oct, reference **123456**
- The bot sends it to the admin with Approve/Reject buttons.
- If the customer sends something else (for example a photo of the part), Claude says it isn't a receipt and the bot asks them to send it again.

### 6. Checking typed answers make sense

**When:** the customer types an address, a car make, a model or a year.
**What Claude does:** answers one question: _"Is this real and sensible?"_

**Example:**

- Bot asks for the car make. Customer types _"asdfgh"_.
- Claude: not a real car make.
- The bot asks again.
- Customer types _"Toyota"_: Claude says it's valid and the bot moves on.

### Summary

| #   | Job                                     | Example                                   |
| --- | --------------------------------------- | ----------------------------------------- |
| 1   | Reword the bot's messages               | "Peça encontrada" → a friendlier sentence |
| 2   | Find which parts the customer wants     | "filtro e pastilhas" → 2 parts            |
| 3   | Read the car details the customer typed | "Toyota Corolla 2009" → make, model, year |
| 4   | Read a photo of the car document        | livrete photo → car details               |
| 5   | Check the payment proof                 | receipt → amount, date, reference         |
| 6   | Check typed answers are real            | "asdfgh" → not valid, ask again           |

**What Claude does NOT do anywhere:**

- answer customer questions (delivery, prices, compatibility);
- remember earlier messages in the conversation;
- look at the product list, prices or stock;
- decide what the bot does next;
- pass the customer to a human.

Those are the gaps the client is pointing at.

---

## 6. Cost controls today

| Control                                                                          | Status                                       |
| -------------------------------------------------------------------------------- | -------------------------------------------- |
| Cheapest model (Haiku 4.5) for every call                                        | ✅                                           |
| LLM only on specific steps; flows handle routine taps                            | ✅ (that half of the hybrid exists)          |
| `max_tokens` per call (150–1024)                                                 | ✅                                           |
| Humanize: 5s timeout, `maxRetries: 0`, 24h Redis cache by content + persona hash | ✅ (`humanize.service.ts:10-14, 165-178`)    |
| Feature flag                                                                     | Only for humanize (`CLAUDE_MESSAGE_ENABLED`) |
| Per-customer / daily rate limit or token budget                                  | ❌ none                                      |
| Usage/cost logging or dashboard                                                  | ❌ none                                      |
| Anthropic prompt caching                                                         | ❌ not used                                  |

Note: humanize is the most frequent call (one per outbound message); cost is currently dominated by **rewording**, not by **understanding**.

---

## 7. Platform data & product search

- **Tables** (`db/schema.sql`): `products` (name, brand, reference, oem_reference, synonyms, category_keywords, category/subcategory, service_category, product_type…), `product_suppliers` (price AOA, quantity, delivery_time), `product_vehicles` (make, model, year range, engine), `suppliers` (rating), `services`, `service_providers`, `waitlist_requests`, `nhtsa_vehicles`.
- **Search** — `searchProductsInInventory` (`src/models/product.model.ts:143-216`):
  - PostgreSQL full-text on a generated `search_vector`, **`'english'` config**, GIN index.
  - **Every word must match** (`plainto_tsquery`); any-word only for alternatives.
  - Filters: in stock, active, soft `product_type` filter. Sort: price ASC, supplier rating. Top 50 → vehicle-fit check in Node (substring make/model) → top 3.
  - No semantic/vector search; `pg_trgm` installed but unused (no typo tolerance); Portuguese queries rely on the `synonyms` column.
  - Detail: [`PRODUCT_SEARCH.md`](./PRODUCT_SEARCH.md).
- **Grounding:** the bot only ever shows data straight from this query (good — nothing is invented). But **Claude has no access** to it, so it cannot answer "is this compatible with my car?", "how long is delivery?", "what's the difference between OEM and aftermarket?" etc.

---

## 8. Human handoff

- Trigger: regex `atendente|humano|falar com (alguém|pessoa)|operador|suporte humano|human|agent|representative` (`whatsapp.controller.ts:19`).
- Action (`whatsapp.controller.ts:486-490`): sends _"Entendido! Vou transferir-te para um dos nossos atendentes. Um momento por favor 🙏"_ and writes a log line. **That's all.**
  - ❌ No admin is notified (no WhatsApp push, no `admin_alerts` row).
  - ❌ The bot is not paused — the next message continues the scripted flow.
  - ❌ No transcript is passed on; the admin panel has no inbox.
- Not triggered automatically when the bot is stuck or a question can't be answered.
- **Escalations that do work:** supplier inquiry (admin push + alert, with customer/vehicle/query), stock confirmation, payment approval.

---

## 9. Conversation persistence

- **No `messages` / `conversations` table.**
- Transcript: Redis `chatlog:<phone>`, 25h TTL (`session.service.ts:745-784`) — **written, never read** (`getChatLog` unused).
- Durable data: `customers`, `vehicles`, `orders`, `customer_documents`, `admin_alerts`.
- Consequence: no history for a human to pick up, no history to give an LLM, no analytics on what customers ask.

---

## 10. Client requirements vs. current state

| #   | Client requirement                                                                                | Status     | Evidence                                                                                                                                                                                                            |
| --- | ------------------------------------------------------------------------------------------------- | ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | **Natural-language understanding** ("water pump for a 2018 Land Cruiser VXR" → captured & logged) | 🟡 Partial | Part names extracted by Claude (`extractProductNames`), incl. multi-part baskets. Vehicle/year in free text is **ignored** outside the manual wizard; new customers get "Não percebi" (§4). Nothing logged durably. |
| 2   | **Contextual responses** to relevant questions mid-flow                                           | ❌ Missing | Questions are detected then answered with a canned "didn't understand" (§4). No Q&A capability.                                                                                                                     |
| 3   | **Intelligent recovery** back to the right step                                                   | 🟡 Partial | Button steps re-ask the same buttons (doesn't restart — good) but don't interpret the reply. Yes/no offers fall through to a new search. No LLM interpretation of unexpected answers.                               |
| 4   | **Platform-grounded info, no invention**                                                          | 🟡 Partial | Everything shown comes from the DB (✅ nothing invented). But the AI has **no access** to platform data, so it can't answer anything from it.                                                                       |
| 5   | **Structured sales journey** (search, vehicle ID, alternatives, services, quotation)              | ✅ Built   | Full WhatsApp flow incl. basket, alternatives, waitlist, supplier inquiry, services, proforma, payment, invoice (§3.3). **Website widget has none of this** (mock only).                                            |
| 6   | **Cost-efficient AI usage** (hybrid)                                                              | 🟡 Partial | Haiku-only, narrow calls, cache on humanize. But no budget/rate limit/usage tracking, and spend goes to rewording rather than understanding.                                                                        |
| 7   | **Human intervention** with history preserved                                                     | ❌ Missing | Keyword → canned message only. No alert, no bot pause, no transcript, no agent inbox (§8, §9).                                                                                                                      |
| —   | **Website chat** consistent with the above                                                        | ❌ Missing | Mock keyword script with "AI" branding (§1).                                                                                                                                                                        |

Answers to the client's "requested next steps" 1–4:

1. **Is an LLM integrated?** Yes on WhatsApp — Claude Haiku, 6 narrow single-shot calls (§5). Not on the website.
2. **Implemented vs outstanding?** Table above.
3. **How does AI access platform data?** It currently doesn't (§7).
4. **How is cost controlled?** §6 — model choice, narrow calls, caching; no budget enforcement yet.

---

## 11. Open questions to confirm internally

- [ ] Is `CLAUDE_MESSAGE_ENABLED=true` in production (Railway)?
- [ ] Which channel did the client test — the website widget, WhatsApp, or both? (The website alone would fully explain "basic chatbot with a fixed script".)
- [ ] Why was the conversational agent removed on 2026-07-09 (cost? hallucinations? control)? — that history should inform the fix plan.
- [ ] Housekeeping: `dist/` is stale (built Jul 22, contains deleted files); `pg_trgm` unused; `admin_alerts` not consumed by the admin panel.

---

## 12. Recent chatbot-related commits (rede-pecas-api)

| Commit               | Date      | Summary                                                                                                 |
| -------------------- | --------- | ------------------------------------------------------------------------------------------------------- |
| `8cf4ebe`            | 10-28     | Filter waitlist out-of-stock matches by vehicle fit                                                     |
| `211da26`            | 10-27     | Reorder order flow; QA feedback                                                                         |
| `267ebbd`            | 10-26     | Supplier inquiry, location address, flow safeguards                                                     |
| `123cf74`            | 10-26     | QA feedback on search, menus, tone, language                                                            |
| `7b93d05`, `83e3450` | —         | Webhook hardening; per-phone serialization                                                              |
| `d4fdef8`            | 07-31     | Guard `humanize()` against content drift                                                                |
| `03f46c8`            | 07-27     | Multi-product basket search with AI extraction                                                          |
| `82cd36e`            | 07-21     | Claude humanize layer added                                                                             |
| **`0ec7a2e`**        | **07-09** | **Removed the conversational AI flow from WhatsApp** (`git show 0ec7a2e -- src/services/ai.service.ts`) |

Website: `99d8544` added the products page + scripted chat popup; `d639955` lengthened the fake typing delay.
