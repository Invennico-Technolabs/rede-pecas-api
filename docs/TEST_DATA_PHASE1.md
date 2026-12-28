# Rede Peças — WhatsApp Test Data (Phase 1)

Updated **2026-12-28**. Every vehicle, part, price and service below comes from the two import files in this folder:

- `products_rede_pecas_via_pecas_EN.csv`: 708 rows, every row with 10 units
- `servicos_rede_pecas_v3_EN.csv`: 9 services

Prices are in **Kwanza (AOA)**. Parts are identified by **reference**, not by database ID, because IDs differ between local and staging.

---

## 1. Before you start

- **Import both files** and upload the photos first (section 10).
- **Language:** the bot starts in Portuguese. Typing in English does not change it; tap **🌐 English** on the welcome message or in the main menu. Each test has both versions of the message.
- **Always say the part type** (OEM in most tests). Otherwise the bot asks for it first, and choosing *Any* adds aftermarket parts to the list.
- **Admin:** confirm stock from the panel, or from WhatsApp on a phone registered as an admin. An admin's own phone cannot be used as a customer.
- **Stock drops by 1** each time the admin taps **Confirm**. Re-import the file or edit the product to put it back.
- **Finish one order's questions before confirming the next order** for the same customer (see section 13).

---

## 2. Test vehicles

| Vehicle | Message (PT) | Message (EN) | Good for |
|---|---|---|---|
| Toyota Hilux 2012 | Tenho uma Toyota Hilux 2012 | I have a Toyota Hilux 2012 | Baskets, brakes, filters, steering, 8-part PDF |
| Kia Picanto 2008 | Tenho um Kia Picanto 2008 | I have a Kia Picanto 2008 | Photos, several suppliers, two orders |
| Hyundai Santa Fe 2015 | Tenho um Hyundai Santa Fe 2015 | I have a Hyundai Santa Fe 2015 | Front and rear services |
| Mitsubishi L200 2012 | Tenho uma Mitsubishi L200 2012 | I have a Mitsubishi L200 2012 | Dropping a part from a basket |
| Chery Face 2007 | Tenho um Chery Face 2007 | I have a Chery Face 2007 | Less common brand |

### Parts per vehicle (all OEM)

**Toyota Hilux 2012**

| Part | Reference and price | Photos |
|---|---|---|
| Front brake pads | `04465-0K240` (26,800) or `04465-04070` (29,000) | 2 |
| Brake disc (2 suppliers) | `43512-0K060` (52,500) | 2 |
| Air filter | `17801-77050` (7,000) or `17801-0C010` (7,500) | 3 |
| Oil filter | `90915-YZZD2` (5,000) | 2 |
| Tie rod end (R) | `45046-09280` (22,500) | 0 |
| Front stabilizer link | `48810-0K030` (26,500) | 0 |
| Upper ball joint | `43310-09015` (28,500) | 0 |
| Lower ball joint | `43330-09510` (26,800) | 0 |

**Kia Picanto 2008**

| Part | Reference and price | Photos |
|---|---|---|
| Brake disc (3 suppliers) | `51712-07500` (37,800) | 2 |
| Cabin filter | `97133-07010` (4,500) | 1 |
| In-tank fuel filter | `31112-07000` (13,500) | 1 |
| Tie rod end (L) | `56820-07000` (15,500) | 0 |
| Fuel pump module | `31110-07150` (75,000) | 0 |

**Hyundai Santa Fe 2015**

| Part | Reference and price | Photos |
|---|---|---|
| Front shock absorber | `54651-2W200` (61,500) left, `54661-2W200` (61,500) right | 0 |
| Rear shock absorber | `55310-2W300` (38,900) | 0 |
| Tie rod end | `56820-2W500` (23,500) | 0 |

**Mitsubishi L200 2012**

| Part | Reference and price | Photos |
|---|---|---|
| Front brake pads (2 suppliers) | `4605A198` (27,800) | 2 |
| Fuel filter | `MR529135` (17,500) | 1 |
| Rear shock absorber | `MR992631` (38,900) | 0 |
| Cabin filter | `7803A112` (7,500) | 1 |

**Chery Face 2007**

| Part | Reference and price | Photos |
|---|---|---|
| Oil filter | `480-1012010` (7,500) | 2 |

### Installation services

| Service | Applies to | Price |
|---|---|---|
| Front Brake Pad Replacement | Brakes | 15,000 |
| Rear Brake Pad Replacement | Brakes | 15,000 |
| Brake Band Replacement | Brakes | 10,000 |
| Engine Oil and Filter Change, Petrol | Engine Oil, Filtration | 15,000 |
| Engine Oil and Filter Change, Diesel | Engine Oil, Filtration | 18,000 |
| Tie Rod End Replacement | Steering | 15,000 |
| Front Shock Absorber Replacement | Suspension | 35,000 |
| Rear Shock Absorber Replacement | Suspension | 25,000 |
| Computerized Electronic Diagnostics (Scanner) | Mechanical | 15,000 |

The bot offers these **only after the admin confirms stock**, one part at a time. It narrows the list by front/rear, by pads or shoes, and by fuel when the vehicle's fuel is known. Parts in the **Engine** category have no service.

---

## 3. Search

| ID | Vehicle | PT | EN | Expected |
|---|---|---|---|---|
| S1 | Hilux 2012 | Preciso de filtro de ar OEM | I need an OEM air filter | `17801-77050` (7,000) and `17801-0C010` (7,500). No cabin filter |
| S2 | Hilux 2012 | Preciso de pastilhas de travão da frente OEM | I need OEM front brake pads | `04465-0K240` (26,800) and `04465-04070` (29,000). Not 04465-0K020, which fits 2005–2011 only |
| S3 | L200 2012 | Preciso de filtro de habitáculo OEM | I need an OEM cabin filter | Only `7803A112` (7,500). No air filter |
| S4 | Hilux 2012 | Preciso de filtro de óleo | I need an oil filter | No type given, so the bot asks for the part type before searching |

---

## 4. Single product

| ID | Vehicle | PT | EN | Choose | After the admin confirms |
|---|---|---|---|---|---|
| A1 | Hilux 2012 | Preciso de pastilhas de travão da frente OEM | I need OEM front brake pads | `04465-0K240` (26,800) | Only Front Brake Pad Replacement is offered. Accept it: total **41,800** |
| A2 | Hilux 2012 | Same as A1 | Same as A1 | `04465-04070` (29,000) | Tap **Só a peça** / part only: total **29,000**, with no service line |
| A3 | Picanto 2008 | Preciso de disco de travão OEM | I need an OEM brake disc | `51712-07500` (37,800) | Photo cards from 3 suppliers. A list of the 3 brake services plus part only |
| A4 | Picanto 2008 | Preciso de módulo da bomba de combustível OEM | I need an OEM fuel pump module | `31110-07150` (75,000) | **No** service question; goes straight to the customer details |
| A5 | Any | Quero óleo de motor 5W30 Aftermarket | I want Aftermarket 5W30 engine oil | `5W30-4L` (38,000) | Oil change offered: petrol 15,000 and/or diesel 18,000 |

---

## 5. Several parts in one order (basket)

### B1. Three parts, one service question per part
- **Vehicle:** Toyota Hilux 2012
- **PT:** Preciso de filtro de ar, pastilhas de travão da frente e terminal de direção, tudo OEM
- **EN:** I need an air filter, front brake pads and a tie rod end, all OEM

| Part | Choose | Service |
|---|---|---|
| Air filter | `17801-0C010` (7,500) | Diesel oil and filter change, 18,000 |
| Front brake pads | `04465-0K240` (26,800) | Front Brake Pad Replacement, 15,000 |
| Tie rod end | `45046-09280` (22,500) | Tie Rod End Replacement, 15,000 |

- ✅ The bot shows one part at a time, then sends **one** order with a summary: **56,800**.
- ✅ After the admin confirms every part, there is one service question per part.
- ✅ With all three services accepted, the total is **104,800**.

### B2. Front and rear services
- **Vehicle:** Hyundai Santa Fe 2015
- **PT:** Preciso de amortecedor da frente e amortecedor de trás, OEM
- **EN:** I need a front shock absorber and a rear shock absorber, OEM
- Choose `54651-2W200` (61,500) and `55310-2W300` (38,900).
- ✅ The front part only gets the front service (35,000), and the rear part only the rear service (25,000).
- ✅ Total with both services: **160,400**.

### B3. Drop one part
- **Vehicle:** Mitsubishi L200 2012
- **PT:** Preciso de pastilhas de travão da frente, filtro de combustível e amortecedor traseiro, OEM
- **EN:** I need front brake pads, a fuel filter and a rear shock absorber, OEM
- Choose `4605A198` (27,800), then send **PT:** Não preciso do filtro de combustível / **EN:** I don't need the fuel filter.
- Choose `MR992631` (38,900).
- ✅ The order has only 2 parts, total **66,700** before services.

### B4. One part unavailable, then an alternative
- Run **B1**, but in admin mark the **brake pads** as **Unavailable** and confirm the other two parts.
- ✅ The customer is offered alternative **front brake pads** only, for example `04465-04070` (29,000).
- ✅ Choosing one sends a new stock request for that part only. Service questions start once every part is settled.

### B5. Eight parts, PDF page break
- **Vehicle:** Toyota Hilux 2012
- **PT:** Preciso de pastilhas da frente, disco de travão, filtro de ar, filtro de óleo, terminal de direção, tirante da barra estabilizadora da frente, rótula superior e rótula inferior, tudo OEM
- **EN:** I need front brake pads, a brake disc, an air filter, an oil filter, a tie rod end, a front stabilizer link, an upper ball joint and a lower ball joint, all OEM

| Part | Choose |
|---|---|
| Front brake pads | `04465-0K240` (26,800) |
| Brake disc | `43512-0K060` (52,500) |
| Air filter | `17801-0C010` (7,500) |
| Oil filter | `90915-YZZD2` (5,000) |
| Tie rod end | `45046-09280` (22,500) |
| Front stabilizer link | `48810-0K030` (26,500) |
| Upper ball joint | `43310-09015` (28,500) |
| Lower ball joint | `43330-09510` (26,800) |

- ✅ Total **196,100** before services.
- ✅ In the proforma and the final invoice, no row is cut in half, the table header repeats on page 2, and the totals stay together.

---

## 6. New order while another is pending (fixed 2026-12-28)

Use the **Kia Picanto 2008**.

| ID | Do | Expected |
|---|---|---|
| P1 | Order brake disc `51712-07500` (37,800). **Do not confirm it in admin** | "Checking availability" message; order 1 waits for stock |
| P2 | PT: Também preciso de filtro de habitáculo OEM / EN: I also need an OEM cabin filter. Order `97133-07010` (4,500) | **A second order** with its own number |
| P3 | Tap the brake disc card from P1 again (same supplier) | The bot says it is still being confirmed. **No third order** |
| P4 | Confirm order 1 only, then answer the service and details questions | Order 1 reaches the proforma and payment while order 2 still waits |
| P5 | Confirm order 2 | It continues normally with its own service question |

---

## 7. Waitlist and parts not found

**Setup:** in the panel, set the stock of the Hilux oil filter `90915-YZZD2` (5,000) to **0**.

| ID | Do | Expected |
|---|---|---|
| C1 | Hilux 2012. PT: Preciso de filtro de óleo OEM / EN: I need an OEM oil filter | The bot offers the waitlist (and may offer another part type). Join it: the row shows as *waiting* on the Waitlist page |
| C2 | On the Waitlist page, tap **Notify now** while stock is 0 | Refused: out of stock |
| C3 | Set the stock back to **10** | The customer gets a restock message once; the row becomes *notified* |
| C4 | Tap **✅ Pedir agora** / order now | The row becomes *ordered* and a normal order starts |
| C5 | Repeat C1 and C3, then tap **❌ Agora não** / not now | The row becomes *declined*, with a polite reply |
| C6 | Join again with stock at 0, then **Remove** the row in admin | The row disappears |
| C7 | Hilux 2012. PT: Preciso de um farol / EN: I need a headlight | Not in the catalog. The bot offers to check with suppliers; admins get an alert |

---

## 8. Vehicles

| ID | PT | EN | Expected |
|---|---|---|---|
| V1 | Enganei-me, a Hilux é de 2014 | I made a mistake, the Hilux is a 2014 | The year is corrected, with no second vehicle |
| V2 | Apaga esse carro | Remove that car | The vehicle is removed from the customer |
| V3 | Send a photo of a vehicle document, then tap **Não** | Same, then tap **No** | The misread vehicle is deleted and the bot asks again |

---

## 9. After stock is confirmed

1. Answer the service question for each part.
2. Choose **Individual** or **Company**. A company must also give a NIF.
3. Send an address or share a location pin. For a pin with no address, the bot asks for a landmark.
4. ✅ Order summary, then the **proforma PDF**, then the payment buttons. Check the service lines and total.
5. Choose a payment method:
   - **Bank or Multicaixa:** send a receipt photo or PDF. Admins get Approve / Reject.
   - **Mobile POS:** no receipt needed. Approve it in the panel.
6. ✅ After approval, the customer gets the **final invoice PDF**.
7. ✅ On the next order, **use saved details** skips the questions.

**Alerts bell (admin panel):**

| ID | Do | Expected |
|---|---|---|
| N1 | Send a payment proof, choose Mobile POS, or run C7 | The unread count goes up, newest alert first |
| N2 | Mark one as read | The count drops by 1 |
| N3 | Mark all as read | The count goes to 0 |

---

## 10. Photos

**Setup:**
1. Products → **Bulk Upload Images**: `air_filter_1`, `air_filter`, `air-filter-isolated_93675-128250`, `brake_disc_1`, `brake_disc_2`, `brake_pads_1`, `brake_pads_new`, `oil_filter_1`, `oil_filter_new`, `new_car_filter_elements`.
2. Import the products file. ✅ No missing-photo warning.
3. Services → **Bulk Upload Images**: `oil_filter_1`, `oil_filter_new`, `brake_pads_1`, `brake_pads_new`, `brake_disc_1`, `brake_disc_2`.
4. Import the services file. ✅ The warning lists `tie_rod_end_1`, `shock_absorber_1`, `shock_absorber_2` and `diagnostics_scanner_1`, which have no photo yet. The rows still import.

| ID | Do | Expected |
|---|---|---|
| E1 | Run A3 (Picanto brake disc) | Photo cards with a **📷 Mais fotos** / More photos button |
| E2 | Tap that button | Only the other photo arrives, then the bot asks whether to order |
| E3 | PT: Mostra mais fotos / EN: Show me more photos | Same as E2 |
| E4 | Chery Face 2007. PT: Preciso de filtro de óleo OEM / EN: I need an OEM oil filter | `480-1012010` (7,500) with a photo |
| E5 | Edit a product: reorder, remove or add a photo, then save | The first photo is the main one in the grid and on WhatsApp |
| E6 | Upload `brake_pads_1` again with a different picture | Every product using that name shows the new picture |
| E7 | Upload a photo, redeploy the API on Railway, open it again | It still loads (the Volume is working) |

---

## 11. Full demo run (about 10 minutes)

1. Welcome message, name, then **Kia Picanto 2008**.
2. **P1 to P5:** two orders, with the first one taken through to payment.
3. Add the **Toyota Hilux 2012** and run **B1**: a basket with services.
4. Show the proforma, payment approval and final invoice.
5. Run **C1 and C3**: waitlist, then the restock message.

---

## 12. Data to avoid in a demo

| Data | Why |
|---|---|
| 24 products with no price (for example turn signal lenses 8151-02 and 8151-10) | They are not imported |
| Mann W712/75 oil filter | It is not in the products file |
| Brake pads SP1377 | Listed twice: 23,500 and 235,000 |
| Oil filter J0-202 | Listed at 278,000, far above other oil filters |
| U-joint GUT-20 | Listed twice: 27,800 and 2,780 |

Ask the client to confirm these prices.

---

## 13. Known limits (not a failure)

- If two orders for the same customer are confirmed close together, the second order's service question replaces the first.
- A typed part number is sometimes left out of the search.
- Marking an item **Unavailable** does not set its stock to 0, so a waitlist entry for it gets no restock message until the stock goes from 0 to above 0.
- Stock-confirmation requests are not shown in the alerts bell.

---

## 14. Reporting a problem

Send the test ID, phone number, time, a screenshot of the chat, and what you expected.
