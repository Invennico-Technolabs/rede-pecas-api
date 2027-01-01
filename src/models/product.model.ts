import { db } from '../config/db.js';
import { logger } from '../config/logger.js';
import { imageSelectColumns } from './catalogImageSql.js';

// `Product.id` is `product_suppliers.id` (a specific supplier's offer of a
// part) throughout this app — orders, the waitlist, and search results all
// mean "this offer" when they say "this product". `products.id` (the
// shared catalog identity) is an internal detail of this file only — see
// the 2026-07-28 products/product_suppliers/product_vehicles split
// documented on the `products` table in db/schema.sql.
export interface Product {
  id?: number;
  name: string;
  reference: string;
  price: number;
  quantity: number;
  brand?: string | null;
  oem_reference?: string | null;
  synonyms?: string;
  category_keywords?: string | null;
  description?: string;
  unit?: string;
  category?: string;
  subcategory?: string;
  service_category?: string;
  product_type?: string | null;
  vehicle_make?: string;
  vehicle_model?: string | null;
  year_start?: number | null;
  year_end?: number | null;
  engine?: string | null;
  delivery_time?: string;
  engine_number?: string | null;
  viscosity?: string | null;
  engine_type?: string | null;
  volume_liters?: number | null;
  specification?: string | null;
  interval_km?: number | null;
  /** Image-library names (or full URLs) in order; first = main photo. Writable via updateProduct. */
  images?: string[];
  /** Every listed image with its URL (null while not uploaded). Read-only. */
  image_list?: { name: string; url: string | null }[];
  /** URLs of the photos that can be shown, in order. Read-only. */
  image_urls?: string[];
  /** First shown photo (derived; there is no image_url column any more). Read-only. */
  image_url?: string | null;
  active?: boolean;
  supplier?: string;
  supplier_id?: number;
  supplier_rating?: number;
  supplier_address?: string;
  supplier_phone?: string;
  // Every compatible-vehicle fit on file for this product (product_vehicles
  // can hold several rows per product) — vehicle_make/model/year_start/
  // year_end above are only the *first* of these, kept flat for the existing
  // single-fit admin edit form; this is the full list, for display only.
  vehicle_fits?: VehicleFit[];
}

// Matches a product containing ALL of the query's lexemes — the default for
// a customer's own search phrase, so "engine oil" can't match a timing belt
// just because its keywords mention "engine". plainto_tsquery also ignores
// tsquery operator characters, so references like "W712/75" are safe here.
const AND_TSQUERY = `plainto_tsquery('english', unaccent($1))`;

const PRODUCT_IMAGE_COLUMNS = imageSelectColumns('p.images', 'products');

const SEARCH_CANDIDATE_LIMIT = 50;

/**
 * True when our own catalog lists this make + model in a product's vehicle
 * fit. Fit values can hold several names split by "/" ("Hyundai/Kia",
 * "QQ/Face"); any one matching counts, case-insensitively. Used to skip the
 * AI plausibility check for vehicles we sell parts for (it once rejected
 * "Chery Face", which the catalog lists).
 */
export async function isCatalogVehicle(make: string, model: string): Promise<boolean> {
  if (!make.trim() || !model.trim()) return false;
  const { rowCount } = await db.query(
    `SELECT 1 FROM product_vehicles pv
      WHERE EXISTS (SELECT 1 FROM unnest(string_to_array(lower(pv.vehicle_make), '/')) mk WHERE trim(mk) = lower(trim($1)))
        AND EXISTS (SELECT 1 FROM unnest(string_to_array(lower(COALESCE(pv.vehicle_model, '')), '/')) md WHERE trim(md) = lower(trim($2)))
      LIMIT 1`,
    [make, model]
  );
  return !!rowCount;
}

// Aggregates every compatible-vehicle fit of product `p` into `vf.fits`, for
// the in-app anyFitMatches check — shared by the in-stock and out-of-stock
// (waitlist) searches so both apply the same vehicle compatibility rule.
/**
 * ORDER BY prefix that puts products registered to the customer's make first
 * (`$makeParam` = the make, or NULL for no vehicle). The vehicle check itself
 * (model, year, universal fits) still runs in code on the fetched rows —
 * this only makes sure the SEARCH_CANDIDATE_LIMIT cut keeps the relevant
 * ones: before it, a common part like "air filter" matched 50+ products for
 * every brand, the 50 cheapest were kept, and the one that fits the
 * customer's car could be cut before the vehicle filter ever saw it.
 */
function makeFitRank(makeParam: string): string {
  return `(CASE WHEN ${makeParam}::text IS NOT NULL AND EXISTS (
        SELECT 1 FROM product_vehicles pvr
        WHERE pvr.product_id = p.id
          AND (lower(pvr.vehicle_make) LIKE '%' || lower(${makeParam}::text) || '%'
            OR lower(${makeParam}::text) LIKE '%' || lower(pvr.vehicle_make) || '%')
      ) THEN 0 ELSE 1 END)`;
}

const VEHICLE_FITS_LATERAL = `
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object(
        'make', pv.vehicle_make, 'model', pv.vehicle_model,
        'year_start', pv.year_start, 'year_end', pv.year_end
      )) AS fits
      FROM product_vehicles pv WHERE pv.product_id = p.id
    ) vf ON true`;

/**
 * Checks whether a product's vehicle-restriction field (make/model, slash-
 * separated for multiple options) is compatible with the customer's vehicle value, treating a missing product
 * restriction, a missing customer value, or a universal/aftermarket option as always compatible.
 */
function vehicleFieldMatches(productValue: string | null | undefined, customerValue: string | null | undefined): boolean {
  if (!productValue) return true;
  if (!customerValue) return true;
  const options = productValue.split('/').map((s) => s.trim().toLowerCase());
  if (options.some((o) => o === 'various' || o === 'universal' || o === 'aftermarket')) return true;
  const target = customerValue.trim().toLowerCase();
  return options.some((o) => o === target || o.includes(target) || target.includes(o));
}

/**
 * Checks whether the customer's vehicle year falls within a product's
 * year_start/year_end range, treating an unparseable or missing customer year as always compatible.
 */
function vehicleYearMatches(yearStart: number | null | undefined, yearEnd: number | null | undefined, customerYear: string | null | undefined): boolean {
  const year = customerYear ? Number(customerYear) : NaN;
  if (Number.isNaN(year)) return true;
  if (yearStart != null && year < yearStart) return false;
  if (yearEnd != null && year > yearEnd) return false;
  return true;
}

/** Lower-cases, strips accents and collapses whitespace, for phrase comparison. */
function normalizePhrase(text: string | null | undefined): string {
  return (text ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * True when a row names exactly the searched part: the phrase appears in the
 * product name, or equals one whole synonym entry. Full-text search alone
 * matches every word anywhere, so "air filter" also hits the cabin filter
 * through its "cabin air filter" synonym; this tells the two apart.
 */
function namesSearchedPart(row: { name?: string; search_synonyms?: string | null }, part: string): boolean {
  const phrase = normalizePhrase(part);
  if (!phrase) return false;
  if (normalizePhrase(row.name).includes(phrase)) return true;
  return (row.search_synonyms ?? '')
    .split(/[,;]/)
    .some((synonym) => normalizePhrase(synonym) === phrase);
}

/**
 * Keeps only the rows that name the searched part exactly, when there is at
 * least one; otherwise returns every row unchanged, so a looser query
 * ("air filter for my car") still finds something.
 */
function preferExactPartMatches<T extends { name?: string; search_synonyms?: string | null }>(rows: T[], part: string): T[] {
  const exact = rows.filter((row) => namesSearchedPart(row, part));
  return exact.length ? exact : rows;
}

// Words describing the part type the customer wants, not the part itself.
const PART_TYPE_WORDS = /\b(oem|original|genuine|aftermarket|second[\s-]*hand|used|new)\b/gi;

/**
 * A part's plain name: the text without the product's reference, brand, car
 * makes and part-type words ("Front Brake Pads Toyota 04465-0K240" →
 * "Front Brake Pads", "OEM front brake pads" → "front brake pads").
 */
function plainPartName(text: string, product: Partial<Product>): string {
  const makes = (product.vehicle_fits ?? []).flatMap((fit) => (fit.make ?? '').split('/'));
  const noise = [product.reference, product.brand, ...makes].map((s) => s?.trim()).filter((s): s is string => !!s);
  // Longest first, so "Land Rover" goes before a shorter make inside it.
  noise.sort((a, b) => b.length - a.length);
  let name = text;
  for (const word of noise) {
    const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    name = name.replace(new RegExp(`(^|[\\s/])${escaped}(?=$|[\\s/])`, 'gi'), '$1');
  }
  return name
    .replace(PART_TYPE_WORDS, ' ')
    .replace(/(^|\s)\/+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * What to search to find a substitute for a product, best first: the
 * customer's own phrase when it really names this product (it can be in
 * Portuguese, or belong to another part of the order), then the product's
 * plain catalog name.
 */
export function alternativeSearchNames(product: Partial<Product> & { name: string }, customerPhrase: string | null): string[] {
  const phrase = customerPhrase ? plainPartName(customerPhrase, product) : '';
  const names = namesSearchedPart({ name: product.name, search_synonyms: product.synonyms }, phrase) ? [phrase] : [];
  const catalogName = plainPartName(product.name, product);
  if (catalogName && normalizePhrase(catalogName) !== normalizePhrase(phrase)) names.push(catalogName);
  return names;
}

/** 'front', 'rear' or null when the text says neither (or both). */
function partEnd(text: string | null | undefined): 'front' | 'rear' | null {
  const front = /\bfront\b|\bdiant|\bfrente\b/i.test(text ?? '');
  const rear = /\brear\b|\btras\b|\btraseir/i.test(text ?? '');
  return front === rear ? null : front ? 'front' : 'rear';
}

/** 'l' or 'r' for a part named "(L)"/"(R)", else null. */
function partSide(text: string): string | null {
  return text.match(/\((l|r)\)/i)?.[1].toLowerCase() ?? null;
}

/** The product admin marked unavailable, for which a substitute is searched. */
export interface RejectedProduct {
  name: string;
  synonyms?: string | null;
  subcategory?: string | null;
  customerPhrase?: string | null;
}

/**
 * True when a row can replace the rejected product: it names the same part. A
 * match through the synonyms alone also needs the same subcategory, because
 * some catalog synonyms are wrong (a brake band tagged "fuel filter").
 */
function isSamePart(
  row: { name: string; search_synonyms?: string | null; subcategory?: string | null },
  part: string,
  rejected: RejectedProduct
): boolean {
  if (!samePosition(row, rejected)) return false;
  if (namesSearchedPart({ name: row.name }, part)) return true;
  return namesSearchedPart(row, part) && (!rejected.subcategory || row.subcategory === rejected.subcategory);
}

/**
 * False when one part is front and the other rear, or one left and the other
 * right. The name wins over the customer's words, then the synonyms; unknown
 * never excludes.
 */
function samePosition(
  row: { name: string; search_synonyms?: string | null },
  product: RejectedProduct
): boolean {
  const ends = [
    partEnd(row.name) ?? partEnd(row.search_synonyms),
    partEnd(product.name) ?? partEnd(product.customerPhrase) ?? partEnd(product.synonyms),
  ];
  const sides = [partSide(row.name), partSide(product.name)];
  return [ends, sides].every(([a, b]) => !a || !b || a === b);
}

export interface SearchVehicle {
  make: string;
  model: string;
  year: string;
}

export interface VehicleFit {
  make: string;
  model: string | null;
  year_start: number | null;
  year_end: number | null;
  engine?: string | null;
  engine_number?: string | null;
}

/**
 * Checks whether any of a product's compatible-vehicle fits matches the
 * customer's vehicle (make/model/year) — a product now has zero or more
 * fits (product_vehicles rows), so it's compatible if *any* one of them is.
 */
export function anyFitMatches(fits: VehicleFit[] | null | undefined, vehicle: SearchVehicle): boolean {
  if (!fits || fits.length === 0) return true;
  return fits.some(
    (fit) =>
      vehicleFieldMatches(fit.make, vehicle.make) &&
      vehicleFieldMatches(fit.model, vehicle.model) &&
      vehicleYearMatches(fit.year_start, fit.year_end, vehicle.year)
  );
}

/**
 * Runs a full-text search against `products.search_vector` for in-stock, active
 * offers matching `part`, then filters the top candidates down to those compatible with the customer's vehicle
 * (make/model/year, checked against every vehicle this product is registered to fit) and returns the
 * cheapest, highest-rated-supplier 3 results.
 */
export async function searchProductsInInventory({
  part,
  vehicle,
  excludeProductIds,
  productType,
  alternativeTo,
}: {
  part: string;
  vehicle?: SearchVehicle | null;
  excludeProductIds?: number[];
  // The customer's order-wide part-type choice (OEM/Aftermarket/New/Second
  // Hand — see the part-type selection step). Soft filter: a row with
  // product_type IS NULL (every pre-existing catalog row, until re-imported
  // with the new CSV column) still matches regardless of the customer's
  // choice, so search never silently goes empty for un-backfilled catalog data.
  productType?: string | null;
  // Search for a substitute for this product: only rows that name the searched
  // part (no fallback to looser matches, so an "air filter" never gets a cabin
  // or oil filter) and go on the same end and side of the car.
  alternativeTo?: RejectedProduct | null;
}): Promise<Product[]> {
  const { rows } = await db.query(
    `
    SELECT
      ps.id,
      p.name,
      p.brand,
      p.reference,
      ps.price,
      ps.quantity,
      ps.delivery_time,
      p.subcategory,
      p.service_category,
      p.product_type,
      ${PRODUCT_IMAGE_COLUMNS},
      ps.supplier_id,
      s.name AS supplier,
      s.rating AS supplier_rating,
      p.synonyms AS search_synonyms,
      vf.fits AS vehicle_fits
    FROM products p
    JOIN product_suppliers ps ON ps.product_id = p.id
    JOIN suppliers s ON s.id = ps.supplier_id
    ${VEHICLE_FITS_LATERAL}
    WHERE
      ps.quantity > 0
      AND ps.active = true
      AND p.active = true
      AND p.search_vector @@ ${AND_TSQUERY}
      AND ($2::int[] IS NULL OR NOT (ps.id = ANY($2::int[])))
      AND ($3::text IS NULL OR p.product_type IS NULL OR p.product_type = $3)
    ORDER BY
      ${makeFitRank('$4')},
      -- The searched phrase in the product NAME beats a synonym-only match:
      -- "air filter" must list Air Filter before "Filter of Cabin" (whose
      -- synonyms say "cabin air filter").
      (CASE WHEN p.name ILIKE '%' || $1 || '%' THEN 0 ELSE 1 END),
      ps.price ASC,
      s.rating DESC
    LIMIT ${SEARCH_CANDIDATE_LIMIT}
    `,
    [part, excludeProductIds?.length ? excludeProductIds : null, productType ?? null, vehicle?.make ?? null]
  );

  const fitting = vehicle
    ? rows.filter((p: any) => anyFitMatches(p.vehicle_fits, vehicle))
    : rows;
  const compatible = alternativeTo
    ? fitting.filter((row: any) => isSamePart(row, part, alternativeTo))
    : preferExactPartMatches(fitting, part);

  const results = compatible.slice(0, 3).map(({ vehicle_fits, search_synonyms: _synonyms, ...p }: any) => p as Product);
  logger.debug(`[PRODUCT SEARCH] query="${part}" alternative=${!!alternativeTo} vehicle=${vehicle ? `${vehicle.make} ${vehicle.model} ${vehicle.year}` : 'none'} candidates=${rows.length} compatible=${compatible.length} returned=${results.length}`);
  return results;
}

/**
 * Decrements a confirmed offer's on-hand quantity (`product_suppliers.quantity`,
 * `offerId` being the `product_suppliers.id` an order's `product_id`/item
 * `productId` actually references) by the ordered amount, floored at 0 so a
 * race between two concurrent orders for the last unit can't go negative.
 * Called once, at the moment admin confirms stock is actually available
 * (`confirmStockAndFinalizeOrder` / `finalizeMultiItemOrder`) — not at order
 * creation, since that's before anyone has physically checked the shelf.
 */
export async function decrementOfferStock(offerId: number, qty: number = 1): Promise<void> {
  await db.query(
    `UPDATE product_suppliers SET quantity = GREATEST(quantity - $2, 0), updated_at = NOW() WHERE id = $1`,
    [offerId, qty]
  );
}

const ADMIN_PRODUCT_SELECT = `
  SELECT
    ps.id,
    p.name,
    p.brand,
    p.reference,
    p.oem_reference,
    p.synonyms,
    p.description,
    p.category,
    p.subcategory,
    p.service_category,
    p.product_type,
    fit.vehicle_make,
    fit.vehicle_model,
    fit.year_start,
    fit.year_end,
    fit.engine,
    fit.engine_number,
    p.viscosity,
    p.engine_type,
    p.volume_liters,
    p.specification,
    p.interval_km,
    ${PRODUCT_IMAGE_COLUMNS},
    ps.price,
    ps.quantity,
    ps.delivery_time,
    ps.active,
    ps.supplier_id,
    s.name AS supplier,
    s.rating AS supplier_rating,
    s.province AS supplier_address,
    s.phone AS supplier_phone,
    fits.vehicle_fits
  FROM product_suppliers ps
  JOIN products p ON p.id = ps.product_id
  JOIN suppliers s ON s.id = ps.supplier_id
  LEFT JOIN LATERAL (
    SELECT vehicle_make, vehicle_model, year_start, year_end, engine, engine_number
    FROM product_vehicles pv
    WHERE pv.product_id = p.id
    ORDER BY pv.id
    LIMIT 1
  ) fit ON true
  LEFT JOIN LATERAL (
    SELECT COALESCE(json_agg(json_build_object(
      'make', pv2.vehicle_make,
      'model', pv2.vehicle_model,
      'year_start', pv2.year_start,
      'year_end', pv2.year_end,
      'engine', pv2.engine,
      'engine_number', pv2.engine_number
    ) ORDER BY pv2.id), '[]'::json) AS vehicle_fits
    FROM product_vehicles pv2
    WHERE pv2.product_id = p.id
  ) fits ON true
`;

/**
 * Returns every `product_suppliers` row (any active status) joined with its
 * product's catalog fields, supplier's name/rating/province/phone, and its
 * product's first vehicle fit (a product can have several — the admin list
 * shows one as a summary; see CLAUDE.md/plan for the full-multi-fit admin UI
 * follow-up), newest-updated first, for the admin product list.
 */
export async function getAllProducts(): Promise<Product[]> {
  const { rows } = await db.query(`${ADMIN_PRODUCT_SELECT} ORDER BY ps.updated_at DESC`);
  return rows;
}

/**
 * Looks up a single active offer (`product_suppliers` row) by id, joined
 * with its product/supplier details and first vehicle fit. Returns null for
 * inactive or missing offers, or a product deactivated at the catalog level.
 */
export async function getProductById(id: number): Promise<Product | null> {
  const { rows } = await db.query(
    `${ADMIN_PRODUCT_SELECT} WHERE ps.id = $1 AND ps.active = true AND p.active = true`,
    [id]
  );
  return rows.length ? rows[0] : null;
}

/**
 * Looks up a single offer (`product_suppliers` row) by id regardless of
 * active status, joined with its product/supplier details and first vehicle
 * fit — used by the admin edit/view endpoints.
 */
export async function getProductByIdAnyStatus(id: number): Promise<Product | null> {
  const { rows } = await db.query(`${ADMIN_PRODUCT_SELECT} WHERE ps.id = $1`, [id]);
  return rows.length ? rows[0] : null;
}

const OFFER_FIELDS = new Set(['price', 'quantity', 'delivery_time', 'active', 'supplier_id']);
const VEHICLE_FIELDS = new Set(['vehicle_make', 'vehicle_model', 'year_start', 'year_end', 'engine', 'engine_number']);

/**
 * Dynamically updates whichever `Product` fields are present in `fields` on
 * the offer (`product_suppliers`), its product (`products`), or its first
 * vehicle fit (`product_vehicles`, created if none exists yet) — split by
 * which of the three tables each field actually lives on since the
 * 2026-07-28 catalog split. No-ops if `fields` is empty. Full multi-fit/
 * multi-supplier editing from the admin UI is a follow-up; this keeps the
 * existing single-offer, single-vehicle-fit edit form working.
 */
export async function updateProduct(id: number, fields: Partial<Product>): Promise<void> {
  const keys = Object.keys(fields) as (keyof Product)[];
  if (!keys.length) return;

  const offerKeys = keys.filter((k) => OFFER_FIELDS.has(k));
  const vehicleKeys = keys.filter((k) => VEHICLE_FIELDS.has(k));
  const productKeys = keys.filter((k) => !OFFER_FIELDS.has(k) && !VEHICLE_FIELDS.has(k) && k !== 'id');

  const { rows } = await db.query(`SELECT product_id FROM product_suppliers WHERE id = $1`, [id]);
  if (!rows.length) return;
  const productId = rows[0].product_id;

  if (offerKeys.length) {
    const setClauses = offerKeys.map((key, index) => `"${key}" = $${index + 2}`).join(', ');
    const values = offerKeys.map((key) => (fields as any)[key]);
    await db.query(`UPDATE product_suppliers SET ${setClauses}, updated_at = NOW() WHERE id = $1`, [id, ...values]);
  }

  if (productKeys.length) {
    const setClauses = productKeys.map((key, index) => `"${key}" = $${index + 2}`).join(', ');
    const values = productKeys.map((key) => (fields as any)[key]);
    await db.query(`UPDATE products SET ${setClauses}, updated_at = NOW() WHERE id = $1`, [productId, ...values]);
  }

  if (vehicleKeys.length) {
    const { rows: fitRows } = await db.query(
      `SELECT id FROM product_vehicles WHERE product_id = $1 ORDER BY id LIMIT 1`,
      [productId]
    );
    if (fitRows.length) {
      const setClauses = vehicleKeys.map((key, index) => `"${key}" = $${index + 2}`).join(', ');
      const values = vehicleKeys.map((key) => (fields as any)[key]);
      await db.query(`UPDATE product_vehicles SET ${setClauses} WHERE id = $1`, [fitRows[0].id, ...values]);
    } else {
      const columns = vehicleKeys.join(', ');
      const placeholders = vehicleKeys.map((_, index) => `$${index + 2}`).join(', ');
      const values = vehicleKeys.map((key) => (fields as any)[key]);
      await db.query(
        `INSERT INTO product_vehicles (product_id, ${columns}) VALUES ($1, ${placeholders})`,
        [productId, ...values]
      );
    }
  }
}

export type HardDeleteResult = 'deleted' | 'not_found' | 'still_active';

/**
 * Permanently deletes one offer (`product_suppliers` row) by id, refusing
 * to do so while it's still active. Returns 'not_found'/'still_active'
 * instead of deleting when the row doesn't qualify. Never touches the
 * shared `products`/`product_vehicles` rows — if this was the product's
 * last remaining offer, they're simply orphaned (harmless: search requires
 * a product_suppliers row, so an orphaned product never surfaces again).
 */
export async function hardDeleteProduct(id: number): Promise<HardDeleteResult> {
  const { rows } = await db.query('SELECT active FROM product_suppliers WHERE id = $1', [id]);
  if (!rows.length) return 'not_found';
  if (rows[0].active) return 'still_active';

  await db.query('DELETE FROM product_suppliers WHERE id = $1', [id]);
  return 'deleted';
}

/**
 * Full-text searches for an active, out-of-stock (quantity = 0) offer
 * matching every word of `part`, used to check whether a "no stock" search
 * should offer a restock waitlist instead of nothing. Always all-words
 * matching — only the customer's own search phrase reaches this. Filtered
 * by the customer's vehicle the same way as searchProductsInInventory, so a
 * customer is never waitlisted for a part that wouldn't fit their car.
 */
export async function findZeroQuantityProductMatch({
  part,
  vehicle,
  productType,
}: {
  part: string;
  vehicle?: SearchVehicle | null;
  // Same soft filter as searchProductsInInventory — a NULL product_type row
  // (pre-existing catalog data) still matches regardless of the customer's choice.
  productType?: string | null;
}): Promise<{ id: number; name: string } | null> {
  const { rows } = await db.query(
    `SELECT ps.id, p.name, p.synonyms AS search_synonyms, vf.fits AS vehicle_fits
     FROM product_suppliers ps
     JOIN products p ON p.id = ps.product_id
     ${VEHICLE_FITS_LATERAL}
     WHERE ps.quantity = 0
       AND ps.active = true
       AND p.active = true
       AND p.search_vector @@ ${AND_TSQUERY}
       AND ($2::text IS NULL OR p.product_type IS NULL OR p.product_type = $2)
     ORDER BY ${makeFitRank('$3')}, ps.updated_at DESC
     LIMIT ${SEARCH_CANDIDATE_LIMIT}`,
    [part, productType ?? null, vehicle?.make ?? null]
  );

  const fitting = vehicle
    ? rows.filter((p: any) => anyFitMatches(p.vehicle_fits, vehicle))
    : rows;
  const match = preferExactPartMatches(fitting, part)[0];
  logger.debug(`[PRODUCT SEARCH] out-of-stock query="${part}" vehicle=${vehicle ? `${vehicle.make} ${vehicle.model} ${vehicle.year}` : 'none'} candidates=${rows.length} match=${match ? match.name : 'none'}`);
  return match ? { id: match.id, name: match.name } : null;
}
