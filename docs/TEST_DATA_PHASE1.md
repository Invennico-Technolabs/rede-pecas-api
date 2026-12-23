# Rede Peças — WhatsApp Test Data (Phase 1)

Pulled from the catalog database on **2026-12-23**. All prices are in **AOA (Kwanza)**.
Use these scenarios to test the Xico Peças WhatsApp bot: single product, multiple products (basket), product images, installation services, out of stock and the admin side.

---

## Before you start

- **Write in Portuguese** (the bot's default). Tap 🌐 English on the welcome message only if you're testing the English flow.
- **Register the vehicle first** (or say it in the same message), e.g. *"Tenho uma Toyota Hilux 2012"*. Products are matched to the vehicle.
- **Stock:** every in-stock product has **10 units** (restocked 2026-12-23). Stock goes down by 1 each time the admin taps **Confirm**, so each scenario can be repeated about 10 times. The out-of-stock products in section C stay at 0 on purpose.
- **Installation services**: when a part has a matching service, the bot asks once before creating the order (buttons like *"Só a peça"* / service name). The service price is added to the order total, the proforma and the admin message.
- An admin phone (registered in the admin panel) must be available to tap **Confirm / Unavailable** on stock requests.

---

## Test vehicles

| Vehicle to type | Why |
|---|---|
| Toyota Hilux 2012 | Most parts in stock across brakes, filters, steering, suspension |
| Kia Picanto 2008 | Brake disc with photos (see section E) |
| Hyundai Santa Fe 2015 | Good for suspension / shock absorber baskets |
| Mitsubishi L200 2012 | Mixed brakes, filters and suspension |

---

## Installation services in the catalog

| ID | Service | Applies to (product category) | Price | Image |
|---|---|---|---|---|
| 3 | Front Brake Pad Replacement | Brakes | 15,000 | No |
| 4 | Rear Brake Pad Replacement | Brakes | 15,000 | No |
| 5 | Brake Band Replacement | Brakes | 10,000 | No |
| 1 | Engine Oil and Filter Change (Oil, Air, AC) — Petrol | Engine Oil, Filtration | 15,000 | **Yes** |
| 2 | Engine Oil and Filter Change (…) — Diesel | Engine Oil, Filtration | 18,000 | No |
| 9 | Computerized Electronic Diagnostics (Scanner) | Mechanical | 15,000 | No |
| 6 | Tie Rod End Replacement | Steering | 15,000 | No |
| 7 | Front Shock Absorber Replacement | Suspension | 35,000 | No |
| 8 | Rear Shock Absorber Replacement | Suspension | 25,000 | No |

No service exists for **Engine** or **Transmission** parts. The bot must not offer one for those.

---

## A. Single product

### A1. Single product + accept a service
- **Vehicle:** Toyota Hilux 2012
- **Message:** *"Preciso de pastilhas de travão da frente"*
- **Expected results:**

| ID | Product | Type | Price | Stock |
|---|---|---|---|---|
| 577 | Front Brake Pads Toyota 04465-0K020 | OEM | 25,500 | 10 |
| 578 | Front Brake Pads Toyota 04465-0K240 | OEM | 26,800 | 10 |

- Pick **577** → bot offers brake services → choose **Front Brake Pad Replacement (15,000)**.
- ✅ Order total **40,500** (25,500 + 15,000). The admin stock message, the order summary and the proforma PDF all show the service line.

### A2. Single product, "Part only"
- Same as A1 but pick **578** and tap **"Só a peça" / "Part only"**.
- ✅ Total **26,800**, no service line anywhere.

### A3. Single product with an image (+ several suppliers)
- **Vehicle:** Kia Picanto 2008
- **Message:** *"Preciso de disco de travão"*
- **Expected:** **Brake Disc Kia 51712-07500** (ID 76), **37,800**, shown **with a product photo**. Two suppliers have stock (Via Peças and Import Car Parts, 10 units each).
- ✅ The photo appears in the WhatsApp message. Brake services are offered (Brake Band Replacement 10,000 or a pad replacement 15,000).

### A4. Single product with no service available
- **Vehicle:** Toyota Hilux 2012
- **Message:** *"Preciso de bomba de água"*
- **Expected:** **Pump of Water Toyota 16100-69357** (ID 562), **80,000**.
- ✅ **No** service question. The order goes straight to the stock check.

### A5. Lubricant + oil change service
- **Message:** *"Quero óleo de motor 5W30"*
- **Expected:** **Engine Oil 5W30 Universal 5W30-4L** (ID 324), **38,000**. (Backup: 5W40, ID 325, 38,000.)
- ✅ The oil-change services (petrol 15,000 / diesel 18,000) are offered.

---

## B. Multiple products (basket)

### B1. Three parts, mixed services
- **Vehicle:** Toyota Hilux 2012
- **Message:** *"Preciso de filtro de ar, pastilhas de travão da frente e terminal de direção"*
- **The bot should go part by part:**

| Part | Options (ID — product — price) | Service offered |
|---|---|---|
| Air filter | 601 — Air Filter Toyota 17801-30040 — 7,800 · 607 — Air Filter Toyota 17801-54100 — 24,500 | Oil & filter change (15,000 / 18,000) |
| Front brake pads | 577 — 25,500 · 578 — 26,800 | Front Brake Pad Replacement 15,000 |
| Tie rod end | 36 — Tie Rod End (R) 45046-09280 — 22,500 · 38 — Tie Rod End (R) 45046-39505 — 25,500 | Tie Rod End Replacement 15,000 |

- ✅ After the last pick, the bot asks about services **once** (a list with one row per service, plus "Sem serviço").
- ✅ **One** combined stock request reaches the admin, with an item/total summary.
- ⚠️ Known issue: "air filter" may also list **Filter of Cabin Toyota 87139-58010** (ID 342). Note it, but don't count it as a fail.

### B2. Two suspension parts, two different services
- **Vehicle:** Hyundai Santa Fe 2015
- **Message:** *"Preciso de amortecedor da frente e amortecedor de trás"*

| Part | Options | Service |
|---|---|---|
| Front shock absorber | 160 — Front Shock Absorber (L) 54651-2W200 — 61,500 · 180 — (R) 54661-2W200 — 61,500 | Front Shock Absorber Replacement 35,000 |
| Rear shock absorber | 226 — Rear Shock Absorber 55310-2W300 — 38,900 | Rear Shock Absorber Replacement 25,000 |

- Accept **both** services → ✅ Total **160,400** (61,500 + 35,000 + 38,900 + 25,000).

### B3. Basket, drop one part
- **Vehicle:** Mitsubishi L200 2012
- **Message:** *"Preciso de pastilhas de travão, filtro de combustível e amortecedor traseiro"*
  - Brake pads: 431 (35,700), 432 (28,500), 43 (27,800), 44 (75,500)
  - Fuel filter: 433 — Fuel Filter Mitsubishi MR529135 — 17,500
  - Rear shock: 435 — Shock Absorber Rear Mitsubishi MR992631 — 38,900
- After the first pick, say *"Não preciso do filtro de combustível"*.
- ✅ The fuel filter is removed. The order contains only the 2 remaining parts.

### B4. Admin marks one item Unavailable → alternative
- Run **B1**. On the admin phone, tap **Unavailable** for the brake pads only.
- ✅ The customer gets an alternatives list (e.g. the other brake pad, 578) or waitlist buttons. Picking an alternative sends a new stock request to the admin for that item only.

---

## C. Out of stock / not found

| # | Vehicle | Message | Product | Expected |
|---|---|---|---|---|
| C1 | Toyota Hilux 2012 | *"Preciso de filtro de óleo"* | Oil Filter Toyota 90915-YZZD2 (ID 349), 5,000, **stock 0** | Bot offers **Join waitlist** → confirm → "added to waitlist" |
| C2 | — | *"Filtro de óleo SH755"* | Oil Filter Aftermarket SH755 (ID 458), 3,700, **stock 0, has image** | Waitlist offer. The photo may show |
| C3 | Toyota Land Cruiser 2015 | *"Junta da tampa das válvulas"* | Gasket Cap Valves Toyota 11214-51010 (ID 545), 15,000, **stock 0, has image** | Waitlist offer |
| C4 | Toyota Hilux 2012 | *"Preciso de um farol"* (headlight) or *"espelho retrovisor"* (mirror) | Not in catalog | Bot offers **Check with suppliers** → admin gets a supplier-inquiry alert |

---

## D. After the order (any scenario above)

1. Admin taps **Confirm** → bot asks Individual / Company.
2. Give a name, an address (or share a **location pin**), and for a company a **NIF**.
3. ✅ Order summary → **proforma PDF** (check the service line and total) → payment method buttons (Bank / Multicaixa / Mobile POS).
4. Send a payment receipt photo → admin gets **Approve / Reject** → on Approve the customer gets the **final invoice PDF**.

---

## E. Product photos, carousel and "📷 Mais fotos"

Images now live in a **named image library**. A file keeps its own name (e.g. `oil_filter_1.jpg`), and the import sheet's **images** column lists the names for each row (first name = main photo).

**Setup (admin panel):**
1. Inventory → Products → **Bulk Upload Images**: upload the photos (`air_filter_1`, `air_filter`, `air-filter-isolated_93675-128250`, `brake_disc_1`, `brake_disc_2`, `brake_pads_1`, `brake_pads_new`, `oil_filter_1`, `oil_filter_new`, `new_car_filter_elements`). ✅ The result shows *Saved: N*; a non-image file shows as *Rejected*.
2. Import `docs/products_rede_pecas_via_pecas_EN.csv`. ✅ No missing-image warning (all names are uploaded).
3. Inventory → Services → **Bulk Upload Images**: upload `oil_filter_1`, `oil_filter_new`, `brake_pads_1`, `brake_pads_new`, `brake_disc_1`, `brake_disc_2` (same files). Then import `docs/servicos_rede_pecas_v3_EN.csv`. ✅ The result lists **tie_rod_end_1, shock_absorber_1, shock_absorber_2, diagnostics_scanner_1** as *not uploaded yet*; the rows still import. Uploading one of those names later makes the photo appear without re-importing.

**Admin checks:**
| ID | Where | Do | Expected |
|---|---|---|---|
| E1 | Products grid | Look at a brake pad row | Main photo thumbnail + **+1** |
| E2 | Product → Edit | Move the 2nd photo left (←), Save | ★ moves to that photo; the grid thumbnail changes |
| E3 | Product → Edit | ✕ a photo, add a new one, Save | Removed photo gone; new one added at the end |
| E4 | Service → View | Tie Rod End Replacement | Shows a *Not uploaded* badge for `tie_rod_end_1` |
| E5 | Bulk upload | Re-upload `brake_pads_1` with a different picture | Every product using that name shows the new picture |

**WhatsApp checks:**
| ID | Vehicle | Message | Expected |
|---|---|---|---|
| E6 | Toyota Hilux 2012 | *"Pastilhas de travão da frente"* | Carousel with photo cards; cards with 2+ photos have **📷 Mais fotos** |
| E7 | (after E6) | Tap **📷 Mais fotos** | Only the **other** photos arrive (not the main one again), then a **text** message asks whether to order (no image on it, no second Mais fotos button) |
| E8 | (after E6) | Type *"mostra mais fotos"* | Same as E7 |
| E9 | Chery Face 2007 | *"Filtro de óleo"* | Oil filter with photo + Mais fotos; tap works even while an order is waiting for payment |

---

## What to report for each test

Scenario ID · phone number used · time · what you sent · what the bot replied (screenshot) · pass/fail · notes.
